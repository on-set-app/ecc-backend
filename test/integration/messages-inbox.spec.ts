import { Prisma } from "@prisma/client";
import request from "supertest";

import { PrincipalStatusService } from "../../src/infra/principal/principal-status.service";
import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { encodeCursor } from "../../src/common/pagination/cursor";
import {
  ARABIC_FOLD_FROM,
  ARABIC_FOLD_TO,
  foldArabicSql,
} from "../../src/modules/messaging/arabic-fold";
import { MessagingRepository } from "../../src/modules/messaging/messaging.repository";
import { CONTACT_REDACTION_MARKER } from "../../src/modules/moderation/moderation.constants";
import {
  type BlockParty,
  TalentBlockFixtures,
} from "../helpers/talent-block-fixtures";
import { createTestApp, type TestApp } from "../helpers/test-app";

// =============================================================================
// UX phase B2 — messages: per-side pin, reply with a quote, inbox filters
// (unread / pinned / q) with the pinned-first order and its cursor, and
// mark all read. Everything goes through HTTP so guards, pipes and the real
// SQL run; rows are seeded through Prisma under this spec's phone prefix.
// =============================================================================

const PHONE_PREFIX = "+2010779881";

describe("integration — messages inbox (UX phase B2)", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let seed: TalentBlockFixtures;

  const server = () => ctx.app.getHttpServer();
  const auth = (party: { token: string }) => ({
    Authorization: `Bearer ${party.token}`,
  });

  /**
   * Chat messages go first: a USER message between two of this spec's users
   * points at both through SET NULL foreign keys, and deleting both users in
   * one statement updates the row twice, after which Postgres re-checks its
   * thread key against a thread the same cascade already removed. Deleting
   * the messages first avoids that (app-badge.spec.ts does the same).
   */
  async function cleanup(): Promise<void> {
    await prisma.message.deleteMany({
      where: {
        thread: { talent: { user: { phone: { startsWith: PHONE_PREFIX } } } },
      },
    });
    await seed.cleanup();
  }

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
    seed = new TalentBlockFixtures(ctx.app, PHONE_PREFIX);
    await cleanup();
  });

  afterEach(async () => {
    await cleanup();
  });

  afterAll(async () => {
    try {
      await cleanup();
    } finally {
      await ctx.close();
    }
  });

  // ---------------------------------------------------------------------------
  // Seeding
  // ---------------------------------------------------------------------------

  async function project(producerId: string, title: string) {
    const row = await prisma.project.create({
      data: {
        producerId,
        title,
        type: "FILM",
        description: "A long enough description to satisfy the schema.",
        city: "Cairo",
        governorate: "Cairo",
        status: "PUBLISHED",
      },
    });
    return row.id;
  }

  async function role(projectId: string, title: string) {
    const row = await prisma.role.create({
      data: {
        projectId,
        title,
        category: "ACTOR",
        requiredSkills: [],
        dialects: [],
        payStatus: "PAID",
        payAmountEgp: 5000,
        description: "A meaty role with several primary scenes.",
      },
    });
    return row.id;
  }

  /** A SHORTLISTED application and its open thread. */
  async function thread(
    talent: BlockParty,
    producer: BlockParty,
    roleId: string,
  ): Promise<string> {
    const application = await seed.apply(
      roleId,
      talent.profileId,
      "SHORTLISTED",
    );
    const row = await seed.thread(
      application.id,
      talent.profileId,
      producer.profileId,
    );
    return row.id;
  }

  function send(
    party: { token: string },
    threadId: string,
    body: string,
    replyToMessageId?: string | null,
  ) {
    return request(server())
      .post(`/v1/threads/${threadId}/messages`)
      .set(auth(party))
      .send(
        replyToMessageId === undefined ? { body } : { body, replyToMessageId },
      );
  }

  async function sent(
    party: { token: string },
    threadId: string,
    body: string,
  ): Promise<string> {
    const res = await send(party, threadId, body).expect(201);
    return res.body.message.id as string;
  }

  /** A SYSTEM line addressed to `to` (the side whose count it bumps). */
  async function systemLine(threadId: string, toUserId: string, body: string) {
    const row = await prisma.message.create({
      data: {
        threadId,
        toId: toUserId,
        kind: "SYSTEM",
        body,
        systemEventType: "application.shortlisted",
      },
    });
    await prisma.thread.update({
      where: { id: threadId },
      data: { lastMessageAt: row.createdAt },
    });
    return row.id;
  }

  function inbox(party: { token: string }, query: Record<string, string> = {}) {
    return request(server())
      .get("/v1/threads/me")
      .query(query)
      .set(auth(party));
  }

  async function inboxIds(
    party: { token: string },
    query: Record<string, string> = {},
  ): Promise<string[]> {
    const res = await inbox(party, query).expect(200);
    return (res.body.items as Array<{ id: string }>).map((t) => t.id);
  }

  /** Every page of the inbox, following nextCursor. */
  async function allPages(
    party: { token: string },
    query: Record<string, string>,
  ): Promise<string[][]> {
    const pages: string[][] = [];
    let cursor: string | null = null;
    do {
      const res = await inbox(party, {
        ...query,
        ...(cursor ? { cursor } : {}),
      }).expect(200);
      pages.push((res.body.items as Array<{ id: string }>).map((t) => t.id));
      cursor = res.body.nextCursor as string | null;
    } while (cursor && pages.length < 20);
    return pages;
  }

  function pin(party: { token: string }, threadId: string) {
    return request(server())
      .post(`/v1/threads/${threadId}/pin`)
      .set(auth(party));
  }

  function unpin(party: { token: string }, threadId: string) {
    return request(server())
      .delete(`/v1/threads/${threadId}/pin`)
      .set(auth(party));
  }

  function markAllRead(party: { token: string }) {
    return request(server()).post("/v1/threads/mark-all-read").set(auth(party));
  }

  /** The app-icon badge (bell rows + threads with an unread USER message). */
  async function badge(party: { token: string }): Promise<number> {
    const res = await request(server())
      .get("/v1/notifications/me/unread-count")
      .set(auth(party))
      .expect(200);
    return res.body.badge as number;
  }

  /** The messages-tab count (open threads). */
  async function unreadTotal(party: { token: string }): Promise<number> {
    const res = await request(server())
      .get("/v1/threads/me/unread-count")
      .set(auth(party))
      .expect(200);
    return res.body.totalUnreadCount as number;
  }

  /**
   * The thread's application rejected. With `close`, also what the
   * rejection listener writes afterwards (closed, ARCHIVED).
   */
  async function reject(threadId: string, close: boolean) {
    const row = await prisma.thread.findUniqueOrThrow({
      where: { id: threadId },
    });
    await prisma.application.update({
      where: { id: row.applicationId },
      data: { status: "REJECTED" },
    });
    if (close) {
      await prisma.thread.update({
        where: { id: threadId },
        data: { closedAt: new Date(), conversationStatus: "ARCHIVED" },
      });
    }
  }

  const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000);

  async function setLastMessageAt(threadId: string, at: Date) {
    await prisma.thread.update({
      where: { id: threadId },
      data: { lastMessageAt: at },
    });
  }

  /**
   * The search world. Producer "Mizan Studios" has three talents on two
   * projects; another producer has a thread with the same talent.
   *   tSara   Sara Test   × "Cairo Nights" / "Lead dancer"
   *   tOmar   Omar Test   × "Cairo Nights" / "Narrator"
   *   tLaila  ليلى تجربة  × "نهر النيل"     / "Chorus"
   *   tOther  Sara Test   × "Red Sea" (Other House) / "Lead"
   */
  async function world() {
    const producer = await seed.producer("Mizan Studios");
    const otherProducer = await seed.producer("Other House");
    const sara = await seed.talent("Sara Test");
    const omar = await seed.talent("Omar Test");
    const laila = await seed.talent("ليلى تجربة");
    const nights = await project(producer.profileId, "Cairo Nights");
    const nile = await project(producer.profileId, "نهر النيل");
    const redSea = await project(otherProducer.profileId, "Red Sea");
    const tSara = await thread(
      sara,
      producer,
      await role(nights, "Lead dancer"),
    );
    const tOmar = await thread(omar, producer, await role(nights, "Narrator"));
    const tLaila = await thread(laila, producer, await role(nile, "Chorus"));
    const tOther = await thread(
      sara,
      otherProducer,
      await role(redSea, "Lead"),
    );
    return {
      producer,
      otherProducer,
      sara,
      omar,
      laila,
      tSara,
      tOmar,
      tLaila,
      tOther,
    };
  }

  // ---------------------------------------------------------------------------
  // Access
  // ---------------------------------------------------------------------------

  describe("who can call", () => {
    it("answers 401 without a token on every new route", async () => {
      const w = await world();
      await request(server()).get("/v1/threads/me?q=x").expect(401);
      await request(server()).get("/v1/threads/me?unread=true").expect(401);
      await request(server()).post(`/v1/threads/${w.tSara}/pin`).expect(401);
      await request(server()).delete(`/v1/threads/${w.tSara}/pin`).expect(401);
      await request(server()).post("/v1/threads/mark-all-read").expect(401);
      await request(server())
        .post(`/v1/threads/${w.tSara}/messages`)
        .send({ body: "hi", replyToMessageId: "x" })
        .expect(401);
    });

    it("answers 403 to an admin token on every new route", async () => {
      const w = await world();
      const admin = { token: await seed.adminToken() };
      for (const res of [
        await inbox(admin, { q: "x" }),
        await pin(admin, w.tSara),
        await unpin(admin, w.tSara),
        await markAllRead(admin),
        await send(admin, w.tSara, "hi", "x"),
      ]) {
        expect(res.status).toBe(403);
        expect(res.body.code).toBe("FORBIDDEN");
      }
    });

    it("answers 404 to another talent and another producer, and writes nothing", async () => {
      const w = await world();
      const saraMsg = await sent(w.sara, w.tSara, "Hello from Sara");
      for (const stranger of [w.omar, w.otherProducer]) {
        for (const res of [
          await pin(stranger, w.tSara),
          await unpin(stranger, w.tSara),
          await send(stranger, w.tSara, "hi", saraMsg),
        ]) {
          expect(res.status).toBe(404);
          expect(res.body.code).toBe("NOT_FOUND");
        }
      }
      const row = await prisma.thread.findUniqueOrThrow({
        where: { id: w.tSara },
      });
      expect(row.talentPinnedAt).toBeNull();
      expect(row.producerPinnedAt).toBeNull();
      expect(await prisma.message.count({ where: { threadId: w.tSara } })).toBe(
        1,
      );
    });

    it("answers 404 to a talent whose application was rejected (unchanged rule)", async () => {
      const w = await world();
      await reject(w.tSara, false);
      await pin(w.sara, w.tSara).expect(404);
      await unpin(w.sara, w.tSara).expect(404);
      // The producer keeps the archive and can pin it.
      await pin(w.producer, w.tSara).expect(200);
    });

    it("answers 403 ACCOUNT_SUSPENDED to a suspended account on every new write", async () => {
      const w = await world();
      const saraMsg = await sent(w.sara, w.tSara, "Before the suspension");
      await pin(w.sara, w.tOther).expect(200);
      await pin(w.producer, w.tOmar).expect(200);
      await prisma.user.updateMany({
        where: { id: { in: [w.sara.userId, w.producer.userId] } },
        data: { suspendedAt: new Date(), suspensionReason: "spam" },
      });
      // As the admin suspend does: drop the cached account status.
      const principals = ctx.app.get(PrincipalStatusService);
      await principals.invalidate(w.sara.userId);
      await principals.invalidate(w.producer.userId);
      for (const res of [
        await pin(w.sara, w.tSara),
        await unpin(w.sara, w.tOther),
        await markAllRead(w.sara),
        await send(w.sara, w.tSara, "hi", saraMsg),
        await pin(w.producer, w.tSara),
        await unpin(w.producer, w.tOmar),
        await markAllRead(w.producer),
        await send(w.producer, w.tSara, "hi", saraMsg),
      ]) {
        expect(res.status).toBe(403);
        expect(res.body.code).toBe("ACCOUNT_SUSPENDED");
      }
      const rows = await prisma.thread.findMany({
        where: { id: { in: [w.tSara, w.tOther, w.tOmar] } },
      });
      const byId = new Map(rows.map((r) => [r.id, r]));
      expect(byId.get(w.tSara)).toMatchObject({
        talentPinnedAt: null,
        producerPinnedAt: null,
        producerLastReadAt: null,
      });
      expect(byId.get(w.tOther)?.talentPinnedAt).not.toBeNull();
      expect(byId.get(w.tOmar)?.producerPinnedAt).not.toBeNull();
      expect(await prisma.message.count({ where: { threadId: w.tSara } })).toBe(
        1,
      );
    });

    it("answers 403 FORBIDDEN to a user with no talent or producer profile", async () => {
      const w = await world();
      for (const role of ["TALENT", "PRODUCER"] as const) {
        const bare = await seed.user(role);
        for (const res of [
          await inbox(bare, { q: "x", unread: "true", pinned: "true" }),
          await pin(bare, w.tSara),
          await unpin(bare, w.tSara),
          await markAllRead(bare),
          await send(bare, w.tSara, "hi", "x"),
        ]) {
          expect(res.status).toBe(403);
          expect(res.body.code).toBe("FORBIDDEN");
        }
      }
    });

    it("refuses a body on pin and mark-all-read", async () => {
      const w = await world();
      const pinRes = await pin(w.sara, w.tSara).send({ at: "now" });
      expect(pinRes.status).toBe(400);
      expect(pinRes.body.code).toBe("VALIDATION_FAILED");
      const readRes = await markAllRead(w.sara).send({ all: true });
      expect(readRes.status).toBe(400);
      expect(readRes.body.code).toBe("VALIDATION_FAILED");
    });
  });

  // ---------------------------------------------------------------------------
  // Pin
  // ---------------------------------------------------------------------------

  describe("pin", () => {
    it("pins for the caller's side only, idempotently", async () => {
      const w = await world();
      const first = await pin(w.sara, w.tSara).expect(200);
      expect(first.body).toMatchObject({ id: w.tSara, pinned: true });
      expect(first.body.pinnedAt).toEqual(expect.any(String));

      const again = await pin(w.sara, w.tSara).expect(200);
      expect(again.body.pinnedAt).toBe(first.body.pinnedAt);

      // The producer never sees the talent's pin.
      const producerView = await request(server())
        .get(`/v1/threads/${w.tSara}`)
        .set(auth(w.producer))
        .expect(200);
      expect(producerView.body).toMatchObject({
        pinned: false,
        pinnedAt: null,
      });
      const producerRow = (await inbox(w.producer).expect(200)).body.items.find(
        (t: { id: string }) => t.id === w.tSara,
      );
      expect(producerRow).toMatchObject({ pinned: false, pinnedAt: null });

      // The talent's own reads show it.
      const talentView = await request(server())
        .get(`/v1/threads/${w.tSara}`)
        .set(auth(w.sara))
        .expect(200);
      expect(talentView.body).toMatchObject({
        pinned: true,
        pinnedAt: first.body.pinnedAt,
      });
      const read = await request(server())
        .post(`/v1/threads/${w.tSara}/read`)
        .set(auth(w.sara))
        .expect(200);
      expect(read.body.pinned).toBe(true);
    });

    it("keeps each side's pin independent", async () => {
      const w = await world();
      const talentPin = await pin(w.sara, w.tSara).expect(200);
      const producerPin = await pin(w.producer, w.tSara).expect(200);
      await unpin(w.sara, w.tSara).expect(200);
      const row = await prisma.thread.findUniqueOrThrow({
        where: { id: w.tSara },
      });
      expect(row.talentPinnedAt).toBeNull();
      expect(row.producerPinnedAt?.toISOString()).toBe(
        producerPin.body.pinnedAt,
      );
      expect(talentPin.body.pinnedAt).toEqual(expect.any(String));
    });

    it("unpins idempotently", async () => {
      const w = await world();
      await pin(w.producer, w.tOmar).expect(200);
      const off = await unpin(w.producer, w.tOmar).expect(200);
      expect(off.body).toMatchObject({ pinned: false, pinnedAt: null });
      const again = await unpin(w.producer, w.tOmar).expect(200);
      expect(again.body).toMatchObject({ pinned: false, pinnedAt: null });
      const never = await unpin(w.producer, w.tLaila).expect(200);
      expect(never.body.pinned).toBe(false);
    });

    it("stores one pin time when pins race", async () => {
      const w = await world();
      const answers = await Promise.all(
        Array.from({ length: 6 }, () => pin(w.producer, w.tSara)),
      );
      const times = new Set(answers.map((r) => r.body.pinnedAt as string));
      expect(answers.every((r) => r.status === 200)).toBe(true);
      expect(times.size).toBe(1);
      const row = await prisma.thread.findUniqueOrThrow({
        where: { id: w.tSara },
      });
      expect(row.producerPinnedAt?.toISOString()).toBe([...times][0]);
    });

    it("lets either side pin a thread the talent blocked", async () => {
      const w = await world();
      await seed
        .block(w.sara, { producerId: w.producer.profileId })
        .expect(200);
      // The producer is not told about the block: a closed thread to them.
      const byProducer = await pin(w.producer, w.tSara).expect(200);
      expect(byProducer.body).toMatchObject({
        id: w.tSara,
        state: "CLOSED",
        closedByBlock: false,
        pinned: true,
      });
      const byTalent = await pin(w.sara, w.tSara).expect(200);
      expect(byTalent.body).toMatchObject({
        closedByBlock: true,
        pinned: true,
      });
      expect(
        await inboxIds(w.producer, { pinned: "true", state: "all" }),
      ).toEqual([w.tSara]);
    });

    it("can pin a closed thread, and the pin survives the close", async () => {
      const w = await world();
      await pin(w.producer, w.tOmar).expect(200);
      await prisma.thread.update({
        where: { id: w.tOmar },
        data: { closedAt: new Date(), conversationStatus: "ARCHIVED" },
      });
      await pin(w.producer, w.tOmar).expect(200);
      const res = await pin(w.omar, w.tOmar).expect(200);
      expect(res.body).toMatchObject({ state: "CLOSED", pinned: true });
      expect(
        await inboxIds(w.producer, { pinned: "true", state: "all" }),
      ).toEqual([w.tOmar]);
    });

    it("lists pins in every state for pinned=true alone; an explicit state or status narrows", async () => {
      const w = await world();
      await pin(w.producer, w.tOmar).expect(200);
      await new Promise((r) => setTimeout(r, 5)); // distinct pin times
      await pin(w.producer, w.tSara).expect(200);
      await prisma.thread.update({
        where: { id: w.tOmar },
        data: { closedAt: new Date(), conversationStatus: "ARCHIVED" },
      });

      // Open and closed pins, newest pin first; the unpinned tLaila is not.
      expect(await inboxIds(w.producer, { pinned: "true" })).toEqual([
        w.tSara,
        w.tOmar,
      ]);
      const paged = await allPages(w.producer, { pinned: "true", limit: "1" });
      expect(paged).toEqual([[w.tSara], [w.tOmar]]);
      expect(
        await inboxIds(w.producer, { pinned: "true", state: "open" }),
      ).toEqual([w.tSara]);
      expect(
        await inboxIds(w.producer, { pinned: "true", status: "PENDING" }),
      ).toEqual([w.tSara]);
      expect(
        await inboxIds(w.producer, { pinned: "true", status: "ARCHIVED" }),
      ).toEqual([w.tOmar]);
      // Without pinned=true the default list stays open-only.
      expect(await inboxIds(w.producer)).not.toContain(w.tOmar);
      expect(
        await inboxIds(w.producer, { pinned: "false", unread: "false" }),
      ).not.toContain(w.tOmar);
    });
  });

  // ---------------------------------------------------------------------------
  // Order and pagination
  // ---------------------------------------------------------------------------

  describe("order and pagination", () => {
    /** Five threads of one talent with the producer, oldest message last. */
    async function fiveThreads() {
      const producer = await seed.producer("Mizan Studios");
      const talent = await seed.talent("Sara Test");
      const projectId = await project(producer.profileId, "Cairo Nights");
      const ids: string[] = [];
      for (let i = 0; i < 5; i += 1) {
        const id = await thread(
          talent,
          producer,
          await role(projectId, `R${i}`),
        );
        await setLastMessageAt(id, minutesAgo(10 + i));
        ids.push(id);
      }
      return { producer, talent, ids };
    }

    it("is today's order (newest message first) while nothing is pinned", async () => {
      const { producer, ids } = await fiveThreads();
      expect(await inboxIds(producer)).toEqual(ids);
    });

    it("lists pinned threads first, newest pin first, and pages through without gaps or repeats", async () => {
      const { producer, talent, ids } = await fiveThreads();
      // Pin the oldest, then the middle one: the middle is the newest pin.
      await pin(producer, ids[4]).expect(200);
      await new Promise((r) => setTimeout(r, 5));
      await pin(producer, ids[2]).expect(200);
      const expected = [ids[2], ids[4], ids[0], ids[1], ids[3]];
      expect(await inboxIds(producer)).toEqual(expected);

      const pages = await allPages(producer, { limit: "2" });
      expect(pages).toEqual([[ids[2], ids[4]], [ids[0], ids[1]], [ids[3]]]);

      // The talent pinned nothing: their order is unchanged.
      expect(await inboxIds(talent)).toEqual(ids);
    });

    it("keeps the next page in place when a thread moves between pages", async () => {
      const { producer, talent, ids } = await fiveThreads();
      await pin(producer, ids[4]).expect(200);
      const first = await inbox(producer, { limit: "2" }).expect(200);
      expect(first.body.items.map((t: { id: string }) => t.id)).toEqual([
        ids[4],
        ids[0],
      ]);
      // ids[3] gets a new message and jumps to the top of the unpinned part;
      // ids[0] (already served) also gets one.
      await sent(talent, ids[3], "New message");
      await sent(talent, ids[0], "Another");
      const rest: string[] = [];
      let cursor: string | null = first.body.nextCursor;
      while (cursor) {
        const res = await inbox(producer, { limit: "2", cursor }).expect(200);
        rest.push(...res.body.items.map((t: { id: string }) => t.id));
        cursor = res.body.nextCursor;
      }
      // Rows after the cursor's position: ids[1], ids[2] (ids[3] and ids[0]
      // moved above it). Nothing served twice.
      expect(rest).toEqual([ids[1], ids[2]]);
    });

    it("accepts a cursor minted before B2 ({id} alone)", async () => {
      const { producer, ids } = await fiveThreads();
      await pin(producer, ids[3]).expect(200);
      const viaNew = await inbox(producer, { limit: "2" }).expect(200);
      const legacy = encodeCursor({ id: ids[0] }); // last row of page 1
      const viaLegacy = await inbox(producer, {
        limit: "2",
        cursor: legacy,
      }).expect(200);
      const viaNewNext = await inbox(producer, {
        limit: "2",
        cursor: viaNew.body.nextCursor,
      }).expect(200);
      expect(viaLegacy.body.items.map((t: { id: string }) => t.id)).toEqual([
        ids[1],
        ids[2],
      ]);
      expect(viaLegacy.body.items).toEqual(viaNewNext.body.items);
    });

    it("refuses a malformed cursor and a legacy cursor of someone else's thread", async () => {
      const w = await world();
      for (const cursor of [
        "not-a-cursor",
        encodeCursor({ id: w.tOther }),
        encodeCursor({ id: "ckmissing000000000000000" }),
        Buffer.from(
          JSON.stringify({
            id: w.tSara,
            sortValue: "yesterday",
            pinnedAt: null,
          }),
        ).toString("base64url"),
      ]) {
        const res = await inbox(w.producer, { cursor });
        expect(res.status).toBe(400);
        expect(res.body.code).toBe("VALIDATION_FAILED");
      }
    });
  });

  // ---------------------------------------------------------------------------
  // Reply
  // ---------------------------------------------------------------------------

  describe("reply", () => {
    it("replies to a message of the same thread and returns its quote", async () => {
      const w = await world();
      const question = await sent(
        w.producer,
        w.tSara,
        "Are you free\non the 12th?",
      );
      const res = await send(w.sara, w.tSara, "Yes I am", question).expect(201);
      expect(res.body.message.replyTo).toEqual({
        id: question,
        kind: "USER",
        fromId: w.producer.userId,
        fromSide: "PRODUCER",
        excerpt: "Are you free on the 12th?",
        // Update 5: whether the replied-to message was deleted.
        deleted: false,
      });

      // Replying to one's own message is fine too.
      const own = await send(
        w.sara,
        w.tSara,
        "Also",
        res.body.message.id,
      ).expect(201);
      expect(own.body.message.replyTo).toMatchObject({
        fromId: w.sara.userId,
        fromSide: "TALENT",
        excerpt: "Yes I am",
      });

      // The message list draws the quote without another request.
      const list = await request(server())
        .get(`/v1/threads/${w.tSara}/messages`)
        .set(auth(w.producer))
        .expect(200);
      const byId = new Map(
        (list.body.items as Array<{ id: string; replyTo: unknown }>).map(
          (m) => [m.id, m.replyTo],
        ),
      );
      expect(byId.get(question)).toBeNull();
      expect(byId.get(res.body.message.id)).toMatchObject({
        id: question,
        fromSide: "PRODUCER",
      });
    });

    it("gives one answer for another thread's message and an unknown id", async () => {
      const w = await world();
      const elsewhere = await sent(w.producer, w.tOmar, "Omar only");
      const other = await send(w.sara, w.tSara, "hi", elsewhere);
      const unknown = await send(
        w.sara,
        w.tSara,
        "hi",
        "ckunknown000000000000000",
      );
      for (const res of [other, unknown]) {
        expect(res.status).toBe(400);
        expect(res.body).toMatchObject({
          code: "REPLY_TARGET_INVALID",
          params: { reason: "NOT_IN_THREAD" },
        });
      }
      expect(other.body.detail).toBe(unknown.body.detail);
      expect(await prisma.message.count({ where: { threadId: w.tSara } })).toBe(
        0,
      );
    });

    it("refuses a reply to a SYSTEM line", async () => {
      const w = await world();
      const line = await systemLine(w.tSara, w.sara.userId, "Shortlisted.");
      const res = await send(w.sara, w.tSara, "Thanks", line);
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({
        code: "REPLY_TARGET_INVALID",
        params: { reason: "SYSTEM_MESSAGE" },
      });
    });

    it("answers a closed thread before the reply target", async () => {
      const w = await world();
      const msg = await sent(w.producer, w.tSara, "Hi");
      await prisma.thread.update({
        where: { id: w.tSara },
        data: { closedAt: new Date(), conversationStatus: "ARCHIVED" },
      });
      const res = await send(w.sara, w.tSara, "Late", msg);
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("THREAD_CLOSED");
    });

    it("answers a blocked thread before the reply target, on both sides", async () => {
      const w = await world();
      const elsewhere = await sent(w.producer, w.tOmar, "In another thread");
      await seed
        .block(w.sara, { producerId: w.producer.profileId })
        .expect(200);
      for (const target of [elsewhere, "ckunknown000000000000000"]) {
        const talent = await send(w.sara, w.tSara, "hi", target);
        expect(talent.status).toBe(403);
        expect(talent.body.code).toBe("THREAD_BLOCKED");
        const producer = await send(w.producer, w.tSara, "hi", target);
        expect(producer.status).toBe(409);
        expect(producer.body.code).toBe("THREAD_CLOSED");
      }
      expect(await prisma.message.count({ where: { threadId: w.tSara } })).toBe(
        0,
      );
    });

    it("refuses a reply to the sender's own message in another of their threads", async () => {
      const w = await world();
      const own = await sent(w.producer, w.tOmar, "Mine, in Omar's thread");
      const res = await send(w.producer, w.tSara, "hi", own);
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({
        code: "REPLY_TARGET_INVALID",
        params: { reason: "NOT_IN_THREAD" },
      });
      // Same in the other direction for a talent with two producers.
      const saraOwn = await sent(w.sara, w.tOther, "Mine, to Other House");
      const talentRes = await send(w.sara, w.tSara, "hi", saraOwn);
      expect(talentRes.status).toBe(400);
      expect(talentRes.body.params).toEqual({ reason: "NOT_IN_THREAD" });
    });

    it("validates replyToMessageId and still takes null as not a reply", async () => {
      const w = await world();
      const blank = await send(w.sara, w.tSara, "hi", "");
      expect(blank.status).toBe(400);
      expect(blank.body.code).toBe("VALIDATION_FAILED");
      const plain = await send(w.sara, w.tSara, "hi", null).expect(201);
      expect(plain.body.message.replyTo).toBeNull();
    });

    it("cuts a long quote, keeps Arabic, and shows a moderation redaction", async () => {
      const w = await world();
      const long = await sent(w.producer, w.tSara, "word ".repeat(60).trim());
      const arabic = await sent(w.producer, w.tSara, "موعد التصوير يوم الخميس");
      const redacted = await sent(w.producer, w.tSara, "Something rude");
      await prisma.message.update({
        where: { id: redacted },
        data: { body: CONTACT_REDACTION_MARKER },
      });
      const a = await send(w.sara, w.tSara, "ok", long).expect(201);
      const b = await send(w.sara, w.tSara, "تمام", arabic).expect(201);
      const c = await send(w.sara, w.tSara, "?", redacted).expect(201);
      expect(Array.from(a.body.message.replyTo.excerpt)).toHaveLength(100);
      expect(a.body.message.replyTo.excerpt.endsWith("…")).toBe(true);
      expect(b.body.message.replyTo.excerpt).toBe("موعد التصوير يوم الخميس");
      expect(c.body.message.replyTo.excerpt).toBe(CONTACT_REDACTION_MARKER);
    });

    it("keeps the reply when its target row is removed (FK set null)", async () => {
      const w = await world();
      const target = await sent(w.producer, w.tSara, "Soon gone");
      const reply = await send(w.sara, w.tSara, "ok", target).expect(201);
      await prisma.message.delete({ where: { id: target } });
      const list = await request(server())
        .get(`/v1/threads/${w.tSara}/messages`)
        .set(auth(w.sara))
        .expect(200);
      expect(list.body.items).toEqual([
        expect.objectContaining({
          id: reply.body.message.id,
          body: "ok",
          replyTo: null,
        }),
      ]);
    });
  });

  // ---------------------------------------------------------------------------
  // Filters
  // ---------------------------------------------------------------------------

  describe("filters", () => {
    it("unread=true lists threads with something unread for the caller, matching unreadCount", async () => {
      const w = await world();
      await sent(w.sara, w.tSara, "From Sara"); // unread for the producer
      await sent(w.producer, w.tOmar, "From the producer"); // read side: Omar
      await systemLine(w.tLaila, w.producer.userId, "Line for the producer");
      await setLastMessageAt(w.tSara, minutesAgo(1));
      await setLastMessageAt(w.tLaila, minutesAgo(2));

      const res = await inbox(w.producer, { unread: "true" }).expect(200);
      expect(res.body.items.map((t: { id: string }) => t.id)).toEqual([
        w.tSara,
        w.tLaila,
      ]);
      for (const item of res.body.items) expect(item.unreadCount).toBe(1);
      expect(await inboxIds(w.omar, { unread: "true" })).toEqual([w.tOmar]);
      expect(await inboxIds(w.sara, { unread: "true" })).toEqual([]);

      await request(server())
        .post(`/v1/threads/${w.tSara}/read`)
        .set(auth(w.producer))
        .expect(200);
      expect(await inboxIds(w.producer, { unread: "true" })).toEqual([
        w.tLaila,
      ]);
      // unread=false is no filter.
      expect(await inboxIds(w.producer, { unread: "false" })).toHaveLength(3);
    });

    it("pinned=true lists the caller's pins only", async () => {
      const w = await world();
      await pin(w.producer, w.tOmar).expect(200);
      await pin(w.sara, w.tSara).expect(200);
      expect(await inboxIds(w.producer, { pinned: "true" })).toEqual([w.tOmar]);
      expect(await inboxIds(w.sara, { pinned: "true" })).toEqual([w.tSara]);
      expect(await inboxIds(w.omar, { pinned: "true" })).toEqual([]);
    });

    it("refuses other flag values and a too-long q", async () => {
      const w = await world();
      const queries: Array<Record<string, string>> = [
        { unread: "1" },
        { pinned: "yes" },
        { q: "x".repeat(101) },
      ];
      for (const query of queries) {
        const res = await inbox(w.producer, query);
        expect(res.status).toBe(400);
        expect(res.body.code).toBe("VALIDATION_FAILED");
      }
    });

    describe("q", () => {
      it("matches the other person's name, case-insensitively, on both sides", async () => {
        const w = await world();
        expect(await inboxIds(w.producer, { q: "sARA" })).toEqual([w.tSara]);
        expect(await inboxIds(w.producer, { q: "ليلى" })).toEqual([w.tLaila]);
        expect(await inboxIds(w.sara, { q: "mizan" })).toEqual([w.tSara]);
        expect(await inboxIds(w.sara, { q: "other house" })).toEqual([
          w.tOther,
        ]);
      });

      it("never matches the caller's own name", async () => {
        const w = await world();
        expect(await inboxIds(w.producer, { q: "Mizan" })).toEqual([]);
        expect(await inboxIds(w.omar, { q: "Omar" })).toEqual([]);
      });

      it("matches the project title and the role title, partial words included", async () => {
        const w = await world();
        await setLastMessageAt(w.tSara, minutesAgo(1));
        await setLastMessageAt(w.tOmar, minutesAgo(2));
        expect(await inboxIds(w.producer, { q: "cairo NIGHTS" })).toEqual([
          w.tSara,
          w.tOmar,
        ]);
        expect(await inboxIds(w.producer, { q: "ight" })).toEqual([
          w.tSara,
          w.tOmar,
        ]);
        expect(await inboxIds(w.producer, { q: "النيل" })).toEqual([w.tLaila]);
        expect(await inboxIds(w.producer, { q: "narr" })).toEqual([w.tOmar]);
        expect(await inboxIds(w.producer, { q: "dancer" })).toEqual([w.tSara]);
      });

      it("matches USER message text, Arabic and partial words, never SYSTEM lines", async () => {
        const w = await world();
        await sent(w.laila, w.tLaila, "موعد التصوير يوم الخميس");
        await sent(w.omar, w.tOmar, "See you at the Rehearsal");
        await systemLine(w.tSara, w.producer.userId, "zebra crossing booked");
        expect(await inboxIds(w.producer, { q: "التصو" })).toEqual([w.tLaila]);
        expect(await inboxIds(w.producer, { q: "rehears" })).toEqual([w.tOmar]);
        expect(await inboxIds(w.omar, { q: "REHEARSAL" })).toEqual([w.tOmar]);
        expect(await inboxIds(w.producer, { q: "zebra" })).toEqual([]);
      });

      describe("Arabic letter forms", () => {
        // Each pair in both spellings: alef with hamza above / below, with
        // madda, wasla (all = bare alef), alef maksura = yeh, teh marbuta =
        // heh. One thread holds the first spellings, one the second, one
        // neither; every spelling must find exactly the first two.
        const FIRST = "أمل إطار آخر ٱسم على مدرسة";
        const SECOND = "امل اطار اخر اسم علي مدرسه";
        const TERMS = [
          ["أمل", "امل"],
          ["إطار", "اطار"],
          ["آخر", "اخر"],
          ["ٱسم", "اسم"],
          ["على", "علي"],
          ["مدرسة", "مدرسه"],
        ];

        async function expectFolded(
          viewer: { token: string },
          first: string,
          second: string,
        ) {
          for (const pair of TERMS) {
            for (const q of pair) {
              const ids = await inboxIds(viewer, { q });
              expect({ q, ids: [...ids].sort() }).toEqual({
                q,
                ids: [first, second].sort(),
              });
            }
          }
        }

        /** Three threads of one talent with one producer, by role. */
        async function threeRoles(projectTitle: string, roles: string[]) {
          const producer = await seed.producer("Mizan Studios");
          const talent = await seed.talent("Sara Test");
          const projectId = await project(producer.profileId, projectTitle);
          const ids: string[] = [];
          for (const title of roles) {
            ids.push(
              await thread(talent, producer, await role(projectId, title)),
            );
          }
          return { producer, talent, ids };
        }

        it("in the talent's name (the producer searching)", async () => {
          const producer = await seed.producer("Mizan Studios");
          const projectId = await project(producer.profileId, "Cairo Nights");
          const ids: string[] = [];
          for (const name of [FIRST, SECOND, "Omar Test"]) {
            const talent = await seed.talent(name);
            ids.push(
              await thread(talent, producer, await role(projectId, "Lead")),
            );
          }
          await expectFolded(producer, ids[0], ids[1]);
        });

        it("in the producer's name (the talent searching)", async () => {
          const talent = await seed.talent("Sara Test");
          const ids: string[] = [];
          for (const name of [FIRST, SECOND, "Other House"]) {
            const producer = await seed.producer(name);
            const projectId = await project(producer.profileId, "Cairo Nights");
            ids.push(
              await thread(talent, producer, await role(projectId, "Lead")),
            );
          }
          await expectFolded(talent, ids[0], ids[1]);
        });

        it("in the project title", async () => {
          const producer = await seed.producer("Mizan Studios");
          const talent = await seed.talent("Sara Test");
          const ids: string[] = [];
          for (const title of [FIRST, SECOND, "Cairo Nights"]) {
            const projectId = await project(producer.profileId, title);
            ids.push(
              await thread(talent, producer, await role(projectId, "Lead")),
            );
          }
          await expectFolded(producer, ids[0], ids[1]);
          // A non-Arabic term is matched as before, case-insensitively.
          expect(await inboxIds(producer, { q: "cAIRO" })).toEqual([ids[2]]);
        });

        it("in the role title", async () => {
          const { producer, ids } = await threeRoles("Cairo Nights", [
            FIRST,
            SECOND,
            "Lead dancer",
          ]);
          await expectFolded(producer, ids[0], ids[1]);
          expect(await inboxIds(producer, { q: "DANCER" })).toEqual([ids[2]]);
        });

        it("in USER message text, with LIKE metacharacters still literal", async () => {
          const { producer, talent, ids } = await threeRoles("Cairo Nights", [
            "R1",
            "R2",
            "R3",
          ]);
          await sent(talent, ids[0], FIRST);
          await sent(talent, ids[1], SECOND);
          await sent(talent, ids[2], "See you at the rehearsal \\ 100%");
          await expectFolded(producer, ids[0], ids[1]);
          expect(await inboxIds(producer, { q: "REHEARSAL" })).toEqual([
            ids[2],
          ]);
          expect(await inboxIds(producer, { q: "مدرس_" })).toEqual([]);
          expect(await inboxIds(producer, { q: "مدرس%" })).toEqual([]);
          expect(await inboxIds(producer, { q: "\\ 100%" })).toEqual([ids[2]]);
        });
      });

      it("matches % and _ literally", async () => {
        const w = await world();
        await sent(w.omar, w.tOmar, "Fee is 100% agreed");
        expect(await inboxIds(w.producer, { q: "%" })).toEqual([w.tOmar]);
        expect(await inboxIds(w.producer, { q: "_" })).toEqual([]);
      });

      it("matches a backslash literally", async () => {
        const w = await world();
        await sent(w.omar, w.tOmar, "Saved it under scripts\\draft two");
        await sent(w.laila, w.tLaila, "No slashes here, scripts draft");
        expect(await inboxIds(w.producer, { q: "\\" })).toEqual([w.tOmar]);
        expect(await inboxIds(w.producer, { q: "s\\d" })).toEqual([w.tOmar]);
        // A backslash is not an escape: "\\%" is a backslash then a percent.
        expect(await inboxIds(w.producer, { q: "\\%" })).toEqual([]);
      });

      it("treats a blank q as no search", async () => {
        const w = await world();
        expect(await inboxIds(w.producer, { q: "   " })).toHaveLength(3);
      });

      it("never reaches another person's thread or messages", async () => {
        const w = await world();
        await sent(w.omar, w.tOmar, "secret-word-omar");
        await sent(w.sara, w.tOther, "secret-word-other");
        // Sara's own threads do not hold Omar's text.
        expect(await inboxIds(w.sara, { q: "secret-word-omar" })).toEqual([]);
        // The other producer cannot reach Mizan's threads.
        expect(
          await inboxIds(w.otherProducer, { q: "secret-word-omar" }),
        ).toEqual([]);
        expect(await inboxIds(w.otherProducer, { q: "Cairo" })).toEqual([]);
        // Mizan cannot reach the other producer's thread with Sara.
        expect(await inboxIds(w.producer, { q: "secret-word-other" })).toEqual(
          [],
        );
        expect(await inboxIds(w.producer, { q: "Red Sea" })).toEqual([]);
        expect(
          await inboxIds(w.otherProducer, { q: "secret-word-other" }),
        ).toEqual([w.tOther]);
      });

      it("keeps today's closed and blocked visibility", async () => {
        const w = await world();
        await sent(w.omar, w.tOmar, "closing-term");
        await sent(w.sara, w.tSara, "blocking-term");
        await prisma.thread.update({
          where: { id: w.tOmar },
          data: { closedAt: new Date(), conversationStatus: "ARCHIVED" },
        });
        await seed
          .block(w.sara, { producerId: w.producer.profileId })
          .expect(200);

        // The plain list and the searched list agree on what is visible.
        expect(await inboxIds(w.producer)).toEqual([w.tLaila]);
        expect(await inboxIds(w.producer, { q: "closing-term" })).toEqual([]);
        expect(await inboxIds(w.producer, { q: "blocking-term" })).toEqual([]);
        expect(
          await inboxIds(w.producer, { q: "closing-term", state: "all" }),
        ).toEqual([w.tOmar]);
        expect(
          await inboxIds(w.producer, { q: "blocking-term", state: "all" }),
        ).toEqual([w.tSara]);
        const talentSide = await inbox(w.sara, {
          q: "mizan",
          state: "all",
        }).expect(200);
        expect(talentSide.body.items).toEqual([
          expect.objectContaining({ id: w.tSara, closedByBlock: true }),
        ]);
        expect(
          await inboxIds(w.producer, {
            q: "closing-term",
            status: "ARCHIVED",
          }),
        ).toEqual([w.tOmar]);
      });
    });

    it("combines unread, pinned, q, status and state, and pages the result", async () => {
      const w = await world();
      const projectId = await project(w.producer.profileId, "Cairo Nights II");
      const extra: string[] = [];
      for (let i = 0; i < 3; i += 1) {
        const id = await thread(
          w.omar,
          w.producer,
          await role(projectId, `Extra ${i}`),
        );
        await sent(w.omar, id, `combo message ${i}`);
        await setLastMessageAt(id, minutesAgo(10 + i));
        await pin(w.producer, id).expect(200);
        await new Promise((r) => setTimeout(r, 5)); // distinct pin times
        extra.push(id);
      }
      await sent(w.sara, w.tSara, "combo message sara"); // unread, not pinned
      await pin(w.producer, w.tLaila).expect(200); // pinned, no match
      // Newest pin first: extra[2], extra[1], extra[0].
      const pages = await allPages(w.producer, {
        unread: "true",
        pinned: "true",
        q: "combo",
        status: "PENDING",
        limit: "1",
      });
      expect(pages).toEqual([[extra[2]], [extra[1]], [extra[0]]]);

      await request(server())
        .post(`/v1/threads/${extra[1]}/read`)
        .set(auth(w.producer))
        .expect(200);
      expect(
        await inboxIds(w.producer, {
          unread: "true",
          pinned: "true",
          q: "combo",
          state: "all",
        }),
      ).toEqual([extra[2], extra[0]]);
      expect(
        await inboxIds(w.producer, { q: "combo", status: "CONFIRMED" }),
      ).toEqual([]);
    });
  });

  // ---------------------------------------------------------------------------
  // A talent's rejected application (Q1.7: 404 by id, so hidden everywhere)
  // ---------------------------------------------------------------------------

  describe("a talent's rejected application", () => {
    it("leaves the thread out of the talent's list in every state and filter", async () => {
      const w = await world();
      await pin(w.sara, w.tSara).expect(200); // pinned before the rejection
      await sent(w.producer, w.tSara, "rejected-term from Mizan");
      await reject(w.tSara, true);

      const queries: Array<Record<string, string>> = [
        {},
        { state: "all" },
        { status: "ARCHIVED" },
        { pinned: "true" },
        { pinned: "true", state: "all" },
        { unread: "true", state: "all" },
        { q: "rejected-term", state: "all" },
        { q: "mizan", state: "all" },
        { q: "Cairo Nights", state: "all" },
      ];
      for (const query of queries) {
        expect(await inboxIds(w.sara, query)).not.toContain(w.tSara);
      }
      expect(await inboxIds(w.sara, { state: "all" })).toEqual([w.tOther]);
      await unpin(w.sara, w.tSara).expect(404);

      // The producer keeps the archive, searchable.
      expect(
        await inboxIds(w.producer, { q: "rejected-term", state: "all" }),
      ).toEqual([w.tSara]);
      expect(await inboxIds(w.producer, { status: "ARCHIVED" })).toEqual([
        w.tSara,
      ]);
    });

    it("leaves it out of mark-all-read", async () => {
      const w = await world();
      await sent(w.producer, w.tSara, "Unread, then rejected");
      await sent(w.otherProducer, w.tOther, "Unread elsewhere");
      await reject(w.tSara, true);

      await markAllRead(w.sara).expect(200, { count: 1 });
      const row = await prisma.thread.findUniqueOrThrow({
        where: { id: w.tSara },
      });
      expect(row.talentLastReadAt).toBeNull();
    });

    it("leaves it out of the unread count and the badge, even before the close lands", async () => {
      const w = await world();
      await sent(w.producer, w.tSara, "Unread, then rejected");
      await sent(w.otherProducer, w.tOther, "Unread elsewhere");
      await reject(w.tSara, false); // the listener has not closed it yet

      expect(await inboxIds(w.sara)).toEqual([w.tOther]);
      expect(await inboxIds(w.sara, { unread: "true" })).toEqual([w.tOther]);
      expect(await unreadTotal(w.sara)).toBe(1);
      expect(await badge(w.sara)).toBe(1);
      // The producer's side is unchanged.
      expect(await inboxIds(w.producer)).toContain(w.tSara);
    });
  });

  // ---------------------------------------------------------------------------
  // Mark all read
  // ---------------------------------------------------------------------------

  describe("mark all read", () => {
    it("marks every thread the caller can list as read, on their side only", async () => {
      const w = await world();
      await sent(w.producer, w.tSara, "To Sara"); // unread for Sara
      await sent(w.sara, w.tSara, "To Mizan");
      await sent(w.omar, w.tOmar, "To Mizan too");
      await systemLine(w.tLaila, w.producer.userId, "Line for Mizan");
      await sent(w.sara, w.tOther, "To Other House");
      // A closed thread with something unread counts too.
      const closedRole = await role(
        await project(w.producer.profileId, "Archive"),
        "Old",
      );
      const tClosed = await thread(w.omar, w.producer, closedRole);
      await sent(w.omar, tClosed, "Before the close");
      await prisma.thread.update({
        where: { id: tClosed },
        data: { closedAt: new Date(), conversationStatus: "ARCHIVED" },
      });

      expect(await unreadTotal(w.producer)).toBe(3);
      const badgeBefore = await badge(w.producer);

      const res = await markAllRead(w.producer).expect(200);
      expect(res.body).toEqual({ count: 4 });

      expect(await unreadTotal(w.producer)).toBe(0);
      expect(
        await inboxIds(w.producer, { unread: "true", state: "all" }),
      ).toEqual([]);
      // The badge drops its thread half: the two open threads with an
      // unread USER message (the SYSTEM line never counted there).
      expect(await badge(w.producer)).toBe(badgeBefore - 2);

      // Nobody else's read marks moved.
      expect(await inboxIds(w.sara, { unread: "true" })).toEqual([w.tSara]);
      expect(await inboxIds(w.otherProducer, { unread: "true" })).toEqual([
        w.tOther,
      ]);

      // Nothing left: a repeat answers 0.
      await markAllRead(w.producer).expect(200, { count: 0 });

      // A new message makes its thread unread again.
      await sent(w.omar, w.tOmar, "One more");
      expect(await inboxIds(w.producer, { unread: "true" })).toEqual([w.tOmar]);
    });

    it("counts each thread once when two calls race", async () => {
      const w = await world();
      await sent(w.sara, w.tSara, "a");
      await sent(w.omar, w.tOmar, "b");
      await sent(w.laila, w.tLaila, "c");
      const [one, two] = await Promise.all([
        markAllRead(w.producer),
        markAllRead(w.producer),
      ]);
      expect(one.status).toBe(200);
      expect(two.status).toBe(200);
      expect(one.body.count + two.body.count).toBe(3);
      expect(await unreadTotal(w.producer)).toBe(0);
    });

    it("works for a talent, on the talent's side only", async () => {
      const w = await world();
      await sent(w.producer, w.tSara, "To Sara from Mizan");
      await sent(w.otherProducer, w.tOther, "To Sara from Other House");
      await sent(w.sara, w.tSara, "To Mizan from Sara");
      await sent(w.producer, w.tOmar, "To Omar");
      expect(await unreadTotal(w.sara)).toBe(2);

      await markAllRead(w.sara).expect(200, { count: 2 });

      expect(await unreadTotal(w.sara)).toBe(0);
      expect(await badge(w.sara)).toBe(0);
      expect(await inboxIds(w.sara, { unread: "true", state: "all" })).toEqual(
        [],
      );
      // The producers' and the other talent's marks did not move.
      expect(await inboxIds(w.producer, { unread: "true" })).toEqual([w.tSara]);
      expect(await inboxIds(w.omar, { unread: "true" })).toEqual([w.tOmar]);
    });

    it("never counts a SYSTEM line addressed to the other side", async () => {
      const w = await world();
      // Narrates the producer's own action: addressed to the talent.
      await systemLine(w.tSara, w.sara.userId, "Shortlisted (for Sara)");
      // Narrates the talent's own action: addressed to the producer.
      await systemLine(w.tOmar, w.producer.userId, "Accepted (for Mizan)");

      expect(await inboxIds(w.sara, { unread: "true" })).toEqual([w.tSara]);
      expect(await inboxIds(w.omar, { unread: "true" })).toEqual([]);
      expect(await inboxIds(w.producer, { unread: "true" })).toEqual([w.tOmar]);

      await markAllRead(w.omar).expect(200, { count: 0 });
      await markAllRead(w.producer).expect(200, { count: 1 });
      await markAllRead(w.sara).expect(200, { count: 1 });
      const row = await prisma.thread.findUniqueOrThrow({
        where: { id: w.tOmar },
      });
      expect(row.talentLastReadAt).toBeNull();
    });

    it("never moves a read mark back", async () => {
      const w = await world();
      const mark = minutesAgo(5);
      await prisma.thread.update({
        where: { id: w.tSara },
        data: { producerLastReadAt: mark },
      });
      await sent(w.sara, w.tSara, "Newer than the mark");
      // A call whose clock reads earlier than the stored mark (a single
      // mark-read that landed first) keeps the later mark.
      const repo = ctx.app.get(MessagingRepository);
      expect(
        await repo.markAllRead(
          "PRODUCER",
          w.producer.profileId,
          minutesAgo(10),
        ),
      ).toBe(1);
      const row = await prisma.thread.findUniqueOrThrow({
        where: { id: w.tSara },
      });
      expect(row.producerLastReadAt?.toISOString()).toBe(mark.toISOString());
    });

    it("answers 0 for a caller with no threads", async () => {
      const lonely = await seed.talent("No Threads");
      await markAllRead(lonely).expect(200, { count: 0 });
    });
  });

  // ---------------------------------------------------------------------------
  // Migrations 20261221110000 / 110100 / 110200 (ux_b2_*)
  // ---------------------------------------------------------------------------

  describe("migration", () => {
    it("reads existing threads as unpinned and messages as non-replies", async () => {
      const w = await world();
      const msg = await sent(w.sara, w.tSara, "Plain");
      const row = await prisma.thread.findUniqueOrThrow({
        where: { id: w.tSara },
      });
      expect(row).toMatchObject({
        talentPinnedAt: null,
        producerPinnedAt: null,
      });
      const message = await prisma.message.findUniqueOrThrow({
        where: { id: msg },
      });
      expect(message.replyToId).toBeNull();
    });

    it("leaves the reply foreign key validated", async () => {
      const rows = await prisma.$queryRaw<Array<{ convalidated: boolean }>>`
        SELECT convalidated FROM pg_constraint
        WHERE conname = 'Message_replyToId_fkey'`;
      expect(rows).toEqual([{ convalidated: true }]);
    });

    it("creates the pin indexes and a folded trigram index the search query can use", async () => {
      const indexes = await prisma.$queryRaw<
        Array<{ indexname: string; indexdef: string }>
      >`SELECT indexname, indexdef FROM pg_indexes
        WHERE indexname IN (
          'Message_body_fold_trgm_idx',
          'Message_replyToId_idx',
          'Thread_talentId_talentPinnedAt_idx',
          'Thread_producerId_producerPinnedAt_idx'
        )`;
      expect(indexes.map((i) => i.indexname).sort()).toEqual([
        "Message_body_fold_trgm_idx",
        "Message_replyToId_idx",
        "Thread_producerId_producerPinnedAt_idx",
        "Thread_talentId_talentPinnedAt_idx",
      ]);
      // Built on the same fold as the query (arabic-fold.ts).
      const trigram = indexes.find(
        (i) => i.indexname === "Message_body_fold_trgm_idx",
      );
      expect(trigram?.indexdef).toContain(
        `USING gin (translate(body, '${ARABIC_FOLD_FROM}'::text, '${ARABIC_FOLD_TO}'::text)`,
      );
      // USER messages only: the search never matches SYSTEM lines.
      expect(trigram?.indexdef).toMatch(
        / (\w+\.)?gin_trgm_ops\) WHERE \(kind = 'USER'::"MessageKind"\)$/,
      );

      // The exact expression the inbox search writes uses it.
      const plan = await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL enable_seqscan = off");
        return tx.$queryRaw<Array<{ "QUERY PLAN": string }>>(Prisma.sql`
          EXPLAIN SELECT m."id" FROM "Message" m
          WHERE m."kind" = 'USER'
            AND ${foldArabicSql(Prisma.sql`m."body"`)} ILIKE ${"%مدرسه%"}`);
      });
      expect(plan.map((r) => r["QUERY PLAN"]).join("\n")).toContain(
        "Message_body_fold_trgm_idx",
      );
    });
  });
});
