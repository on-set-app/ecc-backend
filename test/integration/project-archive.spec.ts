// =============================================================================
// UX phase B3b — archive a project and finish (close) it, end to end:
//   - POST /v1/projects/:id/archive: PUBLISHED → DRAFT with archivedAt and
//     roles unfrozen; a repeat answers 200 unchanged; refused (409
//     PROJECT_HAS_LIVE_BOOKINGS) while a booking is ISSUED or ACCEPTED, and
//     (409 PROJECT_INVALID_TRANSITION) from any other state;
//   - effects: off discovery, apply and invite refused; roles stay open,
//     editable again but not deletable; applications, invitations and
//     threads keep their state; submit and approval bring it back live;
//   - an archived draft's applicants hear about a moved shoot, and the
//     producer's project counts do not drop;
//   - POST /v1/projects/:id/close (Finish): a project that was live once
//     closes from DRAFT (archived, or a rejected live edit edited back) or
//     REJECTED too (archivedAt cleared, open roles closed), and a repeat
//     answers 200;
//   - races: archive vs a live edit, archive vs close, archive vs archive,
//     close vs close, submit vs close, archive vs apply: never a 500, never
//     a project brought back from CLOSED;
//   - auth: no token 401, a talent or an admin 403, another producer 404.
// =============================================================================
import request from "supertest";
import type { Server } from "node:http";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

const PROJECT_BODY = {
  title: "Archive Project",
  type: "FILM",
  description: "A long enough description to satisfy the schema.",
  city: "Cairo",
  governorate: "Cairo",
  shootStart: "2027-04-15T00:00:00.000Z",
  shootEnd: "2027-04-30T00:00:00.000Z",
  applyDeadline: "2027-04-10T00:00:00.000Z",
};

const ROLE_BODY = {
  title: "Lead role",
  headcount: 1,
  gender: "MALE",
  ageMin: 25,
  ageMax: 40,
  category: "ACTOR",
  requiredSkills: [],
  dialects: [],
  payStatus: "PAID",
  payAmountEgp: 50000,
  description: "A meaty lead role with several primary scenes.",
};

interface Actor {
  readonly userId: string;
  readonly token: string;
}

