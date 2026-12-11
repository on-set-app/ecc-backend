// =============================================================================
// ON-SET 2 (R-16) — the producer's private notes on an applicant.
// -----------------------------------------------------------------------------
//   GET    /v1/applications/:applicationId/notes
//   POST   /v1/applications/:applicationId/notes
//   DELETE /v1/applications/:applicationId/notes/:noteId
//
//   1. Add / list (newest first) / delete, and noteCount on the producer's
//      applicant list and detail.
//   2. 404 for another producer, 403 for the talent, body validated, a note
//      on a different application cannot be deleted through this one.
//   3. The per-application cap answers 409 APPLICATION_NOTE_LIMIT.
//   4. LEAK: every talent-facing payload that carries the application is
//      free of the note text and of the `noteCount` key.
// =============================================================================
import request from "supertest";
import {
  APPLICATION_NOTE_MAX_LENGTH,
  APPLICATION_NOTES_MAX_PER_APPLICATION,
  ErrorCodes,
  type ApplicationNoteListResult,
  type ApplicationNoteView,
} from "@shared";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

/** A string no other field of any payload could contain by accident. */
const SECRET = "PRIVATE-NOTE-7f3a: great tape, cast as the brother";

describe("integration — producer private notes (R-16)", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let redis: RedisService;
  let tokens: TokenService;

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
    redis = ctx.app.get(RedisService);
    tokens = ctx.app.get(TokenService);
  });

  afterAll(async () => {
    await ctx.close();
  });

  beforeEach(async () => {
    await redis.getClient().flushdb();
    await prisma.applicationNote.deleteMany();
    await prisma.message.deleteMany();
    await prisma.thread.deleteMany();
    await prisma.tapeRequest.deleteMany();
    await prisma.booking.deleteMany();
    await prisma.notification.deleteMany();
    await prisma.application.deleteMany();
    await prisma.role.deleteMany();
    await prisma.project.deleteMany();
    await prisma.producerProfile.deleteMany();
    await prisma.talentProfile.deleteMany();
    await prisma.refreshToken.deleteMany();
    await prisma.auditLog.deleteMany();
    await prisma.user.deleteMany();
  });

  const http = () => request(ctx.app.getHttpServer());
  const bearer = (token: string) => `Bearer ${token}`;

  async function admin(): Promise<string> {
    const user = await prisma.user.create({
      data: {
        phone: "+201099999999",
        role: "ADMIN",
        roleConfirmedAt: new Date(),
        locale: "en",
      },
    });
    return (await tokens.issuePair({ userId: user.id, role: "ADMIN" }))
      .accessToken;
  }

  async function producerWithRole(
    phone: string,
    adminToken: string,
  ): Promise<{
    token: string;
    userId: string;
    projectId: string;
    roleId: string;
  }> {
    const user = await prisma.user.create({
      data: {
        phone,
        role: "PRODUCER",
        roleConfirmedAt: new Date(),
        locale: "en",
      },
    });
    await prisma.producerProfile.create({
      data: {
        userId: user.id,
        companyName: `Studio ${phone.slice(-4)}`,
        companyType: "PRODUCTION_HOUSE",
        city: "Cairo",
        governorate: "Cairo",
        verified: true,
      },
    });
    const token = (
      await tokens.issuePair({ userId: user.id, role: "PRODUCER" })
    ).accessToken;
    const project = await http()
      .post("/v1/projects")
      .set("Authorization", bearer(token))
      .send({
        title: "Notes Project",
        type: "FILM",
        description: "A long enough description to satisfy the schema.",
        city: "Cairo",
        governorate: "Cairo",
        shootStart: "2027-04-15T00:00:00.000Z",
        shootEnd: "2027-04-30T00:00:00.000Z",
        // Round 4 (G): submit requires an apply deadline.
        applyDeadline: "2027-04-10T00:00:00.000Z",
      })
      .expect(201);
    const role = await http()
      .post(`/v1/projects/${project.body.id}/roles`)
      .set("Authorization", bearer(token))
      .send({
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
      })
      .expect(201);
    await http()
      .post(`/v1/projects/${project.body.id}/submit`)
      .set("Authorization", bearer(token))
      .expect(201);
    await http()
      .post(`/v1/admin/projects/${project.body.id}/approve`)
      .set("Authorization", bearer(adminToken))
      .expect(200);
    return {
      token,
      userId: user.id,
      projectId: project.body.id as string,
      roleId: role.body.id as string,
    };
  }

  async function apply(
    phone: string,
    roleId: string,
  ): Promise<{ token: string; userId: string; applicationId: string }> {
    const user = await prisma.user.create({
      data: {
        phone,
        role: "TALENT",
        roleConfirmedAt: new Date(),
        locale: "en",
      },
    });
    await prisma.talentProfile.create({
      data: {
        userId: user.id,
        displayName: `Talent ${phone.slice(-4)}`,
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
    const token = (await tokens.issuePair({ userId: user.id, role: "TALENT" }))
      .accessToken;
    const res = await http()
      .post(`/v1/roles/${roleId}/applications`)
      .set("Authorization", bearer(token))
      .send({ selectedMediaIds: [], note: "Talent cover note" })
      .expect(201);
    return { token, userId: user.id, applicationId: res.body.id as string };
  }

  async function addNote(
    token: string,
    applicationId: string,
    body: string,
  ): Promise<ApplicationNoteView> {
    const res = await http()
      .post(`/v1/applications/${applicationId}/notes`)
      .set("Authorization", bearer(token))
      .send({ body })
      .expect(201);
    return res.body as ApplicationNoteView;
  }

  async function settle(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 300));
  }

  it("adds, lists newest first, counts and deletes notes", async () => {
    const producer = await producerWithRole("+201011110000", await admin());
    const talent = await apply("+201022220001", producer.roleId);
    const notesUrl = `/v1/applications/${talent.applicationId}/notes`;

    const first = await addNote(
      producer.token,
      talent.applicationId,
      "  First  ",
    );
    expect(first.body).toBe("First");
    expect(first).not.toHaveProperty("authorUserId");
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = await addNote(
      producer.token,
      talent.applicationId,
      "Second",
    );

    const list = await http()
      .get(notesUrl)
      .set("Authorization", bearer(producer.token))
      .expect(200);
    expect(
      (list.body as ApplicationNoteListResult).items.map((n) => n.id),
    ).toEqual([second.id, first.id]);

    const detail = await http()
      .get(`/v1/applications/${talent.applicationId}`)
      .set("Authorization", bearer(producer.token))
      .expect(200);
    expect(detail.body.noteCount).toBe(2);
    // The talent's own cover note is untouched and separate.
    expect(detail.body.note).toBe("Talent cover note");

    const applicants = await http()
      .get(`/v1/projects/${producer.projectId}/applications?sort=TRUST`)
      .set("Authorization", bearer(producer.token))
      .expect(200);
    expect(applicants.body.items[0].noteCount).toBe(2);

    await http()
      .delete(`${notesUrl}/${first.id}`)
      .set("Authorization", bearer(producer.token))
      .expect(204);
    await http()
      .delete(`${notesUrl}/${first.id}`)
      .set("Authorization", bearer(producer.token))
      .expect(404);

    const after = await http()
      .get(`/v1/applications/${talent.applicationId}`)
      .set("Authorization", bearer(producer.token))
      .expect(200);
    expect(after.body.noteCount).toBe(1);
  });

  it("is the owning producer's only: 404 for others, 403 for talent, body validated", async () => {
    const adminToken = await admin();
    const mine = await producerWithRole("+201011110000", adminToken);
    const theirs = await producerWithRole("+201011110001", adminToken);
    const talent = await apply("+201022220001", mine.roleId);
    const other = await apply("+201022220002", theirs.roleId);
    const notesUrl = `/v1/applications/${talent.applicationId}/notes`;
    const note = await addNote(mine.token, talent.applicationId, SECRET);

    // Another producer: 404 on every verb, same as the applicant endpoints.
    await http()
      .get(notesUrl)
      .set("Authorization", bearer(theirs.token))
      .expect(404);
    await http()
      .post(notesUrl)
      .set("Authorization", bearer(theirs.token))
      .send({ body: "mine now" })
      .expect(404);
    await http()
      .delete(`${notesUrl}/${note.id}`)
      .set("Authorization", bearer(theirs.token))
      .expect(404);

    // The talent: refused by role before anything is read.
    await http()
      .get(notesUrl)
      .set("Authorization", bearer(talent.token))
      .expect(403);
    await http()
      .post(notesUrl)
      .set("Authorization", bearer(talent.token))
      .send({ body: "hi" })
      .expect(403);

    // A note id from one application cannot be deleted through another.
    const foreign = await addNote(theirs.token, other.applicationId, "theirs");
    await http()
      .delete(`${notesUrl}/${foreign.id}`)
      .set("Authorization", bearer(mine.token))
      .expect(404);
    expect(
      await prisma.applicationNote.count({ where: { id: foreign.id } }),
    ).toBe(1);

    // Body: blank after trim, and over the limit.
    await http()
      .post(notesUrl)
      .set("Authorization", bearer(mine.token))
      .send({ body: "   " })
      .expect(400);
    await http()
      .post(notesUrl)
      .set("Authorization", bearer(mine.token))
      .send({ body: "x".repeat(APPLICATION_NOTE_MAX_LENGTH + 1) })
      .expect(400);

    expect(
      await prisma.applicationNote.count({
        where: { applicationId: talent.applicationId },
      }),
    ).toBe(1);
  });

  it("refuses a note past the per-application cap with 409", async () => {
    const producer = await producerWithRole("+201011110000", await admin());
    const talent = await apply("+201022220001", producer.roleId);
    await prisma.applicationNote.createMany({
      data: Array.from(
        { length: APPLICATION_NOTES_MAX_PER_APPLICATION },
        (_, i) => ({
          applicationId: talent.applicationId,
          authorUserId: producer.userId,
          body: `note ${i}`,
        }),
      ),
    });

    const res = await http()
      .post(`/v1/applications/${talent.applicationId}/notes`)
      .set("Authorization", bearer(producer.token))
      .send({ body: "one too many" })
      .expect(409);
    expect(res.body.code).toBe(ErrorCodes.APPLICATION_NOTE_LIMIT);
  });

  it("LEAK: no talent-facing payload carries the note or noteCount", async () => {
    const producer = await producerWithRole("+201011110000", await admin());
    const talent = await apply("+201022220001", producer.roleId);
    const appId = talent.applicationId;
    await addNote(producer.token, appId, SECRET);

    // Walk the application through every state that adds a talent-facing
    // surface: shortlist (thread + notification), a self-tape request, an
    // offer (booking). The note must ride along with none of them.
    await http()
      .post(`/v1/applications/${appId}/shortlist`)
      .set("Authorization", bearer(producer.token))
      .expect(200);
    await http()
      .post(`/v1/applications/${appId}/tape-requests`)
      .set("Authorization", bearer(producer.token))
      .send({ instructions: "Read the attached side." })
      .expect(201);
    const offer = await http()
      .post(`/v1/applications/${appId}/book`)
      .set("Authorization", bearer(producer.token))
      .send({});
    expect(offer.status).toBeLessThan(300);
    await addNote(producer.token, appId, `${SECRET} (after the offer)`);
    await settle();

    const threadId = (
      await prisma.thread.findUniqueOrThrow({ where: { applicationId: appId } })
    ).id;
    const bookingId = offer.body.id as string;

    const talentGets = [
      "/v1/applications/me",
      "/v1/threads/me",
      `/v1/threads/${threadId}`,
      `/v1/threads/${threadId}/messages`,
      "/v1/bookings/me",
      `/v1/bookings/me/${bookingId}`,
      `/v1/applications/${appId}/tape-requests`,
      "/v1/tape-requests/me",
      "/v1/talents/me/hub",
      "/v1/notifications/me",
      "/v1/talents/me",
    ];
    const payloads: { path: string; text: string }[] = [];
    for (const path of talentGets) {
      const res = await http()
        .get(path)
        .set("Authorization", bearer(talent.token));
      expect({ path, status: res.status }).toEqual({ path, status: 200 });
      payloads.push({ path, text: JSON.stringify(res.body) });
    }
    // The withdraw response is the application view on a write.
    const withdrawn = await http()
      .post(`/v1/applications/${appId}/withdraw`)
      .set("Authorization", bearer(talent.token))
      .expect(200);
    payloads.push({
      path: "POST withdraw",
      text: JSON.stringify(withdrawn.body),
    });

    // Sanity: the walk really reached the application on the talent side.
    expect(payloads[0].text).toContain(appId);
    for (const { path, text } of payloads) {
      expect({ path, leaksNote: text.includes("PRIVATE-NOTE-7f3a") }).toEqual({
        path,
        leaksNote: false,
      });
      expect({ path, leaksCount: text.includes("noteCount") }).toEqual({
        path,
        leaksCount: false,
      });
    }

    // Nothing else carried it either: notifications and the audit log.
    await settle();
    const stored = JSON.stringify([
      await prisma.notification.findMany(),
      await prisma.auditLog.findMany(),
    ]);
    expect(stored).not.toContain("PRIVATE-NOTE-7f3a");

    // The producer still sees their notes after all of it.
    const mine = await http()
      .get(`/v1/applications/${appId}/notes`)
      .set("Authorization", bearer(producer.token))
      .expect(200);
    expect((mine.body as ApplicationNoteListResult).items).toHaveLength(2);
  });
});
