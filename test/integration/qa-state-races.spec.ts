// =============================================================================
// QA 2026-11-02 — state-machine races and stale-state transitions.
// -----------------------------------------------------------------------------
// Every check-then-write in the booking / application / tape / verification /
// report paths was a read followed by an unguarded write, so N parallel
// requests all passed the check. Each race here fires its requests together
// with Promise.all and asserts exactly one wins.
// =============================================================================
import request from "supertest";
import type { Server } from "node:http";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

const PARALLEL = 6;

interface Actor {
  readonly userId: string;
  readonly token: string;
}

interface ProducerActor extends Actor {
  readonly producerId: string;
}

interface TalentActor extends Actor {
  readonly talentId: string;
}

describe("integration — QA 2026-11-02 state races", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let tokens: TokenService;
  let server: Server;
  let phoneSeq = 0;

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
    tokens = ctx.app.get(TokenService);
    server = ctx.app.getHttpServer() as Server;
  });

  afterAll(async () => {
    await ctx.close();
  });

  beforeEach(async () => {
    await ctx.app.get(RedisService).getClient().flushdb();
    await prisma.$executeRawUnsafe('TRUNCATE TABLE "User" CASCADE');
  });

  // ===========================================================================
  // Fixtures — written straight to the DB so each scenario starts at the
  // state it is about, not after a dozen HTTP calls.
  // ===========================================================================

  function nextPhone(): string {
    phoneSeq += 1;
    return `+2010${String(phoneSeq).padStart(8, "0")}`;
  }

  async function makeProducer(): Promise<ProducerActor> {
    const user = await prisma.user.create({
      data: {
        phone: nextPhone(),
        role: "PRODUCER",
        roleConfirmedAt: new Date(),
        locale: "ar",
      },
    });
    const producer = await prisma.producerProfile.create({
      data: {
        userId: user.id,
        companyName: "Studio",
        companyType: "PRODUCTION_HOUSE",
        city: "Cairo",
        governorate: "Cairo",
        verified: true,
      },
    });
    const token = (
      await tokens.issuePair({ userId: user.id, role: "PRODUCER" })
    ).accessToken;
    return { userId: user.id, token, producerId: producer.id };
  }

  async function makeTalent(
    opts: { idVerifiedAt?: Date } = {},
  ): Promise<TalentActor> {
    const user = await prisma.user.create({
      data: {
        phone: nextPhone(),
        role: "TALENT",
        roleConfirmedAt: new Date(),
        locale: "ar",
      },
    });
    const talent = await prisma.talentProfile.create({
      data: {
        userId: user.id,
        displayName: `Talent ${phoneSeq}`,
        dob: new Date("1995-06-15T00:00:00.000Z"),
        gender: "MALE",
        city: "Cairo",
        governorate: "Cairo",
        categories: ["ACTOR"],
        languages: ["ARABIC"],
        skills: [],
        dialects: [],
        openToTravel: false,
        idVerifiedAt: opts.idVerifiedAt ?? null,
      },
    });
    const token = (await tokens.issuePair({ userId: user.id, role: "TALENT" }))
      .accessToken;
    return { userId: user.id, token, talentId: talent.id };
  }

  async function makeRole(
    producer: ProducerActor,
    opts: {
      headcount?: number;
      projectStatus?: "PUBLISHED" | "CLOSED";
      applyDeadline?: Date | null;
    } = {},
  ): Promise<{ projectId: string; roleId: string }> {
    const project = await prisma.project.create({
      data: {
        producerId: producer.producerId,
        title: "Race Project",
        type: "FILM",
        description: "A long enough description to satisfy the schema.",
        city: "Cairo",
        governorate: "Cairo",
        status: opts.projectStatus ?? "PUBLISHED",
        applyDeadline: opts.applyDeadline ?? null,
        closedAt: opts.projectStatus === "CLOSED" ? new Date() : null,
      },
    });
    const role = await prisma.role.create({
      data: {
        projectId: project.id,
        title: "Lead",
        headcount: opts.headcount ?? 1,
        gender: "MALE",
        category: "ACTOR",
        categories: ["ACTOR"],
        requiredSkills: [],
        dialects: [],
        payStatus: "PAID",
        payAmountEgp: 5000,
        description: "A role description long enough.",
      },
    });
    return { projectId: project.id, roleId: role.id };
  }

  async function makeApplication(
    roleId: string,
    talent: TalentActor,
    status: "SUBMITTED" | "SHORTLISTED" = "SHORTLISTED",
    extra: { hasTape?: boolean; createdAt?: Date } = {},
  ): Promise<string> {
    const app = await prisma.application.create({
      data: {
        roleId,
        talentId: talent.talentId,
        status,
        selectedMediaIds: [],
        hasTape: extra.hasTape ?? false,
        ...(extra.createdAt ? { createdAt: extra.createdAt } : {}),
      },
    });
    return app.id;
  }

  async function issueOffer(
    producer: ProducerActor,
    applicationId: string,
  ): Promise<string> {
    const res = await request(server)
      .post(`/v1/applications/${applicationId}/book`)
      .set("Authorization", `Bearer ${producer.token}`)
      .send({})
      .expect(201);
    return res.body.id as string;
  }

  function post(path: string, actor: Actor, body: object = {}) {
    return request(server)
      .post(path)
      .set("Authorization", `Bearer ${actor.token}`)
      .send(body);
  }

  function statuses(responses: { status: number }[]): number[] {
    return responses.map((r) => r.status).sort();
  }

  // ===========================================================================
  // Bookings
  // ===========================================================================

  describe("bookings", () => {
    it("parallel book on one application creates exactly one offer", async () => {
      const producer = await makeProducer();
      const talent = await makeTalent();
      const { roleId } = await makeRole(producer);
      const appId = await makeApplication(roleId, talent);

      const responses = await Promise.all(
        Array.from({ length: PARALLEL }, () =>
          post(`/v1/applications/${appId}/book`, producer),
        ),
      );

      expect(responses.filter((r) => r.status === 201)).toHaveLength(1);
      for (const r of responses.filter((x) => x.status !== 201)) {
        expect(r.status).toBe(409);
        expect(r.body.code).toBe("BOOKING_ACTIVE_CONFLICT");
      }
      expect(
        await prisma.booking.count({ where: { applicationId: appId } }),
      ).toBe(1);
    });

    it("accept and cancel sent together: one wins and the rows agree", async () => {
      const producer = await makeProducer();
      const talent = await makeTalent();
      const { roleId } = await makeRole(producer);
      const appId = await makeApplication(roleId, talent);
      const bookingId = await issueOffer(producer, appId);

      const [accept, cancel] = await Promise.all([
        post(`/v1/bookings/${bookingId}/accept`, talent),
        post(`/v1/bookings/${bookingId}/cancel`, producer, {}),
      ]);

      const booking = await prisma.booking.findUniqueOrThrow({
        where: { id: bookingId },
      });
      const app = await prisma.application.findUniqueOrThrow({
        where: { id: appId },
      });
      if (booking.status === "ACCEPTED") {
        // Accept ran first: the cancel must have seen ACCEPTED and cancelled
        // it — so ACCEPTED here means the cancel lost outright.
        expect(cancel.status).toBe(409);
        expect(app.status).toBe("BOOKED");
      } else {
        expect(booking.status).toBe("CANCELLED");
        expect(app.status).toBe("SHORTLISTED");
        // Either the accept lost, or it won and the cancel ran after it.
        expect([200, 409]).toContain(accept.status);
      }
      expect([accept.status, cancel.status]).toContain(200);
    });

    it("parallel accept of one offer succeeds once", async () => {
      const producer = await makeProducer();
      const talent = await makeTalent();
      const { roleId } = await makeRole(producer);
      const appId = await makeApplication(roleId, talent);
      const bookingId = await issueOffer(producer, appId);

      const responses = await Promise.all(
        Array.from({ length: PARALLEL }, () =>
          post(`/v1/bookings/${bookingId}/accept`, talent),
        ),
      );

      expect(responses.filter((r) => r.status === 200)).toHaveLength(1);
      for (const r of responses.filter((x) => x.status !== 200)) {
        expect(r.status).toBe(409);
        expect(r.body.code).toBe("BOOKING_INVALID_TRANSITION");
      }
    });

    it("enforces role headcount when several offers are accepted at once", async () => {
      const producer = await makeProducer();
      const { roleId } = await makeRole(producer, { headcount: 1 });
      const talents = await Promise.all([
        makeTalent(),
        makeTalent(),
        makeTalent(),
      ]);
      const offers: { talent: TalentActor; bookingId: string }[] = [];
      for (const talent of talents) {
        const appId = await makeApplication(roleId, talent);
        offers.push({ talent, bookingId: await issueOffer(producer, appId) });
      }

      const responses = await Promise.all(
        offers.map((o) => post(`/v1/bookings/${o.bookingId}/accept`, o.talent)),
      );

      expect(responses.filter((r) => r.status === 200)).toHaveLength(1);
      for (const r of responses.filter((x) => x.status !== 200)) {
        expect(r.status).toBe(409);
        expect(r.body.code).toBe("BOOKING_ROLE_FULL");
      }
      expect(
        await prisma.booking.count({ where: { roleId, status: "ACCEPTED" } }),
      ).toBe(1);
    });

    it("parallel complete of one booking succeeds once", async () => {
      const producer = await makeProducer();
      const talent = await makeTalent();
      const { roleId } = await makeRole(producer);
      const appId = await makeApplication(roleId, talent);
      const bookingId = await issueOffer(producer, appId);
      await post(`/v1/bookings/${bookingId}/accept`, talent).expect(200);

      const responses = await Promise.all(
        Array.from({ length: PARALLEL }, () =>
          post(`/v1/bookings/${bookingId}/complete`, producer),
        ),
      );
      expect(responses.filter((r) => r.status === 200)).toHaveLength(1);
      expect(statuses(responses.filter((r) => r.status !== 200))).toEqual(
        Array(PARALLEL - 1).fill(409),
      );
    });

    it("parallel decline of one offer succeeds once and counts once", async () => {
      const producer = await makeProducer();
      const talent = await makeTalent();
      const { roleId } = await makeRole(producer);
      const appId = await makeApplication(roleId, talent);
      const bookingId = await issueOffer(producer, appId);

      const responses = await Promise.all(
        Array.from({ length: PARALLEL }, () =>
          post(`/v1/bookings/${bookingId}/decline`, talent, {}),
        ),
      );
      expect(responses.filter((r) => r.status === 200)).toHaveLength(1);
      const app = await prisma.application.findUniqueOrThrow({
        where: { id: appId },
      });
      expect(app.declinedBookingCount).toBe(1);
    });
  });

  // ===========================================================================
  // An open offer cannot outlive the application it was made on
  // ===========================================================================

  describe("application leaves the shortlist → its ISSUED offer is cancelled", () => {
    it.each([
      ["withdraw", "talent"],
      ["reject", "producer"],
      ["unshortlist", "producer"],
    ] as const)(
      "%s cancels the offer and accept is refused",
      async (verb, by) => {
        const producer = await makeProducer();
        const talent = await makeTalent();
        const { roleId } = await makeRole(producer);
        const appId = await makeApplication(roleId, talent);
        const bookingId = await issueOffer(producer, appId);

        await post(
          `/v1/applications/${appId}/${verb}`,
          by === "talent" ? talent : producer,
        ).expect(200);

        const booking = await prisma.booking.findUniqueOrThrow({
          where: { id: bookingId },
        });
        expect(booking.status).toBe("CANCELLED");

        const accept = await post(`/v1/bookings/${bookingId}/accept`, talent);
        expect(accept.status).toBe(409);
        const app = await prisma.application.findUniqueOrThrow({
          where: { id: appId },
        });
        expect(app.status).not.toBe("BOOKED");
      },
    );

    it("withdraw racing accept never ends WITHDRAWN with an ACCEPTED booking", async () => {
      const producer = await makeProducer();
      const talent = await makeTalent();
      const { roleId } = await makeRole(producer);
      const appId = await makeApplication(roleId, talent);
      const bookingId = await issueOffer(producer, appId);

      await Promise.all([
        post(`/v1/applications/${appId}/withdraw`, talent),
        post(`/v1/bookings/${bookingId}/accept`, talent),
      ]);

      const booking = await prisma.booking.findUniqueOrThrow({
        where: { id: bookingId },
      });
      const app = await prisma.application.findUniqueOrThrow({
        where: { id: appId },
      });
      expect(
        (booking.status === "ACCEPTED" && app.status === "BOOKED") ||
          (booking.status === "CANCELLED" && app.status === "WITHDRAWN"),
      ).toBe(true);
    });
  });

  // ===========================================================================
  // Application transitions
  // ===========================================================================

  describe("applications", () => {
    it("parallel shortlist transitions once", async () => {
      const producer = await makeProducer();
      const talent = await makeTalent();
      const { roleId } = await makeRole(producer);
      const appId = await makeApplication(roleId, talent, "SUBMITTED");

      const responses = await Promise.all(
        Array.from({ length: PARALLEL }, () =>
          post(`/v1/applications/${appId}/shortlist`, producer),
        ),
      );

      expect(responses.filter((r) => r.status === 200)).toHaveLength(1);
      for (const r of responses.filter((x) => x.status !== 200)) {
        expect(r.status).toBe(409);
        expect(r.body.code).toBe("APPLICATION_INVALID_TRANSITION");
      }
    });

    it("a wrong-state transition is 409, not 403", async () => {
      const producer = await makeProducer();
      const talent = await makeTalent();
      const { roleId } = await makeRole(producer);
      const appId = await makeApplication(roleId, talent, "SUBMITTED");

      const res = await post(`/v1/applications/${appId}/unshortlist`, producer);
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("APPLICATION_INVALID_TRANSITION");
    });

    it("shortlist on a CLOSED project is refused with 409", async () => {
      const producer = await makeProducer();
      const talent = await makeTalent();
      const { roleId } = await makeRole(producer, { projectStatus: "CLOSED" });
      const appId = await makeApplication(roleId, talent, "SUBMITTED");

      const res = await post(`/v1/applications/${appId}/shortlist`, producer);
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("ROLE_NOT_OPEN");
    });

    it("parallel apply creates one application", async () => {
      const producer = await makeProducer();
      const talent = await makeTalent();
      const { roleId } = await makeRole(producer);

      const responses = await Promise.all(
        Array.from({ length: PARALLEL }, () =>
          post(`/v1/roles/${roleId}/applications`, talent, {
            selectedMediaIds: [],
          }),
        ),
      );
      expect(responses.filter((r) => r.status === 201)).toHaveLength(1);
      for (const r of responses.filter((x) => x.status !== 201)) {
        expect(r.status).toBe(409);
        expect(r.body.code).toBe("APPLICATION_EXISTS");
      }
    });

    it("apply after applyDeadline is refused before the sweep closes the role", async () => {
      const producer = await makeProducer();
      const talent = await makeTalent();
      // Round 4 (G): a deadline passes when its Cairo day ends — two days
      // back is past whatever the clock reads.
      const { roleId } = await makeRole(producer, {
        applyDeadline: new Date(Date.now() - 2 * 86_400_000),
      });

      const res = await post(`/v1/roles/${roleId}/applications`, talent, {
        selectedMediaIds: [],
      });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("ROLE_NOT_OPEN");
    });

    it.each(["suspended", "deleted"] as const)(
      "apply to a role whose producer is %s is refused",
      async (state) => {
        const producer = await makeProducer();
        const talent = await makeTalent();
        const { roleId } = await makeRole(producer);
        await prisma.user.update({
          where: { id: producer.userId },
          data:
            state === "suspended"
              ? { suspendedAt: new Date() }
              : { deletedAt: new Date() },
        });

        const res = await post(`/v1/roles/${roleId}/applications`, talent, {
          selectedMediaIds: [],
        });
        expect(res.status).toBe(409);
        expect(res.body.code).toBe("ROLE_NOT_OPEN");
      },
    );

    it("fair order: verified ties are broken by tape, not by when they verified", async () => {
      const producer = await makeProducer();
      const { projectId, roleId } = await makeRole(producer, { headcount: 5 });
      // Verified early, WITH a tape. Sorting on the verification timestamp
      // put the more recently verified talent above them regardless.
      const early = await makeTalent({ idVerifiedAt: new Date("2026-01-01") });
      // Verified later, no tape, applied first.
      const late = await makeTalent({ idVerifiedAt: new Date("2026-10-01") });
      const unverified = await makeTalent();
      const earlyApp = await makeApplication(roleId, early, "SUBMITTED", {
        hasTape: true,
        createdAt: new Date("2026-10-11"),
      });
      const lateApp = await makeApplication(roleId, late, "SUBMITTED", {
        createdAt: new Date("2026-10-10"),
      });
      const unverifiedApp = await makeApplication(
        roleId,
        unverified,
        "SUBMITTED",
        { hasTape: true, createdAt: new Date("2026-10-09") },
      );

      const all = await request(server)
        .get(`/v1/projects/${projectId}/applications`)
        .set("Authorization", `Bearer ${producer.token}`)
        .expect(200);
      expect(all.body.items.map((i: { id: string }) => i.id)).toEqual([
        earlyApp,
        lateApp,
        unverifiedApp,
      ]);

      // Same order when walked one page at a time across the
      // verified/unverified boundary.
      const walked: string[] = [];
      let cursor: string | null = null;
      do {
        const page: request.Response = await request(server)
          .get(`/v1/projects/${projectId}/applications`)
          .query({ limit: 1, ...(cursor ? { cursor } : {}) })
          .set("Authorization", `Bearer ${producer.token}`)
          .expect(200);
        walked.push(...page.body.items.map((i: { id: string }) => i.id));
        cursor = page.body.nextCursor as string | null;
      } while (cursor);
      expect(walked).toEqual([earlyApp, lateApp, unverifiedApp]);
    });

    it("producer detail carries the media the talent attached", async () => {
      const producer = await makeProducer();
      const talent = await makeTalent();
      const { roleId } = await makeRole(producer);
      const photo = await prisma.mediaAsset.create({
        data: {
          talentId: talent.talentId,
          kind: "IMAGE",
          url: "https://example.test/media/a.jpg",
          thumbUrl: "https://example.test/media/a-thumb.jpg",
          mimeType: "image/jpeg",
        },
      });
      const deleted = await prisma.mediaAsset.create({
        data: {
          talentId: talent.talentId,
          kind: "VIDEO",
          url: "https://example.test/media/b.mp4",
          deletedAt: new Date(),
        },
      });
      const app = await prisma.application.create({
        data: {
          roleId,
          talentId: talent.talentId,
          status: "SUBMITTED",
          selectedMediaIds: [photo.id, deleted.id],
        },
      });

      const res = await request(server)
        .get(`/v1/applications/${app.id}`)
        .set("Authorization", `Bearer ${producer.token}`)
        .expect(200);
      expect(res.body.selectedMedia).toEqual([
        expect.objectContaining({
          id: photo.id,
          kind: "IMAGE",
          url: "https://example.test/media/a.jpg",
          thumbUrl: "https://example.test/media/a-thumb.jpg",
        }),
      ]);
    });
  });

  // ===========================================================================
  // Tape requests
  // ===========================================================================

  describe("tape requests", () => {
    it("parallel tape requests open exactly one", async () => {
      const producer = await makeProducer();
      const talent = await makeTalent();
      const { roleId } = await makeRole(producer);
      const appId = await makeApplication(roleId, talent);

      const responses = await Promise.all(
        Array.from({ length: PARALLEL }, () =>
          post(`/v1/applications/${appId}/tape-requests`, producer, {
            instructions: "Read the attached scene",
          }),
        ),
      );
      expect(responses.filter((r) => r.status === 201)).toHaveLength(1);
      for (const r of responses.filter((x) => x.status !== 201)) {
        expect(r.status).toBe(409);
        expect(r.body.code).toBe("TAPE_REQUEST_EXISTS");
      }
    });

    it("decline and cancel sent together: one wins", async () => {
      const producer = await makeProducer();
      const talent = await makeTalent();
      const { roleId } = await makeRole(producer);
      const appId = await makeApplication(roleId, talent);
      const created = await post(
        `/v1/applications/${appId}/tape-requests`,
        producer,
        { instructions: "Read the attached scene" },
      ).expect(201);
      const id = created.body.id as string;

      const responses = await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          i % 2 === 0
            ? post(`/v1/tape-requests/${id}/decline`, talent, {})
            : post(`/v1/tape-requests/${id}/cancel`, producer, {}),
        ),
      );
      // These two POSTs answer 201 (no @HttpCode on the controller).
      expect(responses.filter((r) => r.status === 201)).toHaveLength(1);
      for (const r of responses.filter((x) => x.status !== 201)) {
        expect(r.status).toBe(409);
        expect(r.body.code).toBe("TAPE_REQUEST_INVALID_TRANSITION");
      }
    });

    it("a tape request on a CLOSED project is refused with 409", async () => {
      const producer = await makeProducer();
      const talent = await makeTalent();
      const { roleId } = await makeRole(producer, { projectStatus: "CLOSED" });
      const appId = await makeApplication(roleId, talent);

      const res = await post(
        `/v1/applications/${appId}/tape-requests`,
        producer,
        { instructions: "Read the attached scene" },
      );
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("ROLE_NOT_OPEN");
    });
  });

  // ===========================================================================
  // Verification + reports
  // ===========================================================================

  it("parallel verification submits file one PENDING request", async () => {
    const producer = await makeProducer();

    const responses = await Promise.all(
      Array.from({ length: PARALLEL }, () =>
        post("/v1/verifications", producer, {
          kind: "PORTFOLIO_URL",
          documentUrl: "https://example.test/portfolio",
        }),
      ),
    );
    expect(responses.filter((r) => r.status === 201)).toHaveLength(1);
    for (const r of responses.filter((x) => x.status !== 201)) {
      expect(r.status).toBe(409);
      expect(r.body.code).toBe("VERIFICATION_PENDING_EXISTS");
    }
    expect(
      await prisma.verification.count({ where: { userId: producer.userId } }),
    ).toBe(1);
  });

  it("parallel reports of one subject by one reporter store one open report", async () => {
    const producer = await makeProducer();
    const talent = await makeTalent();
    const { projectId } = await makeRole(producer);

    const responses = await Promise.all(
      Array.from({ length: PARALLEL }, () =>
        post("/v1/reports", talent, {
          subjectType: "PROJECT",
          subjectId: projectId,
          reason: "SPAM",
        }),
      ),
    );
    expect(responses.every((r) => r.status === 201)).toBe(true);
    const ids = new Set(responses.map((r) => r.body.id as string));
    expect(ids.size).toBe(1);
    expect(
      await prisma.report.count({ where: { reporterId: talent.userId } }),
    ).toBe(1);
  });
});
