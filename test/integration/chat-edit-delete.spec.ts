import request from "supertest";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { CONTACT_REDACTION_MARKER } from "../../src/modules/moderation/moderation.constants";
import {
  type BlockParty,
  TalentBlockFixtures,
} from "../helpers/talent-block-fixtures";
import { createTestApp, type TestApp } from "../helpers/test-app";

// =============================================================================
// Update 5 — a sender edits their own chat message for 15 minutes and
// deletes it at any time. Both sides then read "message deleted"; the text is
// kept for reports only (MessageEdit rows, Message.deletedBody) and never
// returned to either side: not in the chat, the inbox preview, a reply's
// quote or search. Everything goes through HTTP so guards, pipes and the real
// SQL run; rows are seeded through Prisma under this spec's phone prefix.
// =============================================================================

const PHONE_PREFIX = "+2010779885";
const MINUTE = 60_000;
const DELETED_EN = "This message was deleted";
const DELETED_AR = "تم حذف هذه الرسالة";

describe("integration — chat edit and delete (Update 5)", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let seed: TalentBlockFixtures;

  const server = () => ctx.app.getHttpServer();
  const auth = (party: { token: string }) => ({
    Authorization: `Bearer ${party.token}`,
  });

  /** Messages first (see messages-inbox.spec.ts: SET NULL keys to both users). */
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
  // Seeding and calls
  // ---------------------------------------------------------------------------

  interface World {
    talent: BlockParty;
    producer: BlockParty;
    projectId: string;
    threadId: string;
  }

  async function world(): Promise<World> {
    const talent = await seed.talent("Sara Test");
    const producer = await seed.producer("Mizan Studios");
    const project = await prisma.project.create({
      data: {
        producerId: producer.profileId,
        title: "Nile Story",
        type: "FILM",
        description: "A long enough description to satisfy the schema.",
        city: "Cairo",
        governorate: "Cairo",
        status: "PUBLISHED",
      },
    });
    const role = await prisma.role.create({
      data: {
        projectId: project.id,
        title: "Lead",
        category: "ACTOR",
        requiredSkills: [],
        dialects: [],
        payStatus: "PAID",
        payAmountEgp: 5000,
        description: "A meaty role with several primary scenes.",
      },
    });
    const application = await seed.apply(
      role.id,
      talent.profileId,
      "SHORTLISTED",
    );
    const thread = await seed.thread(
      application.id,
      talent.profileId,
      producer.profileId,
    );
    return { talent, producer, projectId: project.id, threadId: thread.id };
  }

  function send(
    party: { token: string },
    threadId: string,
    body: string,
    replyToMessageId?: string,
  ) {
    return request(server())
      .post(`/v1/threads/${threadId}/messages`)
      .set(auth(party))
      .send(replyToMessageId ? { body, replyToMessageId } : { body });
  }

  async function sent(
    party: { token: string },
    threadId: string,
    body: string,
    replyToMessageId?: string,
  ): Promise<string> {
    const res = await send(party, threadId, body, replyToMessageId).expect(201);
    return res.body.message.id as string;
  }

  function edit(
    party: { token: string },
    threadId: string,
    messageId: string,
    body: string,
  ) {
    return request(server())
      .patch(`/v1/threads/${threadId}/messages/${messageId}`)
      .set(auth(party))
      .send({ body });
  }

  function remove(
    party: { token: string },
    threadId: string,
    messageId: string,
  ) {
    return request(server())
      .delete(`/v1/threads/${threadId}/messages/${messageId}`)
      .set(auth(party));
  }

  async function messages(
    party: { token: string },
    threadId: string,
    query: Record<string, string> = {},
  ): Promise<Array<Record<string, unknown>>> {
    const res = await request(server())
      .get(`/v1/threads/${threadId}/messages`)
      .query(query)
      .set(auth(party))
      .expect(200);
    return res.body.items as Array<Record<string, unknown>>;
  }

  async function messageAs(
    party: { token: string },
    threadId: string,
    messageId: string,
  ): Promise<Record<string, unknown>> {
    const items = await messages(party, threadId);
    const found = items.find((m) => m.id === messageId);
    if (!found) throw new Error(`message ${messageId} not listed`);
    return found;
  }

  /** Move a message's sent time back, as if `minutes` had passed. */
  async function age(messageId: string, minutes: number): Promise<void> {
    await prisma.message.update({
      where: { id: messageId },
      data: { createdAt: new Date(Date.now() - minutes * MINUTE) },
    });
  }

  async function unreadCount(party: { token: string }): Promise<number> {
    const res = await request(server())
      .get("/v1/threads/me/unread-count")
      .set(auth(party))
      .expect(200);
    return res.body.totalUnreadCount as number;
  }

  async function setLocale(userId: string, locale: "en" | "ar") {
    await prisma.user.update({ where: { id: userId }, data: { locale } });
  }

  // ---------------------------------------------------------------------------
  // Edit
  // ---------------------------------------------------------------------------

  describe("edit", () => {
    it("lets the sender change their own message within 15 minutes; both sides read the new text", async () => {
      const w = await world();
      const id = await sent(w.talent, w.threadId, "See you on Monday");
      await age(id, 14);

      const res = await edit(w.talent, w.threadId, id, "See you on Tuesday");
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        id,
        body: "See you on Tuesday",
        deletedAt: null,
      });
      expect(res.body.editedAt).toEqual(expect.any(String));
      expect(res.body.editableUntil).toEqual(expect.any(String));

      const other = await messageAs(w.producer, w.threadId, id);
      expect(other).toMatchObject({
        body: "See you on Tuesday",
        editableUntil: null,
      });
      expect(other.editedAt).toEqual(res.body.editedAt);

      // The replaced text is kept for reports, never returned.
      const edits = await prisma.messageEdit.findMany({
        where: { messageId: id },
      });
      expect(edits.map((e) => e.body)).toEqual(["See you on Monday"]);
      expect(JSON.stringify(other)).not.toContain("Monday");
    });

    it("keeps every replaced text, oldest first", async () => {
      const w = await world();
      const id = await sent(w.talent, w.threadId, "one");
      await edit(w.talent, w.threadId, id, "two").expect(200);
      await edit(w.talent, w.threadId, id, "three").expect(200);
      const edits = await prisma.messageEdit.findMany({
        where: { messageId: id },
        orderBy: { replacedAt: "asc" },
      });
      expect(edits.map((e) => e.body)).toEqual(["one", "two"]);
    });

    it("changes nothing for the same text again", async () => {
      const w = await world();
      const id = await sent(w.talent, w.threadId, "same");
      const res = await edit(w.talent, w.threadId, id, "same").expect(200);
      expect(res.body.editedAt).toBeNull();
      expect(await prisma.messageEdit.count({ where: { messageId: id } })).toBe(
        0,
      );
    });

    it("refuses after 15 minutes, saying when the window closed", async () => {
      const w = await world();
      const id = await sent(w.talent, w.threadId, "too late");
      await age(id, 16);
      const res = await edit(w.talent, w.threadId, id, "changed");
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({
        code: "MESSAGE_EDIT_WINDOW_CLOSED",
        params: { reason: "EXPIRED" },
      });
      const row = await prisma.message.findUniqueOrThrow({ where: { id } });
      expect(res.body.params.editableUntil).toBe(
        new Date(row.createdAt.getTime() + 15 * MINUTE).toISOString(),
      );
      expect(row.body).toBe("too late");
      // The listing agrees: no editableUntil on it any more.
      expect((await messageAs(w.talent, w.threadId, id)).editableUntil).toBe(
        null,
      );
    });

    it("never lets a message a moderator hid be edited back", async () => {
      const w = await world();
      const id = await sent(w.talent, w.threadId, "something reported");
      await prisma.message.update({
        where: { id },
        data: { body: CONTACT_REDACTION_MARKER },
      });
      const res = await edit(w.talent, w.threadId, id, "something reported");
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({
        code: "MESSAGE_EDIT_WINDOW_CLOSED",
        params: { reason: "MODERATED" },
      });
    });

    it("refuses someone else's message and a SYSTEM line (403), and another thread's or an unknown id (404)", async () => {
      const w = await world();
      const theirs = await sent(w.producer, w.threadId, "From the producer");
      const mine = await sent(w.talent, w.threadId, "From the talent");
      const line = await prisma.message.create({
        data: {
          threadId: w.threadId,
          toId: w.talent.userId,
          kind: "SYSTEM",
          body: "Shortlisted",
          systemEventType: "application.shortlisted",
        },
      });

      const notYours = await edit(w.talent, w.threadId, theirs, "x");
      expect(notYours.status).toBe(403);
      expect(notYours.body.code).toBe("MESSAGE_NOT_YOURS");
      const system = await edit(w.talent, w.threadId, line.id, "x");
      expect(system.status).toBe(403);
      expect(system.body.code).toBe("MESSAGE_NOT_YOURS");

      const otherWorld = await world();
      const elsewhere = await edit(w.talent, otherWorld.threadId, mine, "x");
      expect(elsewhere.status).toBe(404); // not their thread at all
      const wrongThread = await edit(
        otherWorld.talent,
        otherWorld.threadId,
        mine,
        "x",
      );
      expect(wrongThread.status).toBe(404);
      expect(wrongThread.body.code).toBe("MESSAGE_NOT_FOUND");
      const unknown = await edit(w.talent, w.threadId, "no-such-id", "x");
      expect(unknown.status).toBe(404);
      expect(unknown.body.code).toBe("MESSAGE_NOT_FOUND");
    });

    it("masks contact details and flags the message, as a send does", async () => {
      const w = await world();
      const id = await sent(w.talent, w.threadId, "Call me later");
      const res = await edit(
        w.talent,
        w.threadId,
        id,
        "Call me on 01012345678",
      ).expect(200);
      expect(res.body.flagged).toBe(true);
      expect(res.body.body).not.toContain("01012345678");
      expect(res.body.body).toContain("[hidden]");
    });

    it("answers a validation error for an empty text", async () => {
      const w = await world();
      const id = await sent(w.talent, w.threadId, "hello");
      const res = await edit(w.talent, w.threadId, id, "   ");
      expect(res.status).toBe(400);
    });

    it("refuses in a closed chat, as a send does", async () => {
      const w = await world();
      const id = await sent(w.talent, w.threadId, "before the close");
      await prisma.thread.update({
        where: { id: w.threadId },
        data: { closedAt: new Date(), conversationStatus: "ARCHIVED" },
      });
      const res = await edit(w.talent, w.threadId, id, "after");
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("THREAD_CLOSED");
    });

    it("sends no notification and leaves the other side's unread count alone", async () => {
      const w = await world();
      const id = await sent(w.talent, w.threadId, "hello");
      const before = await unreadCount(w.producer);
      const bellBefore = await prisma.notification.count({
        where: { userId: w.producer.userId },
      });
      await edit(w.talent, w.threadId, id, "hello again").expect(200);
      await remove(w.talent, w.threadId, id).expect(200);
      expect(await unreadCount(w.producer)).toBe(before);
      expect(
        await prisma.notification.count({
          where: { userId: w.producer.userId },
        }),
      ).toBe(bellBefore);
    });
  });

  // ---------------------------------------------------------------------------
  // Delete
  // ---------------------------------------------------------------------------

  describe("delete", () => {
    it("deletes the sender's own message at any time; both sides read the deleted line in their language and never the text", async () => {
      const w = await world();
      await setLocale(w.producer.userId, "ar");
      const id = await sent(w.talent, w.threadId, "Secret plan for Friday");
      await age(id, 60 * 24 * 3); // three days on: no time limit

      const res = await remove(w.talent, w.threadId, id);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        id,
        body: DELETED_EN,
        flagged: false,
        editableUntil: null,
      });
      expect(res.body.deletedAt).toEqual(expect.any(String));

      const talentView = await messageAs(w.talent, w.threadId, id);
      expect(talentView).toMatchObject({ body: DELETED_EN });
      const producerView = await messageAs(w.producer, w.threadId, id);
      expect(producerView).toMatchObject({
        body: DELETED_AR,
        deletedAt: res.body.deletedAt,
      });
      for (const view of [res.body, talentView, producerView]) {
        expect(JSON.stringify(view)).not.toContain("Secret plan");
      }

      // Kept for reports only: moved out of body.
      const row = await prisma.message.findUniqueOrThrow({ where: { id } });
      expect(row.body).toBe("");
      expect(row.deletedBody).toBe("Secret plan for Friday");
    });

    it("answers a repeat with the same view", async () => {
      const w = await world();
      const id = await sent(w.talent, w.threadId, "once");
      const first = await remove(w.talent, w.threadId, id).expect(200);
      const second = await remove(w.talent, w.threadId, id).expect(200);
      expect(second.body).toEqual(first.body);
      const row = await prisma.message.findUniqueOrThrow({ where: { id } });
      expect(row.deletedBody).toBe("once");
    });

    it("refuses an edit after the delete (409 MESSAGE_DELETED)", async () => {
      const w = await world();
      const id = await sent(w.talent, w.threadId, "gone soon");
      await remove(w.talent, w.threadId, id).expect(200);
      const res = await edit(w.talent, w.threadId, id, "back again");
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("MESSAGE_DELETED");
    });

    it("refuses someone else's message and a SYSTEM line", async () => {
      const w = await world();
      const theirs = await sent(w.talent, w.threadId, "From the talent");
      const res = await remove(w.producer, w.threadId, theirs);
      expect(res.status).toBe(403);
      expect(res.body.code).toBe("MESSAGE_NOT_YOURS");
      const line = await prisma.message.create({
        data: {
          threadId: w.threadId,
          toId: w.talent.userId,
          kind: "SYSTEM",
          body: "Shortlisted",
          systemEventType: "application.shortlisted",
        },
      });
      const system = await remove(w.producer, w.threadId, line.id);
      expect(system.status).toBe(403);
      expect(system.body.code).toBe("MESSAGE_NOT_YOURS");
    });

    it("works in a closed chat", async () => {
      const w = await world();
      const id = await sent(w.talent, w.threadId, "before the close");
      await prisma.thread.update({
        where: { id: w.threadId },
        data: { closedAt: new Date(), conversationStatus: "ARCHIVED" },
      });
      const res = await remove(w.talent, w.threadId, id);
      expect(res.status).toBe(200);
      expect(res.body.body).toBe(DELETED_EN);
    });

    it("quotes the deleted line in a reply to a deleted message, never its text", async () => {
      const w = await world();
      await setLocale(w.talent.userId, "ar");
      const target = await sent(w.producer, w.threadId, "Bring the red dress");
      const reply = await sent(w.talent, w.threadId, "Okay", target);
      await remove(w.producer, w.threadId, target).expect(200);

      const talentReply = await messageAs(w.talent, w.threadId, reply);
      expect(talentReply.replyTo).toMatchObject({
        id: target,
        excerpt: DELETED_AR,
        deleted: true,
      });
      const producerReply = await messageAs(w.producer, w.threadId, reply);
      expect(producerReply.replyTo).toMatchObject({
        excerpt: DELETED_EN,
        deleted: true,
      });
      expect(JSON.stringify(talentReply)).not.toContain("red dress");

      // A new reply to the deleted message quotes the line too.
      const later = await send(w.talent, w.threadId, "Which one?", target);
      expect(later.status).toBe(201);
      expect(later.body.message.replyTo).toMatchObject({
        excerpt: DELETED_AR,
        deleted: true,
      });
    });

    it("drops what a deleted message replied to", async () => {
      const w = await world();
      const target = await sent(w.producer, w.threadId, "Question");
      const reply = await sent(w.talent, w.threadId, "Answer", target);
      await remove(w.talent, w.threadId, reply).expect(200);
      const view = await messageAs(w.producer, w.threadId, reply);
      expect(view.replyTo).toBeNull();
    });
  });

  // ---------------------------------------------------------------------------
  // Inbox preview, search, changedSince
  // ---------------------------------------------------------------------------

  describe("inbox and refresh", () => {
    async function inboxRow(party: { token: string }, threadId: string) {
      const res = await request(server())
        .get("/v1/threads/me")
        .set(auth(party))
        .expect(200);
      return (res.body.items as Array<Record<string, unknown>>).find(
        (t) => t.id === threadId,
      );
    }

    async function searchIds(party: { token: string }, q: string) {
      const res = await request(server())
        .get("/v1/threads/me")
        .query({ q })
        .set(auth(party))
        .expect(200);
      return (res.body.items as Array<{ id: string }>).map((t) => t.id);
    }

    it("previews the new text after an edit and the deleted line after a delete", async () => {
      const w = await world();
      await setLocale(w.producer.userId, "ar");
      const id = await sent(w.talent, w.threadId, "First draft");
      await edit(w.talent, w.threadId, id, "Second draft").expect(200);
      expect(await inboxRow(w.producer, w.threadId)).toMatchObject({
        lastMessageBody: "Second draft",
      });
      await remove(w.talent, w.threadId, id).expect(200);
      expect(await inboxRow(w.producer, w.threadId)).toMatchObject({
        lastMessageBody: DELETED_AR,
      });
      expect(await inboxRow(w.talent, w.threadId)).toMatchObject({
        lastMessageBody: DELETED_EN,
      });
    });

    it("never finds a thread by a deleted text, or by the text an edit replaced", async () => {
      const w = await world();
      const gone = await sent(w.talent, w.threadId, "zanzibar rehearsal");
      const changed = await sent(w.talent, w.threadId, "marrakech fitting");
      expect(await searchIds(w.producer, "zanzibar")).toEqual([w.threadId]);

      await remove(w.talent, w.threadId, gone).expect(200);
      await edit(w.talent, w.threadId, changed, "alexandria fitting").expect(
        200,
      );
      expect(await searchIds(w.producer, "zanzibar")).toEqual([]);
      expect(await searchIds(w.talent, "zanzibar")).toEqual([]);
      expect(await searchIds(w.producer, "marrakech")).toEqual([]);
      expect(await searchIds(w.producer, "alexandria")).toEqual([w.threadId]);
    });

    it("lists only what changed after changedSince", async () => {
      const w = await world();
      const untouched = await sent(w.talent, w.threadId, "untouched");
      const earlyEdit = await sent(w.talent, w.threadId, "edited early");
      await edit(w.talent, w.threadId, earlyEdit, "edited early!").expect(200);
      await new Promise((resolve) => setTimeout(resolve, 20));
      const since = new Date().toISOString();
      await new Promise((resolve) => setTimeout(resolve, 20));
      const edited = await sent(w.talent, w.threadId, "edited later");
      const deleted = await sent(w.talent, w.threadId, "deleted later");
      await edit(w.talent, w.threadId, edited, "edited later!").expect(200);
      await remove(w.talent, w.threadId, deleted).expect(200);

      const changed = await messages(w.producer, w.threadId, {
        changedSince: since,
      });
      expect(changed.map((m) => m.id)).toEqual([deleted, edited]);
      expect(changed.map((m) => m.id)).not.toContain(untouched);
      // Without it, everything as before (newest first).
      const all = await messages(w.producer, w.threadId);
      expect(all.map((m) => m.id)).toEqual([
        deleted,
        edited,
        earlyEdit,
        untouched,
      ]);
      // A value that is not a time is refused.
      await request(server())
        .get(`/v1/threads/${w.threadId}/messages`)
        .query({ changedSince: "yesterday" })
        .set(auth(w.producer))
        .expect(400);
    });
  });

  // ---------------------------------------------------------------------------
  // Project team (UX phase B6) and reports
  // ---------------------------------------------------------------------------

  describe("project team and reports", () => {
    it("lets a team member edit and delete their own messages, and nobody else's", async () => {
      const w = await world();
      const member = await seed.producer("Team Member Co");
      await prisma.projectMember.create({
        data: {
          projectId: w.projectId,
          userId: member.userId,
          permission: "EDITOR",
        },
      });
      const memberMessage = await sent(member, w.threadId, "From the team");
      const ownerMessage = await sent(w.producer, w.threadId, "From the owner");

      await edit(member, w.threadId, memberMessage, "From the team!").expect(
        200,
      );
      const ownerEdit = await edit(w.producer, w.threadId, memberMessage, "x");
      expect(ownerEdit.status).toBe(403);
      expect(ownerEdit.body.code).toBe("MESSAGE_NOT_YOURS");
      const memberDelete = await remove(member, w.threadId, ownerMessage);
      expect(memberDelete.status).toBe(403);
      expect(memberDelete.body.code).toBe("MESSAGE_NOT_YOURS");
      await remove(member, w.threadId, memberMessage).expect(200);
      expect((await messageAs(w.talent, w.threadId, memberMessage)).body).toBe(
        DELETED_EN,
      );
    });

    it("shows the admin a reported message's original, its edits and its deleted text", async () => {
      const w = await world();
      const id = await sent(w.producer, w.threadId, "Rude first version");
      const report = await request(server())
        .post("/v1/reports")
        .set(auth(w.talent))
        .send({ subjectType: "MESSAGE", subjectId: id, reason: "HARASSMENT" });
      expect(report.status).toBe(201);
      await edit(w.producer, w.threadId, id, "Softer version").expect(200);
      await remove(w.producer, w.threadId, id).expect(200);

      const res = await request(server())
        .get(`/v1/admin/reports/${report.body.id as string}`)
        .set("Authorization", `Bearer ${await seed.adminToken()}`)
        .expect(200);
      expect(res.body.subject).toMatchObject({
        exists: true,
        excerpt: "Softer version",
        ownerUserId: w.producer.userId,
        message: {
          deletedText: "Softer version",
          previousTexts: [
            { text: "Rude first version", replacedAt: expect.any(String) },
          ],
        },
      });
      expect(res.body.subject.message.editedAt).toEqual(expect.any(String));
      expect(res.body.subject.message.deletedAt).toEqual(expect.any(String));
    });
  });
});