describe("integration — archive and finish a project (UX phase B3b)", () => {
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
    for (let attempt = 1; ; attempt += 1) {
      try {
        await prisma.$executeRawUnsafe('TRUNCATE TABLE "User" CASCADE');
        return;
      } catch (err) {
        const deadlock = String(err).includes("40P01");
        if (!deadlock || attempt >= 5) throw err;
        await new Promise((r) => setTimeout(r, 100 * attempt));
      }
    }
  });

  const http = () => request(server);
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function makeUser(
    role: "PRODUCER" | "ADMIN" | "TALENT",
  ): Promise<Actor> {
    phoneSeq += 1;
    const user = await prisma.user.create({
      data: {
        phone: `+2014${String(phoneSeq).padStart(8, "0")}`,
        role,
        roleConfirmedAt: new Date(),
        locale: "en",
      },
    });
    const token = (await tokens.issuePair({ userId: user.id, role }))
      .accessToken;
    return { userId: user.id, token };
  }

  async function makeProducer(): Promise<Actor & { producerId: string }> {
    const user = await makeUser("PRODUCER");
    const profile = await prisma.producerProfile.create({
      data: {
        userId: user.userId,
        companyName: "Studio",
        companyType: "PRODUCTION_HOUSE",
        city: "Cairo",
        governorate: "Cairo",
        verified: true,
      },
    });
    return { ...user, producerId: profile.id };
  }

  async function makeTalent(): Promise<Actor & { talentId: string }> {
    const user = await makeUser("TALENT");
    const talent = await prisma.talentProfile.create({
      data: {
        userId: user.userId,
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
      },
    });
    return { ...user, talentId: talent.id };
  }

  async function liveProject() {
    const producer = await makeProducer();
    const admin = await makeUser("ADMIN");
    const project = await http()
      .post("/v1/projects")
      .set(auth(producer.token))
      .send(PROJECT_BODY)
      .expect(201);
    const projectId = project.body.id as string;
    const role = await http()
      .post(`/v1/projects/${projectId}/roles`)
      .set(auth(producer.token))
      .send(ROLE_BODY)
      .expect(201);
    await http()
      .post(`/v1/projects/${projectId}/submit`)
      .set(auth(producer.token))
      .expect(201);
    await http()
      .post(`/v1/admin/projects/${projectId}/approve`)
      .set(auth(admin.token))
      .expect(200);
    return { producer, admin, projectId, roleId: role.body.id as string };
  }

  const archive = (token: string, projectId: string) =>
    http().post(`/v1/projects/${projectId}/archive`).set(auth(token));
  const close = (token: string, projectId: string) =>
    http().post(`/v1/projects/${projectId}/close`).set(auth(token));
  const apply = (token: string, roleId: string) =>
    http().post(`/v1/roles/${roleId}/applications`).set(auth(token)).send({});

  async function issueBooking(
    roleId: string,
    producerId: string,
    status: "ISSUED" | "ACCEPTED",
  ) {
    const talent = await makeTalent();
    await apply(talent.token, roleId).expect(201);
    const application = await prisma.application.findFirstOrThrow({
      where: { roleId, talentId: talent.talentId },
    });
    return prisma.booking.create({
      data: {
        applicationId: application.id,
        roleId,
        talentId: talent.talentId,
        producerId,
        status,
        agreedPayStatus: "PAID",
        agreedPayAmountEgp: 1000,
      },
    });
  }

  const projectRow = (id: string) =>
    prisma.project.findUniqueOrThrow({ where: { id } });

  // ===========================================================================
  // Archive
  // ===========================================================================
  describe("archive", () => {
    it("takes a live project back to drafts, and a repeat answers 200 unchanged", async () => {
      const { producer, projectId, roleId } = await liveProject();

      const first = await archive(producer.token, projectId).expect(200);
      expect(first.body).toMatchObject({
        id: projectId,
        status: "DRAFT",
        rolesFrozen: false,
        archivedAt: expect.any(String),
        firstPublishedAt: expect.any(String),
        closedAt: null,
      });
      expect(first.body.roles[0]).toMatchObject({ id: roleId, closedAt: null });

      const second = await archive(producer.token, projectId).expect(200);
      expect(second.body.archivedAt).toBe(first.body.archivedAt);

      const mine = await http()
        .get(`/v1/projects/${projectId}`)
        .set(auth(producer.token))
        .expect(200);
      expect(mine.body.archivedAt).toBe(first.body.archivedAt);
    });

    it("takes it off discovery and refuses apply and invite, keeping what was in flight", async () => {
      const { producer, projectId, roleId } = await liveProject();
      const applicant = await makeTalent();
      const invitee = await makeTalent();
      await apply(applicant.token, roleId).expect(201);
      const application = await prisma.application.findFirstOrThrow({
        where: { roleId, talentId: applicant.talentId },
      });
      await http()
        .post(`/v1/applications/${application.id}/shortlist`)
        .set(auth(producer.token))
        .expect(200);
      await http()
        .post("/v1/invitations")
        .set(auth(producer.token))
        .send({ roleId, talentId: invitee.talentId })
        .expect(201);

      await archive(producer.token, projectId).expect(200);

      // Off every talent-facing surface.
      await http()
        .get(`/v1/discover/roles/${roleId}`)
        .set(auth(invitee.token))
        .expect(404);
      const feed = await http()
        .get(`/v1/discover/roles?projectId=${projectId}&limit=50`)
        .set(auth(invitee.token))
        .expect(200);
      expect(feed.body.items).toEqual([]);
      const late = await makeTalent();
      const refused = await apply(late.token, roleId).expect(409);
      expect(refused.body.code).toBe("ROLE_NOT_OPEN");
      const invite = await http()
        .post("/v1/invitations")
        .set(auth(producer.token))
        .send({ roleId, talentId: late.talentId })
        .expect(403);
      expect(invite.body.code).toBe("INVITATION_NOT_ALLOWED");

      // What was in flight keeps its state.
      const role = await prisma.role.findUniqueOrThrow({
        where: { id: roleId },
      });
      expect(role.closedAt).toBeNull();
      expect(
        (
          await prisma.application.findUniqueOrThrow({
            where: { id: application.id },
          })
        ).status,
      ).toBe("SHORTLISTED");
      expect(
        (
          await prisma.invitation.findFirstOrThrow({
            where: { roleId, talentId: invitee.talentId },
          })
        ).status,
      ).toBe("PENDING");
      const thread = await prisma.thread.findUniqueOrThrow({
        where: { applicationId: application.id },
      });
      expect(thread.closedAt).toBeNull();
    });

    it("leaves an archived draft editable but undeletable, and brings it back through review", async () => {
      const { producer, admin, projectId, roleId } = await liveProject();
      await archive(producer.token, projectId).expect(200);

      const edited = await http()
        .patch(`/v1/projects/${projectId}`)
        .set(auth(producer.token))
        .send({ title: "Archive Project, second cut" })
        .expect(200);
      expect(edited.body).toMatchObject({
        status: "DRAFT",
        archivedAt: expect.any(String),
      });
      await http()
        .patch(`/v1/roles/${roleId}`)
        .set(auth(producer.token))
        .send({ headcount: 2 })
        .expect(200);
      const extra = await http()
        .post(`/v1/projects/${projectId}/roles`)
        .set(auth(producer.token))
        .send({ ...ROLE_BODY, title: "Second role" })
        .expect(201);

      const delRole = await http()
        .delete(`/v1/roles/${roleId}`)
        .set(auth(producer.token))
        .expect(409);
      expect(delRole.body.code).toBe("ROLE_NOT_DELETABLE");
      const delProject = await http()
        .delete(`/v1/projects/${projectId}`)
        .set(auth(producer.token))
        .expect(409);
      expect(delProject.body.code).toBe("PROJECT_NOT_DELETABLE");

      const submitted = await http()
        .post(`/v1/projects/${projectId}/submit`)
        .set(auth(producer.token))
        .expect(201);
      expect(submitted.body).toMatchObject({
        status: "PENDING_REVIEW",
        archivedAt: null,
      });
      await http()
        .post(`/v1/admin/projects/${projectId}/approve`)
        .set(auth(admin.token))
        .expect(200);

      const talent = await makeTalent();
      await apply(talent.token, roleId).expect(201);
      await apply(talent.token, extra.body.id as string).expect(201);
      expect((await projectRow(projectId)).status).toBe("PUBLISHED");
    });

    it("tells applicants when an archived draft's shoot moves", async () => {
      const { producer, projectId, roleId } = await liveProject();
      const talent = await makeTalent();
      await apply(talent.token, roleId).expect(201);
      await archive(producer.token, projectId).expect(200);

      await http()
        .patch(`/v1/projects/${projectId}`)
        .set(auth(producer.token))
        .send({
          shootStart: "2027-05-15T00:00:00.000Z",
          shootEnd: "2027-05-30T00:00:00.000Z",
        })
        .expect(200);
      const rows = await prisma.notification.findMany({
        where: { userId: talent.userId, type: "PROJECT_DATES_CHANGED" },
      });
      expect(rows).toHaveLength(1);
      expect((await projectRow(projectId)).status).toBe("DRAFT");
    });

    it("keeps the producer's project counts", async () => {
      const { producer, projectId } = await liveProject();
      const counts = async () => [
        (
          await http()
            .get(`/v1/producers/${producer.producerId}`)
            .set(auth(producer.token))
            .expect(200)
        ).body.projectsCount,
        (
          await http()
            .get("/v1/producers/me/stats")
            .set(auth(producer.token))
            .expect(200)
        ).body.projectsPublished,
      ];
      expect(await counts()).toEqual([1, 1]);
      await archive(producer.token, projectId).expect(200);
      expect(await counts()).toEqual([1, 1]);
    });

    it("takes an older build's whole-project save, still archived, as a DRAFT it knows", async () => {
      const { producer, projectId } = await liveProject();
      const archivedAt = (await archive(producer.token, projectId).expect(200))
        .body.archivedAt as string;

      // The edit screen's body: the fields it knows, read back as they are.
      const own = (
        await http()
          .get(`/v1/projects/${projectId}`)
          .set(auth(producer.token))
          .expect(200)
      ).body;
      expect(own.status).toBe("DRAFT");
      const saved = await http()
        .patch(`/v1/projects/${projectId}`)
        .set(auth(producer.token))
        .send({
          title: own.title,
          typeKey: own.typeKey,
          description: own.description,
          city: own.city,
          governorate: own.governorate,
          shootStart: own.shootStart,
          shootEnd: own.shootEnd,
          applyDeadline: own.applyDeadline,
        })
        .expect(200);
      expect(saved.body).toMatchObject({ status: "DRAFT", archivedAt });
    });

    it.each(["ISSUED", "ACCEPTED"] as const)(
      "refuses while a booking is %s, naming it, and changes nothing",
      async (status) => {
        const { producer, projectId, roleId } = await liveProject();
        const booking = await issueBooking(roleId, producer.producerId, status);

        const res = await archive(producer.token, projectId).expect(409);
        expect(res.body.code).toBe("PROJECT_HAS_LIVE_BOOKINGS");
        expect(res.body.params).toMatchObject({
          liveBookingCount: 1,
          blockers: [{ bookingId: booking.id, status }],
        });
        expect(await projectRow(projectId)).toMatchObject({
          status: "PUBLISHED",
          archivedAt: null,
        });
      },
    );

    it("refuses a draft that was never published, a project in review, a closed one", async () => {
      const producer = await makeProducer();
      const draft = await http()
        .post("/v1/projects")
        .set(auth(producer.token))
        .send(PROJECT_BODY)
        .expect(201);
      const fromDraft = await archive(producer.token, draft.body.id).expect(
        409,
      );
      expect(fromDraft.body.code).toBe("PROJECT_INVALID_TRANSITION");

      const inReview = await liveProject();
      await http()
        .patch(`/v1/projects/${inReview.projectId}`)
        .set(auth(inReview.producer.token))
        .send({ title: "A new title for review" })
        .expect(200);
      expect((await projectRow(inReview.projectId)).status).toBe(
        "PENDING_REVIEW",
      );
      const fromReview = await archive(
        inReview.producer.token,
        inReview.projectId,
      ).expect(409);
      expect(fromReview.body.code).toBe("PROJECT_INVALID_TRANSITION");

      const closed = await liveProject();
      await close(closed.producer.token, closed.projectId).expect(200);
      const fromClosed = await archive(
        closed.producer.token,
        closed.projectId,
      ).expect(409);
      expect(fromClosed.body.code).toBe("PROJECT_INVALID_TRANSITION");
    });
  });

  // ===========================================================================
  // Finish (close)
  // ===========================================================================
  describe("finish", () => {
    it("closes an archived draft: roles closed, archivedAt cleared", async () => {
      const { producer, projectId, roleId } = await liveProject();
      await archive(producer.token, projectId).expect(200);

      const res = await close(producer.token, projectId).expect(200);
      expect(res.body).toMatchObject({
        status: "CLOSED",
        archivedAt: null,
        closedAt: expect.any(String),
      });
      const role = await prisma.role.findUniqueOrThrow({
        where: { id: roleId },
      });
      expect(role.closedAt).not.toBeNull();
    });

    it("refuses an archived draft with a live booking", async () => {
      const { producer, projectId, roleId } = await liveProject();
      await archive(producer.token, projectId).expect(200);
      // Issued in the window before archive committed (see the races below).
      await issueBookingDirect(roleId, producer.producerId);
      const res = await close(producer.token, projectId).expect(409);
      expect(res.body.code).toBe("PROJECT_HAS_LIVE_BOOKINGS");
      expect((await projectRow(projectId)).status).toBe("DRAFT");
    });

    it("answers a repeat with 200 and the same closedAt", async () => {
      const { producer, projectId } = await liveProject();
      const first = await close(producer.token, projectId).expect(200);
      const second = await close(producer.token, projectId).expect(200);
      expect(second.body.closedAt).toBe(first.body.closedAt);
      expect(second.body.status).toBe("CLOSED");
    });

    it("still refuses a draft that was never published", async () => {
      const producer = await makeProducer();
      const draft = await http()
        .post("/v1/projects")
        .set(auth(producer.token))
        .send(PROJECT_BODY)
        .expect(201);
      const res = await close(producer.token, draft.body.id).expect(409);
      expect(res.body.code).toBe("PROJECT_INVALID_TRANSITION");
    });

    it("closes a live edit that review rejected, and the draft it is edited back to", async () => {
      for (const editBack of [false, true]) {
        const { producer, admin, projectId, roleId } = await liveProject();
        // A text edit sends the live call back to review; review rejects it.
        await http()
          .patch(`/v1/projects/${projectId}`)
          .set(auth(producer.token))
          .send({ title: "Archive Project, recut" })
          .expect(200);
        await http()
          .post(`/v1/admin/projects/${projectId}/reject`)
          .set(auth(admin.token))
          .send({ reason: "The new title breaks the listing rules." })
          .expect(200);
        if (editBack) {
          const edited = await http()
            .patch(`/v1/projects/${projectId}`)
            .set(auth(producer.token))
            .send({ title: "Archive Project, third cut" })
            .expect(200);
          expect(edited.body.status).toBe("DRAFT");
        }
        // Neither archive nor delete takes it; Finish does.
        await archive(producer.token, projectId).expect(409);
        await http()
          .delete(`/v1/projects/${projectId}`)
          .set(auth(producer.token))
          .expect(409);
        const res = await close(producer.token, projectId).expect(200);
        expect(res.body).toMatchObject({ status: "CLOSED", archivedAt: null });
        const role = await prisma.role.findUniqueOrThrow({
          where: { id: roleId },
        });
        expect(role.closedAt).not.toBeNull();
      }
    });
  });

  /** A booking on a role whose application predates the archive. */
  async function issueBookingDirect(roleId: string, producerId: string) {
    const talent = await makeTalent();
    const application = await prisma.application.create({
      data: { roleId, talentId: talent.talentId, selectedMediaIds: [] },
    });
    return prisma.booking.create({
      data: {
        applicationId: application.id,
        roleId,
        talentId: talent.talentId,
        producerId,
        status: "ISSUED",
        agreedPayStatus: "PAID",
      },
    });
  }

  // ===========================================================================
  // Races
  // ===========================================================================
  describe("races", () => {
    it("archive vs a live edit: never both refused, the row is consistent", async () => {
      const { producer, projectId } = await liveProject();
      const [archived, edited] = await Promise.all([
        archive(producer.token, projectId),
        http()
          .patch(`/v1/projects/${projectId}`)
          .set(auth(producer.token))
          .send({ title: "Edited while archiving" }),
      ]);
      const row = await projectRow(projectId);
      if (archived.status === 200) {
        // The edit either lost the race (409) or ran after the archive, on
        // the archived draft (200, still an archived draft).
        expect(row.status).toBe("DRAFT");
        expect(row.archivedAt).not.toBeNull();
        expect([200, 409]).toContain(edited.status);
        if (edited.status === 409) {
          expect(edited.body.code).toBe("PROJECT_NOT_EDITABLE");
          expect(row.title).toBe(PROJECT_BODY.title);
        } else {
          expect(row.title).toBe("Edited while archiving");
        }
      } else {
        // The edit sent it to review first: nothing left to archive.
        expect(archived.status).toBe(409);
        expect(archived.body.code).toBe("PROJECT_INVALID_TRANSITION");
        expect(edited.status).toBe(200);
        expect(row).toMatchObject({
          status: "PENDING_REVIEW",
          archivedAt: null,
        });
      }
    });

    it("archive vs close: the project ends CLOSED, never a 500", async () => {
      const { producer, projectId } = await liveProject();
      const [archived, closed] = await Promise.all([
        archive(producer.token, projectId),
        close(producer.token, projectId),
      ]);
      const row = await projectRow(projectId);
      expect(closed.status).toBe(200);
      // Close also finishes an archived draft, so it always lands; archive
      // lands only when it went first.
      expect(row).toMatchObject({ status: "CLOSED", archivedAt: null });
      expect([200, 409]).toContain(archived.status);
      if (archived.status === 409) {
        expect(archived.body.code).toBe("PROJECT_INVALID_TRANSITION");
      }
    });

    it("archive vs archive and close vs close: both answer 200", async () => {
      const a = await liveProject();
      const archives = await Promise.all([
        archive(a.producer.token, a.projectId),
        archive(a.producer.token, a.projectId),
        archive(a.producer.token, a.projectId),
      ]);
      expect(archives.map((r) => r.status)).toEqual([200, 200, 200]);
      expect(new Set(archives.map((r) => r.body.archivedAt)).size).toBe(1);

      const b = await liveProject();
      const closes = await Promise.all([
        close(b.producer.token, b.projectId),
        close(b.producer.token, b.projectId),
      ]);
      expect(closes.map((r) => r.status)).toEqual([200, 200]);
      expect(new Set(closes.map((r) => r.body.closedAt)).size).toBe(1);
    });

    it("submit vs close on an archived draft: never a 500, never resurrected", async () => {
      const { producer, projectId } = await liveProject();
      await archive(producer.token, projectId).expect(200);
      const [submitted, closed] = await Promise.all([
        http()
          .post(`/v1/projects/${projectId}/submit`)
          .set(auth(producer.token)),
        close(producer.token, projectId),
      ]);
      expect([submitted.status, closed.status]).not.toContain(500);
      const row = await projectRow(projectId);
      if (row.status === "CLOSED") {
        expect(closed.status).toBe(200);
        expect(submitted.status).toBe(409);
      } else {
        expect(row.status).toBe("PENDING_REVIEW");
        expect(submitted.status).toBe(201);
        expect(closed.status).toBe(409);
      }
      expect(row.archivedAt).toBeNull();
    });

    it("archive vs apply: never a 500", async () => {
      const { producer, projectId, roleId } = await liveProject();
      const talents = await Promise.all([makeTalent(), makeTalent()]);
      const results = await Promise.all([
        archive(producer.token, projectId),
        ...talents.map((t) => apply(t.token, roleId)),
      ]);
      expect(results[0].status).toBe(200);
      for (const res of results.slice(1)) {
        expect([201, 409]).toContain(res.status);
      }
      expect((await projectRow(projectId)).status).toBe("DRAFT");
    });
  });

  // ===========================================================================
  // Auth
  // ===========================================================================
  describe("auth", () => {
    it("answers 401, 403 for a talent or an admin, 404 for another producer", async () => {
      const { projectId, admin } = await liveProject();
      await http().post(`/v1/projects/${projectId}/archive`).expect(401);
      const talent = await makeTalent();
      await archive(talent.token, projectId).expect(403);
      await archive(admin.token, projectId).expect(403);
      const stranger = await makeProducer();
      await archive(stranger.token, projectId).expect(404);
      await close(stranger.token, projectId).expect(404);
      await archive(stranger.token, "no-such-project").expect(404);
      expect((await projectRow(projectId)).status).toBe("PUBLISHED");
    });
  });
});
