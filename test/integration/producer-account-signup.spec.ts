// =============================================================================
// Round 4 set 3 (W5) — the producer sign-up extras over HTTP: account group
// and type, contact person, about, social links; the set-2 build path that
// only sends companyType; who sees which field (owner, public, admin user
// detail with entityType and the verification summary).
// =============================================================================
import request from "supertest";

import { AdminUserDetail, ProducerOwnView, ProducerPublicView } from "@shared";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { resetProducerAccountTypes } from "../helpers/producer-account-types";
import { clearPeople } from "../helpers/skill-taxonomy";
import { createTestApp, type TestApp } from "../helpers/test-app";

const PHONE_PREFIX = "+2010944";

const AGENCY_BODY = {
  companyName: "Nile Ads",
  accountGroup: "AGENCY",
  city: "Cairo",
  governorate: "Cairo",
  contactName: "  Mona Adel ",
  jobTitle: "Managing director",
  about: "  Ads for TV and the web. ",
  socialLinks: [
    { platform: "LINKEDIN", url: "https://www.linkedin.com/company/nile-ads" },
    { platform: "INSTAGRAM", url: "https://instagram.com/nileads" },
  ],
};

describe("integration — producer sign-up extras (round 4 set 3)", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let tokens: TokenService;
  let seq = 0;

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
    tokens = ctx.app.get(TokenService);
  });

  afterAll(async () => {
    await clearPeople(prisma);
    await resetProducerAccountTypes(prisma);
    await ctx.close();
  });

  beforeEach(async () => {
    await ctx.app.get(RedisService).getClient().flushdb();
    await clearPeople(prisma);
    await resetProducerAccountTypes(prisma);
  });

  const http = () => request(ctx.app.getHttpServer());

  async function signIn(role: "PRODUCER" | "ADMIN") {
    seq += 1;
    const user = await prisma.user.create({
      data: {
        phone: `${PHONE_PREFIX}${String(seq).padStart(5, "0")}`,
        role,
        roleConfirmedAt: new Date(),
        locale: "ar",
      },
    });
    const pair = await tokens.issuePair({ userId: user.id, role });
    return { userId: user.id, auth: `Bearer ${pair.accessToken}` };
  }

  async function createProducer(body: Record<string, unknown>) {
    const producer = await signIn("PRODUCER");
    const res = await http()
      .post("/v1/producers/me")
      .set("Authorization", producer.auth)
      .send(body);
    return { ...producer, res };
  }

  const patchMe = (auth: string, body: Record<string, unknown>) =>
    http().patch("/v1/producers/me").set("Authorization", auth).send(body);

  describe("create", () => {
    it("signs an agency up from the group alone: default type, contact, about, links", async () => {
      const { res } = await createProducer(AGENCY_BODY);

      expect(res.status).toBe(201);
      const own = ProducerOwnView.parse(res.body);
      expect(own).toMatchObject({
        companyType: "agency",
        entityType: "COMPANY",
        accountGroup: "AGENCY",
        accountTypeKey: "ADVERTISING_AGENCY",
        contactName: "Mona Adel",
        jobTitle: "Managing director",
        about: "Ads for TV and the web.",
        socialLinks: AGENCY_BODY.socialLinks,
      });
    });

    it("signs a set-2 build up from companyType alone", async () => {
      const { res } = await createProducer({
        companyName: "Mona Adel",
        companyType: "freelance",
        city: "Cairo",
        governorate: "Cairo",
      });

      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        companyType: "freelance",
        entityType: "INDIVIDUAL",
        accountGroup: "INDEPENDENT",
        accountTypeKey: "PRODUCER",
        contactName: null,
        jobTitle: null,
        about: null,
        socialLinks: [],
      });
    });

    it("needs a group, and companyType, entityType and group must agree", async () => {
      const { companyName, city, governorate } = AGENCY_BODY;
      const none = await createProducer({ companyName, city, governorate });
      expect(none.res.status).toBe(400);
      expect(none.res.body.code).toBe("VALIDATION_FAILED");
      expect(none.res.body.params.issues[0].path).toEqual(["accountGroup"]);

      const disagree = await createProducer({
        ...AGENCY_BODY,
        companyType: "studio",
      });
      expect(disagree.res.status).toBe(400);
      expect(disagree.res.body.code).toBe("VALIDATION_FAILED");

      const entity = await createProducer({
        ...AGENCY_BODY,
        entityType: "INDIVIDUAL",
      });
      expect(entity.res.status).toBe(400);
      expect(entity.res.body.code).toBe("VALIDATION_FAILED");

      const agrees = await createProducer({
        ...AGENCY_BODY,
        companyType: "agency",
        entityType: "COMPANY",
      });
      expect(agrees.res.status).toBe(201);
    });

    it("refuses a type that is unknown, archived or from another group", async () => {
      const otherGroup = await createProducer({
        ...AGENCY_BODY,
        accountTypeKey: "BRAND",
      });
      expect(otherGroup.res.status).toBe(400);
      expect(otherGroup.res.body).toMatchObject({
        code: "PRODUCER_ACCOUNT_TYPE_INVALID",
        params: { accountTypeKey: "BRAND", accountGroup: "AGENCY" },
      });

      const unknown = await createProducer({
        ...AGENCY_BODY,
        accountTypeKey: "NOPE",
      });
      expect(unknown.res.body.code).toBe("PRODUCER_ACCOUNT_TYPE_INVALID");

      await prisma.producerAccountType.create({
        data: {
          key: "PR_AGENCY",
          group: "AGENCY",
          labelAr: "وكالة علاقات عامة",
          labelEn: "PR Agency",
          position: 1,
          archivedAt: new Date(),
        },
      });
      await bumpRevision();
      const archived = await createProducer({
        ...AGENCY_BODY,
        accountTypeKey: "PR_AGENCY",
      });
      expect(archived.res.status).toBe(400);
      expect(archived.res.body.code).toBe("PRODUCER_ACCOUNT_TYPE_INVALID");
    });

    it("keeps contact fields to organisations and refuses WEBSITE links", async () => {
      const person = await createProducer({
        ...AGENCY_BODY,
        accountGroup: "INDEPENDENT",
      });
      expect(person.res.status).toBe(400);
      expect(person.res.body.code).toBe("VALIDATION_FAILED");
      expect(person.res.body.params.issues[0].path).toEqual(["contactName"]);

      const website = await createProducer({
        ...AGENCY_BODY,
        socialLinks: [{ platform: "WEBSITE", url: "https://nileads.test" }],
      });
      expect(website.res.status).toBe(400);
      expect(website.res.body.code).toBe("VALIDATION_FAILED");
    });
  });

  describe("update", () => {
    it("moves a set-2 build's account with companyType: new group, its default type, contact cleared", async () => {
      const { auth, res } = await createProducer(AGENCY_BODY);
      expect(res.status).toBe(201);

      const moved = await patchMe(auth, { companyType: "freelance" }).expect(
        200,
      );

      expect(moved.body).toMatchObject({
        companyType: "freelance",
        entityType: "INDIVIDUAL",
        accountGroup: "INDEPENDENT",
        accountTypeKey: "PRODUCER",
        contactName: null,
        jobTitle: null,
        // Not contact details: they stay.
        about: "Ads for TV and the web.",
      });
    });

    it("keeps a stored type after an admin archives it, but will not pick it again", async () => {
      await prisma.producerAccountType.create({
        data: {
          key: "PR_AGENCY",
          group: "AGENCY",
          labelAr: "وكالة علاقات عامة",
          labelEn: "PR Agency",
          position: 1,
        },
      });
      await bumpRevision();
      const { auth, res } = await createProducer({
        ...AGENCY_BODY,
        accountTypeKey: "PR_AGENCY",
      });
      expect(res.body.accountTypeKey).toBe("PR_AGENCY");

      await prisma.producerAccountType.update({
        where: { key: "PR_AGENCY" },
        data: { archivedAt: new Date() },
      });
      await bumpRevision();

      const kept = await patchMe(auth, {
        accountTypeKey: "PR_AGENCY",
        about: null,
      }).expect(200);
      expect(kept.body).toMatchObject({
        accountTypeKey: "PR_AGENCY",
        about: null,
      });

      await patchMe(auth, { accountTypeKey: "ADVERTISING_AGENCY" }).expect(200);
      const back = await patchMe(auth, { accountTypeKey: "PR_AGENCY" });
      expect(back.status).toBe(400);
      expect(back.body.code).toBe("PRODUCER_ACCOUNT_TYPE_INVALID");
    });

    it("refuses contact fields for an individual on update", async () => {
      const { auth } = await createProducer({
        ...AGENCY_BODY,
        accountGroup: "INDEPENDENT",
        contactName: undefined,
        jobTitle: undefined,
      });

      const res = await patchMe(auth, { jobTitle: "Producer" });
      expect(res.status).toBe(400);
      expect(res.body.params.issues[0].path).toEqual(["jobTitle"]);
    });

    it("saves a contact person on a verified studio set 2 left as INDIVIDUAL", async () => {
      // normaliseEntityTypes skips verified rows, so a studio can still be
      // verified as a person. Its group decides the contact fields.
      const producer = await signIn("PRODUCER");
      await prisma.producerProfile.create({
        data: {
          userId: producer.userId,
          companyName: "Nile Films",
          companyType: "studio",
          entityType: "INDIVIDUAL",
          verified: true,
          verifiedAt: new Date(),
          verifiedEntityType: "INDIVIDUAL",
          city: "Cairo",
          governorate: "Cairo",
          accountGroup: "PRODUCTION_COMPANY",
          accountTypeKey: "MEDIA_PRODUCTION_HOUSE",
        },
      });

      const res = await patchMe(producer.auth, {
        contactName: "Mona Adel",
        jobTitle: "Producer",
      }).expect(200);

      expect(res.body).toMatchObject({
        entityType: "INDIVIDUAL",
        contactName: "Mona Adel",
        jobTitle: "Producer",
      });
    });
  });

  describe("who sees what", () => {
    it("shows the account facts publicly, never the contact person", async () => {
      const { userId, res } = await createProducer(AGENCY_BODY);
      expect(res.status).toBe(201);
      const profile = await prisma.producerProfile.findUniqueOrThrow({
        where: { userId },
      });

      const pub = await http().get(`/v1/producers/${profile.id}`).expect(200);

      const view = ProducerPublicView.parse(pub.body);
      expect(view).toMatchObject({
        accountGroup: "AGENCY",
        accountTypeKey: "ADVERTISING_AGENCY",
        about: "Ads for TV and the web.",
        socialLinks: AGENCY_BODY.socialLinks,
      });
      expect(pub.body).not.toHaveProperty("contactName");
      expect(pub.body).not.toHaveProperty("jobTitle");
    });

    it("gives the admin user detail the entity type, verification summary and account facts", async () => {
      const { userId, res } = await createProducer(AGENCY_BODY);
      expect(res.status).toBe(201);
      const admin = await signIn("ADMIN");

      const detail = await http()
        .get(`/v1/admin/users/${userId}`)
        .set("Authorization", admin.auth)
        .expect(200);

      const parsed = AdminUserDetail.parse(detail.body);
      expect(parsed.producerProfile).toMatchObject({
        entityType: "COMPANY",
        accountGroup: "AGENCY",
        accountTypeKey: "ADVERTISING_AGENCY",
        contactName: "Mona Adel",
        jobTitle: "Managing director",
        about: "Ads for TV and the web.",
        socialLinks: AGENCY_BODY.socialLinks,
      });
      // A new company has filed nothing yet.
      expect(parsed.producerProfile?.verificationSummary).toMatchObject({
        state: "NOT_SUBMITTED",
        approvedAt: null,
        expiresAt: null,
      });
      expect(
        parsed.producerProfile?.verificationSummary.missingKinds.length,
      ).toBeGreaterThan(0);
    });
  });

  async function bumpRevision(): Promise<void> {
    await prisma.producerAccountTypeMeta.update({
      where: { id: 1 },
      data: { revision: { increment: 1 } },
    });
  }
});
