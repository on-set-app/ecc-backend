// =============================================================================
// Privacy fix (2026-12-21) — the applicant's exact age on the producer's
// applicant list and detail.
// -----------------------------------------------------------------------------
//   GET  /v1/projects/:projectId/applications   (producer, owner)
//   GET  /v1/applications/:id                   (producer, owner)
//   POST /v1/applications/:id/shortlist         (producer, owner)
//
// ApplicationTalentPreview.ageYears showed every applicant's real age. It is
// now null for a talent who turned on "hide my age" and for a minor (the flag,
// or a date of birth under 18), as the talent profile and the client page
// already were. An adult who shows their age keeps the exact number, and the
// key stays on the card either way.
// =============================================================================
import request from "supertest";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

const ADULT_AGE = 30;
const MINOR_AGE = 16;

/** A date of birth that makes the talent exactly `years` old today. */
function dobForAge(years: number): Date {
  const now = new Date();
  // Ten days past the birthday, so the age holds for the whole test run.
  return new Date(
    Date.UTC(
      now.getUTCFullYear() - years,
      now.getUTCMonth(),
      now.getUTCDate() - 10,
    ),
  );
}

describe("integration — applicant age on the producer's applicant views", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let redis: RedisService;
  let tokens: TokenService;
  let phoneSeq = 0;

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
    await prisma.clientLinkPick.deleteMany();
    await prisma.clientLinkSubmission.deleteMany();
    await prisma.clientLinkEntry.deleteMany();
    await prisma.clientLink.deleteMany();
    await prisma.applicationNote.deleteMany();
    await prisma.message.deleteMany();
    await prisma.thread.deleteMany();
    await prisma.booking.deleteMany();
    await prisma.notification.deleteMany();
    await prisma.application.deleteMany();
    await prisma.mediaAsset.deleteMany();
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
  const nextPhone = () => `+2010${String(18_600_000 + ++phoneSeq)}`;

  async function admin(): Promise<string> {
    const user = await prisma.user.create({
      data: {
        phone: nextPhone(),
        role: "ADMIN",
        roleConfirmedAt: new Date(),
        locale: "en",
      },
    });
    return (await tokens.issuePair({ userId: user.id, role: "ADMIN" }))
      .accessToken;
  }

  interface Producer {
    token: string;
    projectId: string;
    roleId: string;
  }

  /** A producer with one published role for adults aged 20 to 40. */
  async function producer(): Promise<Producer> {
    const user = await prisma.user.create({
      data: {
        phone: nextPhone(),
        role: "PRODUCER",
        roleConfirmedAt: new Date(),
        locale: "en",
      },
    });
    await prisma.producerProfile.create({
      data: {
        userId: user.id,
        companyName: "Nile Pictures",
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
        title: "Crossroads",
        type: "FILM",
        description: "A long enough description to satisfy the schema.",
        city: "Cairo",
        governorate: "Cairo",
        shootStart: "2027-04-15T00:00:00.000Z",
        shootEnd: "2027-04-30T00:00:00.000Z",
        applyDeadline: "2027-04-10T00:00:00.000Z",
      })
      .expect(201);
    const role = await http()
      .post(`/v1/projects/${project.body.id}/roles`)
      .set("Authorization", bearer(token))
      .send({
        title: "Lead sister",
        headcount: 1,
        gender: "FEMALE",
        ageMin: 20,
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
      .set("Authorization", bearer(await admin()))
      .expect(200);
    return {
      token,
      projectId: project.body.id as string,
      roleId: role.body.id as string,
    };
  }

  interface Applicant {
    token: string;
    talentId: string;
    applicationId: string;
  }

  /** An adult talent who applies through the real endpoint. */
  async function applicant(name: string, roleId: string): Promise<Applicant> {
    const user = await prisma.user.create({
      data: {
        phone: nextPhone(),
        role: "TALENT",
        roleConfirmedAt: new Date(),
        locale: "en",
      },
    });
    const talent = await prisma.talentProfile.create({
      data: {
        userId: user.id,
        displayName: name,
        dob: dobForAge(ADULT_AGE),
        gender: "FEMALE",
        city: "Zamalek",
        governorate: "Cairo",
        categories: ["ACTOR"],
        languages: ["ARABIC"],
        skills: [],
        dialects: [],
      },
    });
    const token = (await tokens.issuePair({ userId: user.id, role: "TALENT" }))
      .accessToken;
    const res = await http()
      .post(`/v1/roles/${roleId}/applications`)
      .set("Authorization", bearer(token))
      .send({ selectedMediaIds: [] })
      .expect(201);
    return { token, talentId: talent.id, applicationId: res.body.id as string };
  }

  /** The talent's own privacy switch, as the app sets it. */
  async function setHideAge(a: Applicant, hideAge: boolean): Promise<void> {
    const res = await http()
      .patch("/v1/talents/me/privacy")
      .set("Authorization", bearer(a.token))
      .send({ hideAge })
      .expect(200);
    expect(res.body.hideAge).toBe(hideAge);
  }

  /** An adult who applied, then turned on "hide my age". */
  async function hiddenAgeApplicant(roleId: string): Promise<Applicant> {
    const hidden = await applicant("Sara Mansour", roleId);
    await setHideAge(hidden, true);
    return hidden;
  }

  /**
   * A minor with guardian consent who applied before applying was adult-only
   * (decision 2026-11-02). The apply endpoint now refuses minors, so the
   * application goes in as an adult's and the profile is then set to the
   * legacy minor's state, as the client-links suite does.
   */
  async function consentedMinor(roleId: string): Promise<Applicant> {
    const minor = await applicant("Lina Teen", roleId);
    await prisma.talentProfile.update({
      where: { id: minor.talentId },
      data: {
        isMinor: true,
        dob: dobForAge(MINOR_AGE),
        guardianName: "Hoda Teen",
        guardianConsentStatus: "APPROVED",
      },
    });
    return minor;
  }

  /** Flag unset, but the date of birth says 16. */
  async function minorByDob(roleId: string): Promise<Applicant> {
    const teen = await applicant("Rana Young", roleId);
    await prisma.talentProfile.update({
      where: { id: teen.talentId },
      data: { isMinor: false, dob: dobForAge(MINOR_AGE) },
    });
    return teen;
  }

  async function list(
    p: Producer,
    query: Record<string, string> = {},
  ): Promise<Map<string, Record<string, unknown>>> {
    const res = await http()
      .get(`/v1/projects/${p.projectId}/applications`)
      .query(query)
      .set("Authorization", bearer(p.token))
      .expect(200);
    const items = res.body.items as {
      id: string;
      talent: Record<string, unknown>;
    }[];
    return new Map(items.map((item) => [item.id, item.talent]));
  }

  async function detail(
    p: Producer,
    applicationId: string,
  ): Promise<Record<string, unknown>> {
    const res = await http()
      .get(`/v1/applications/${applicationId}`)
      .set("Authorization", bearer(p.token))
      .expect(200);
    return res.body.talent as Record<string, unknown>;
  }

  it("the applicant list nulls the age of a hide-my-age talent and of minors, and keeps an adult's", async () => {
    const p = await producer();
    const adult = await applicant("Mona Adel", p.roleId);
    const hidden = await hiddenAgeApplicant(p.roleId);
    const minor = await consentedMinor(p.roleId);
    const teen = await minorByDob(p.roleId);

    const queries: Record<string, string>[] = [
      {},
      { folder: "to_review" },
      { sort: "NEWEST" },
    ];
    for (const query of queries) {
      const cards = await list(p, query);
      expect(cards.size).toBe(4);
      expect(cards.get(adult.applicationId)).toHaveProperty(
        "ageYears",
        ADULT_AGE,
      );
      expect(cards.get(hidden.applicationId)).toHaveProperty("ageYears", null);
      expect(cards.get(minor.applicationId)).toHaveProperty("ageYears", null);
      expect(cards.get(teen.applicationId)).toHaveProperty("ageYears", null);
      // isMinor is reported as stored.
      expect(cards.get(minor.applicationId)).toHaveProperty("isMinor", true);
      expect(cards.get(teen.applicationId)).toHaveProperty("isMinor", false);
      expect(cards.get(adult.applicationId)).toHaveProperty("isMinor", false);
    }
  });

  it("the applicant detail does the same", async () => {
    const p = await producer();
    const adult = await applicant("Mona Adel", p.roleId);
    const hidden = await hiddenAgeApplicant(p.roleId);
    const minor = await consentedMinor(p.roleId);
    const teen = await minorByDob(p.roleId);

    expect(await detail(p, adult.applicationId)).toHaveProperty(
      "ageYears",
      ADULT_AGE,
    );
    expect(await detail(p, hidden.applicationId)).toHaveProperty(
      "ageYears",
      null,
    );
    const minorCard = await detail(p, minor.applicationId);
    expect(minorCard).toHaveProperty("ageYears", null);
    expect(minorCard).toHaveProperty("isMinor", true);
    expect(await detail(p, teen.applicationId)).toHaveProperty(
      "ageYears",
      null,
    );
  });

  it("the shortlist answer and the Shortlist folder keep the age hidden", async () => {
    const p = await producer();
    const hidden = await hiddenAgeApplicant(p.roleId);
    const adult = await applicant("Mona Adel", p.roleId);

    const shortlist = (a: Applicant) =>
      http()
        .post(`/v1/applications/${a.applicationId}/shortlist`)
        .set("Authorization", bearer(p.token))
        .expect(200);
    expect((await shortlist(hidden)).body.talent).toHaveProperty(
      "ageYears",
      null,
    );
    expect((await shortlist(adult)).body.talent).toHaveProperty(
      "ageYears",
      ADULT_AGE,
    );
    const cards = await list(p, { folder: "shortlist" });
    expect(cards.get(hidden.applicationId)).toHaveProperty("ageYears", null);
    expect(cards.get(adult.applicationId)).toHaveProperty(
      "ageYears",
      ADULT_AGE,
    );
  });

  it("turning hide my age back off shows the age again on the next read", async () => {
    const p = await producer();
    const hidden = await hiddenAgeApplicant(p.roleId);
    expect(await detail(p, hidden.applicationId)).toHaveProperty(
      "ageYears",
      null,
    );
    await setHideAge(hidden, false);
    expect(await detail(p, hidden.applicationId)).toHaveProperty(
      "ageYears",
      ADULT_AGE,
    );
  });

  it("the talent's own application list carries no talent card at all", async () => {
    const p = await producer();
    const hidden = await hiddenAgeApplicant(p.roleId);
    const res = await http()
      .get("/v1/applications/me")
      .set("Authorization", bearer(hidden.token))
      .expect(200);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0].talent).toBeNull();
  });
});
