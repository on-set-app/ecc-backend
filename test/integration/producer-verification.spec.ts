// =============================================================================
// Round 4 set 2 (S2-B) — producer business verification against a real
// Postgres: filing, the case summary, grant and renewal, the publish gate,
// the expiry cron and its notices, and entityType changes. Since the owner's
// decision of 2026-12-17 a producer needs only its national ID: a company
// its REPRESENTATIVE_ID (the registry and tax card are optional), an
// individual its NATIONAL_ID (a passport is optional).
// =============================================================================
import request from "supertest";

import {
  ProducerVerificationSummary,
  type ProducerEntityType,
  type VerificationView,
} from "@shared";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { ProducerVerificationExpiryCron } from "../../src/modules/verification/producer-verification-expiry.cron";
import { ProducerVerificationService } from "../../src/modules/verification/producer-verification.service";
import { addMonthsUtc } from "../../src/modules/verification/producer-verification.policy";
import { createTestApp, type TestApp } from "../helpers/test-app";

const DAY = 86_400_000;
const days = (n: number, from: Date = new Date()): Date =>
  new Date(from.getTime() + n * DAY);

describe("integration — producer business verification (round 4 set 2)", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let tokens: TokenService;
  let cron: ProducerVerificationExpiryCron;
  let adminToken: string;
  const users: string[] = [];
  let seq = 0;

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
    tokens = ctx.app.get(TokenService);
    cron = ctx.app.get(ProducerVerificationExpiryCron);
    const admin = await prisma.user.create({
      data: {
        role: "ADMIN",
        roleConfirmedAt: new Date(),
        locale: "en",
        email: `s2b-admin-${Date.now()}@onset.test`,
      },
    });
    users.push(admin.id);
    adminToken = (await tokens.issuePair({ userId: admin.id, role: "ADMIN" }))
      .accessToken;
  });

  afterAll(async () => {
    // Profiles, verifications, projects, notifications and tokens cascade.
    await prisma.project.deleteMany({
      where: { producer: { userId: { in: users } } },
    });
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await ctx.close();
  });

  const http = () => request(ctx.app.getHttpServer());

  async function makeProducer(
    opts: {
      entityType?: ProducerEntityType;
      companyType?: string;
      verified?: boolean;
      verifiedAt?: Date | null;
      verificationExpiresAt?: Date | null;
      profile?: boolean;
    } = {},
  ) {
    const n = ++seq;
    const user = await prisma.user.create({
      data: {
        role: "PRODUCER",
        roleConfirmedAt: new Date(),
        locale: "en",
        email: `s2b-producer-${n}-${Date.now()}@onset.test`,
      },
    });
    users.push(user.id);
    const profile =
      opts.profile === false
        ? null
        : await prisma.producerProfile.create({
            data: {
              userId: user.id,
              companyName: `S2B Studio ${n}`,
              // The group that verifies as the requested type, so the
              // cron's entityType normalisation leaves the fixture alone.
              companyType:
                opts.companyType ??
                (opts.entityType === "INDIVIDUAL" ? "freelance" : "studio"),
              entityType: opts.entityType ?? "COMPANY",
              city: "Cairo",
              governorate: "Cairo",
              verified: opts.verified ?? false,
              verifiedAt: opts.verifiedAt ?? null,
              verificationExpiresAt: opts.verificationExpiresAt ?? null,
              // Approved (or backfilled) as the type it has now.
              verifiedEntityType: opts.verified
                ? (opts.entityType ?? "COMPANY")
                : null,
            },
          });
    const { accessToken } = await tokens.issuePair({
      userId: user.id,
      role: "PRODUCER",
    });
    return {
      userId: user.id,
      producerId: profile?.id ?? "",
      auth: `Bearer ${accessToken}`,
    };
  }

  const key = (userId: string, name: string) =>
    `private/identity/${userId}/${name}.jpg`;

  function file(
    producer: { userId: string; auth: string },
    kind: string,
    extra: Record<string, unknown> = {},
  ) {
    const twoSided = kind === "REPRESENTATIVE_ID" || kind === "NATIONAL_ID";
    return http()
      .post("/v1/verifications")
      .set("Authorization", producer.auth)
      .send({
        kind,
        documentKey: key(producer.userId, `${kind}-front-${++seq}`),
        ...(twoSided
          ? { backKey: key(producer.userId, `${kind}-back-${seq}`) }
          : {}),
        ...(kind === "TAX_ID" ? { taxIdNumber: "123-456-789" } : {}),
        ...extra,
      });
  }

  async function fileOk(
    producer: { userId: string; auth: string },
    kind: string,
  ): Promise<VerificationView> {
    const res = await file(producer, kind).expect(201);
    return res.body as VerificationView;
  }

  const approve = (id: string) =>
    http()
      .post(`/v1/admin/verifications/${id}/approve`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({});

  const reject = (id: string, reason = "The scan is unreadable.") =>
    http()
      .post(`/v1/admin/verifications/${id}/reject`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason });

  async function summaryOf(producer: {
    auth: string;
  }): Promise<ProducerVerificationSummary> {
    const res = await http()
      .get("/v1/verifications/me/summary")
      .set("Authorization", producer.auth)
      .expect(200);
    return ProducerVerificationSummary.parse(res.body);
  }

  const profileOf = (userId: string) =>
    prisma.producerProfile.findUniqueOrThrow({ where: { userId } });

  const notificationsOf = (userId: string) =>
    prisma.notification.findMany({
      where: { userId },
      orderBy: { createdAt: "asc" },
    });

  /**
   * A company verified through the admin API: the optional registry and tax
   * card approved first, then the representative's ID, which grants.
   */
  async function verifiedCompany() {
    const producer = await makeProducer();
    for (const kind of ["COMMERCIAL_REGISTRY", "TAX_ID", "REPRESENTATIVE_ID"]) {
      const filed = await fileOk(producer, kind);
      await approve(filed.id).expect(200);
    }
    return producer;
  }

  function makeProject(
    producerId: string,
    data: { status?: "PENDING_REVIEW"; firstPublishedAt?: Date | null } = {},
  ) {
    return prisma.project.create({
      data: {
        producerId,
        title: "S2B casting call",
        type: "FILM",
        description: "A long enough description for a casting call.",
        city: "Cairo",
        governorate: "Cairo",
        status: data.status ?? "PENDING_REVIEW",
        submittedAt: new Date(),
        applyDeadline: days(10),
        shootStart: days(20),
        shootEnd: days(22),
        firstPublishedAt: data.firstPublishedAt ?? null,
      },
    });
  }

  const approveProject = (id: string) =>
    http()
      .post(`/v1/admin/projects/${id}/approve`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({});

  // ---------------------------------------------------------------------------
  // GET /v1/verifications/me/summary
  // ---------------------------------------------------------------------------

  describe("GET /v1/verifications/me/summary", () => {
    it("is for authenticated producers with a profile", async () => {
      await http().get("/v1/verifications/me/summary").expect(401);

      const talent = await prisma.user.create({
        data: { role: "TALENT", roleConfirmedAt: new Date(), locale: "en" },
      });
      users.push(talent.id);
      const talentToken = (
        await tokens.issuePair({ userId: talent.id, role: "TALENT" })
      ).accessToken;
      await http()
        .get("/v1/verifications/me/summary")
        .set("Authorization", `Bearer ${talentToken}`)
        .expect(403);

      const noProfile = await makeProducer({ profile: false });
      const res = await http()
        .get("/v1/verifications/me/summary")
        .set("Authorization", noProfile.auth)
        .expect(403);
      expect(res.body.code).toBe("PRODUCER_PROFILE_REQUIRED");
    });

    it("starts NOT_SUBMITTED with the entity type's required ID", async () => {
      expect(await summaryOf(await makeProducer())).toEqual({
        state: "NOT_SUBMITTED",
        approvedAt: null,
        expiresAt: null,
        missingKinds: ["REPRESENTATIVE_ID"],
      });
      expect(
        (await summaryOf(await makeProducer({ entityType: "INDIVIDUAL" })))
          .missingKinds,
      ).toEqual(["NATIONAL_ID"]);
    });
  });

  // ---------------------------------------------------------------------------
  // A company's case, end to end
  // ---------------------------------------------------------------------------

  describe("a company's documents", () => {
    it("files the ID with the optional documents at once; the ID alone grants, the others never do", async () => {
      const producer = await makeProducer();

      // Parallel: one PENDING per kind, so all three land.
      const filed = await Promise.all(
        ["COMMERCIAL_REGISTRY", "TAX_ID", "REPRESENTATIVE_ID"].map((kind) =>
          file(producer, kind),
        ),
      );
      expect(filed.map((r) => r.status)).toEqual([201, 201, 201]);
      const [registry, tax, rep] = filed.map((r) => r.body as VerificationView);
      expect(tax!.taxIdNumber).toBe("123456789");
      expect(registry!.taxIdNumber).toBeNull();
      expect(await summaryOf(producer)).toMatchObject({
        state: "PENDING",
        missingKinds: [],
      });

      // A second TAX_ID while one is in review.
      const dup = await file(producer, "TAX_ID").expect(409);
      expect(dup.body.code).toBe("VERIFICATION_PENDING_EXISTS");

      // An optional document approved while not verified: "partly approved".
      await approve(registry!.id).expect(200);
      expect((await profileOf(producer.userId)).verified).toBe(false);
      const [partly] = await notificationsOf(producer.userId);
      expect(partly).toMatchObject({
        type: "VERIFICATION_APPROVED",
        title: "Verification partly approved",
        actionRoute: "/verify-producer",
      });

      // An approved optional document can be filed again ("already
      // approved" is for the required ID only).
      const registryAgain = await fileOk(producer, "COMMERCIAL_REGISTRY");

      // A rejected optional document does not make the case REJECTED...
      await reject(tax!.id).expect(200);
      expect(await summaryOf(producer)).toMatchObject({
        state: "PENDING",
        missingKinds: [],
      });
      // ... a rejected ID does.
      await reject(rep!.id).expect(200);
      expect(await summaryOf(producer)).toEqual({
        state: "REJECTED",
        approvedAt: null,
        expiresAt: null,
        missingKinds: ["REPRESENTATIVE_ID"],
      });

      const refiled = await fileOk(producer, "REPRESENTATIVE_ID");
      expect((await summaryOf(producer)).state).toBe("PENDING");

      const before = Date.now();
      await approve(refiled.id).expect(200);
      const profile = await profileOf(producer.userId);
      expect(profile.verified).toBe(true);
      expect(profile.verifiedEntityType).toBe("COMPANY");
      expect(profile.verifiedAt!.getTime()).toBeGreaterThanOrEqual(before);
      expect(profile.verificationExpiresAt).toEqual(
        addMonthsUtc(profile.verifiedAt!, 12),
      );
      expect(await summaryOf(producer)).toEqual({
        state: "APPROVED",
        approvedAt: profile.verifiedAt!.toISOString(),
        expiresAt: profile.verificationExpiresAt!.toISOString(),
        missingKinds: [],
      });

      // Only the ID carries the approval's end.
      const rows = await prisma.verification.findMany({
        where: { userId: producer.userId },
      });
      for (const row of rows) {
        expect(row.expiresAt).toEqual(
          row.id === refiled.id ? profile.verificationExpiresAt : null,
        );
      }
      expect(rows.find((r) => r.id === registry!.id)!.status).toBe("APPROVED");
      const notices = await notificationsOf(producer.userId);
      expect(notices.at(-1)).toMatchObject({
        type: "VERIFICATION_APPROVED",
        title: "Verification approved",
        subjectId: refiled.id,
      });

      // The approved ID cannot be re-filed before renewal opens.
      const again = await file(producer, "REPRESENTATIVE_ID").expect(409);
      expect(again.body).toMatchObject({
        code: "VERIFICATION_ALREADY_APPROVED",
        params: {
          kind: "REPRESENTATIVE_ID",
          renewableFrom: new Date(
            profile.verificationExpiresAt!.getTime() - 30 * DAY,
          ).toISOString(),
        },
      });

      // An optional document approved while verified: the plain notice,
      // and the dates stay.
      await approve(registryAgain.id).expect(200);
      expect((await notificationsOf(producer.userId)).at(-1)).toMatchObject({
        title: "Verification approved",
        subjectId: registryAgain.id,
      });
      expect(await profileOf(producer.userId)).toMatchObject({
        verifiedAt: profile.verifiedAt,
        verificationExpiresAt: profile.verificationExpiresAt,
      });

      // The owner list carries the tax number back.
      const mine = await http()
        .get("/v1/verifications/me")
        .set("Authorization", producer.auth)
        .expect(200);
      expect(
        (mine.body as VerificationView[]).find((v) => v.kind === "TAX_ID")
          ?.taxIdNumber,
      ).toBe("123456789");
    });

    it("grants exactly once when the ID is approved twice in parallel", async () => {
      const producer = await makeProducer();
      const rep = await fileOk(producer, "REPRESENTATIVE_ID");

      const results = await Promise.all([approve(rep.id), approve(rep.id)]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expect((await profileOf(producer.userId)).verified).toBe(true);
      const full = (await notificationsOf(producer.userId)).filter(
        (n) => n.title === "Verification approved",
      );
      expect(full).toHaveLength(1);
    });

    it("validates the new kinds", async () => {
      const producer = await makeProducer();
      const noNumber = await file(producer, "TAX_ID", {
        taxIdNumber: undefined,
      }).expect(400);
      expect(noNumber.body.code).toBe("VALIDATION_FAILED");
      await file(producer, "TAX_ID", { taxIdNumber: "12345" }).expect(400);
      await file(producer, "COMMERCIAL_REGISTRY", {
        taxIdNumber: "123456789",
      }).expect(400);
      await file(producer, "REPRESENTATIVE_ID", { backKey: undefined }).expect(
        400,
      );
      const personal = await file(producer, "NATIONAL_ID").expect(403);
      expect(personal.body.code).toBe("VERIFICATION_KIND_NOT_ALLOWED");
    });

    it("takes each upload once", async () => {
      const producer = await makeProducer();
      const tax = key(producer.userId, "tax-card");
      await file(producer, "TAX_ID", { documentKey: tax }).expect(201);

      // The tax card again, as the commercial registry.
      const reused = await file(producer, "COMMERCIAL_REGISTRY", {
        documentKey: tax,
      }).expect(400);
      expect(reused.body.code).toBe("VALIDATION_FAILED");
      // ...or as a side of the representative's ID.
      await file(producer, "REPRESENTATIVE_ID", { backKey: tax }).expect(400);

      const same = key(producer.userId, "rep-front");
      const bothSides = await file(producer, "REPRESENTATIVE_ID", {
        documentKey: same,
        backKey: same,
      }).expect(400);
      expect(bothSides.body.code).toBe("VALIDATION_FAILED");
      expect(
        await prisma.verification.count({ where: { userId: producer.userId } }),
      ).toBe(1);
    });

    it("needs the ID approved within 90 days: an older approval no longer counts and can be filed again", async () => {
      const producer = await makeProducer();
      // Approved 100 days ago, never granted (the old rule waited on more).
      await prisma.verification.create({
        data: {
          userId: producer.userId,
          kind: "REPRESENTATIVE_ID",
          status: "APPROVED",
          createdAt: days(-101),
          reviewedAt: days(-100),
        },
      });
      for (const kind of ["COMMERCIAL_REGISTRY", "TAX_ID"]) {
        const filed = await fileOk(producer, kind);
        await approve(filed.id).expect(200);
      }
      expect((await profileOf(producer.userId)).verified).toBe(false);
      expect(await summaryOf(producer)).toMatchObject({
        state: "NOT_SUBMITTED",
        missingKinds: ["REPRESENTATIVE_ID"],
      });
      expect((await notificationsOf(producer.userId)).at(-1)!.title).toBe(
        "Verification partly approved",
      );

      // No VERIFICATION_ALREADY_APPROVED for the stale one.
      const refiled = await fileOk(producer, "REPRESENTATIVE_ID");
      await approve(refiled.id).expect(200);
      expect((await profileOf(producer.userId)).verified).toBe(true);
      expect((await summaryOf(producer)).state).toBe("APPROVED");
    });

    it("never grants on, or moves the dates on, an optional document", async () => {
      // The registry and tax card alone never verify a company.
      const unverified = await makeProducer();
      for (const kind of [
        "COMMERCIAL_REGISTRY",
        "TAX_ID",
        "BUSINESS_LICENSE",
      ]) {
        const filed = await fileOk(unverified, kind);
        await approve(filed.id).expect(200);
      }
      expect((await profileOf(unverified.userId)).verified).toBe(false);
      expect(await summaryOf(unverified)).toMatchObject({
        state: "NOT_SUBMITTED",
        missingKinds: ["REPRESENTATIVE_ID"],
      });

      const producer = await verifiedCompany();
      const before = await profileOf(producer.userId);
      for (const kind of [
        "BUSINESS_LICENSE",
        "COMMERCIAL_REGISTRY",
        "TAX_ID",
      ]) {
        const filed = await fileOk(producer, kind);
        await approve(filed.id).expect(200);
        const after = await profileOf(producer.userId);
        expect(after.verifiedAt).toEqual(before.verifiedAt);
        expect(after.verificationExpiresAt).toEqual(
          before.verificationExpiresAt,
        );
        expect(
          (
            await prisma.verification.findUniqueOrThrow({
              where: { id: filed.id },
            })
          ).expiresAt,
        ).toBeNull();
        // While verified: the plain notice, not "partly approved".
        expect((await notificationsOf(producer.userId)).at(-1)!.title).toBe(
          "Verification approved",
        );
        // Optional kinds can be filed again whenever nothing is pending.
        const again = await fileOk(producer, kind);
        await reject(again.id).expect(200);
        expect((await summaryOf(producer)).state).toBe("APPROVED");
      }
    });
  });

  // ---------------------------------------------------------------------------
  // The public trust card
  // ---------------------------------------------------------------------------

  describe("trust card", () => {
    const approveWith = (id: string, referenceNumber: string) =>
      http()
        .post(`/v1/admin/verifications/${id}/approve`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ referenceNumber });

    it("publishes a licence number only — never a personal ID's or the tax number", async () => {
      const producer = await makeProducer();
      const registry = await fileOk(producer, "COMMERCIAL_REGISTRY");
      const tax = await fileOk(producer, "TAX_ID");
      const rep = await fileOk(producer, "REPRESENTATIVE_ID");

      const refused = await approveWith(rep.id, "29001011234567").expect(400);
      expect(refused.body.code).toBe("VALIDATION_FAILED");
      expect(
        (await prisma.verification.findUniqueOrThrow({ where: { id: rep.id } }))
          .status,
      ).toBe("PENDING");

      await approveWith(registry.id, "CR-4471").expect(200);
      await approveWith(tax.id, "123456789").expect(200);
      await approve(rep.id).expect(200);
      // A personal-ID row approved later with a number on it (written before
      // this rule existed) must not reach the card either.
      await prisma.verification.create({
        data: {
          userId: producer.userId,
          kind: "NATIONAL_ID",
          status: "APPROVED",
          referenceNumber: "29001011234567",
          reviewedAt: days(1),
        },
      });

      const card = await http()
        .get(`/v1/producers/${producer.producerId}`)
        .set("Authorization", producer.auth)
        .expect(200);
      expect(card.body).toMatchObject({
        verified: true,
        referenceNumber: "CR-4471",
      });
      expect(JSON.stringify(card.body)).not.toContain("123456789");
      expect(JSON.stringify(card.body)).not.toContain("29001011234567");
    });
  });

  // ---------------------------------------------------------------------------
  // Individuals, legacy kinds, grandfathering
  // ---------------------------------------------------------------------------

  describe("other producers", () => {
    it("verifies an individual on an uploaded national ID; a passport is optional (Didit off)", async () => {
      const producer = await makeProducer({
        entityType: "INDIVIDUAL",
        companyType: "freelance",
      });
      const company = await file(producer, "TAX_ID").expect(403);
      expect(company.body).toMatchObject({
        code: "VERIFICATION_KIND_NOT_ALLOWED",
        detail:
          "TAX_ID is for company accounts. An individual producer verifies with NATIONAL_ID.",
      });
      // An individual producer's national ID needs both sides.
      await file(producer, "NATIONAL_ID", { backKey: undefined }).expect(400);

      // A passport is still accepted, as an optional document. It no longer
      // shares the ID's slot: the national ID can be in review beside it.
      const passport = await fileOk(producer, "PASSPORT");
      expect(await summaryOf(producer)).toMatchObject({
        state: "NOT_SUBMITTED",
        missingKinds: ["NATIONAL_ID"],
      });
      const id = await fileOk(producer, "NATIONAL_ID");
      const second = await file(producer, "NATIONAL_ID").expect(409);
      expect(second.body.code).toBe("VERIFICATION_PENDING_EXISTS");

      await approve(passport.id).expect(200);
      expect((await profileOf(producer.userId)).verified).toBe(false);
      expect((await notificationsOf(producer.userId)).at(-1)!.title).toBe(
        "Verification partly approved",
      );
      expect(await summaryOf(producer)).toMatchObject({
        state: "PENDING",
        missingKinds: [],
      });

      await approve(id.id).expect(200);
      expect((await profileOf(producer.userId)).verified).toBe(true);
      expect((await summaryOf(producer)).state).toBe("APPROVED");
      expect((await notificationsOf(producer.userId)).at(-1)!.title).toBe(
        "Verification approved",
      );
    });

    it("never verifies an individual on a passport alone", async () => {
      const producer = await makeProducer({
        entityType: "INDIVIDUAL",
        companyType: "freelance",
      });
      const passport = await fileOk(producer, "PASSPORT");
      await approve(passport.id).expect(200);
      expect((await profileOf(producer.userId)).verified).toBe(false);
      expect(await summaryOf(producer)).toEqual({
        state: "NOT_SUBMITTED",
        approvedAt: null,
        expiresAt: null,
        missingKinds: ["NATIONAL_ID"],
      });
      // ... not by the expiry sweep either.
      await cron.sweep(new Date());
      expect((await profileOf(producer.userId)).verified).toBe(false);
      // An approved passport can be filed again: it is optional.
      await fileOk(producer, "PASSPORT");
    });

    it("supersedes an individual's stale ID approval when the new one grants, and leaves the passport alone", async () => {
      const producer = await makeProducer({
        entityType: "INDIVIDUAL",
        companyType: "freelance",
      });
      const stale = await prisma.verification.create({
        data: {
          userId: producer.userId,
          kind: "NATIONAL_ID",
          status: "APPROVED",
          createdAt: days(-121),
          reviewedAt: days(-120),
        },
      });
      const passport = await prisma.verification.create({
        data: {
          userId: producer.userId,
          kind: "PASSPORT",
          status: "APPROVED",
          createdAt: days(-11),
          reviewedAt: days(-10),
        },
      });
      const id = await fileOk(producer, "NATIONAL_ID");
      await approve(id.id).expect(200);
      expect((await profileOf(producer.userId)).verified).toBe(true);
      const rows = await prisma.verification.findMany({
        where: { userId: producer.userId },
      });
      expect(rows.find((r) => r.id === stale.id)!.status).toBe("EXPIRED");
      expect(rows.find((r) => r.id === id.id)!.status).toBe("APPROVED");
      expect(rows.find((r) => r.id === passport.id)).toMatchObject({
        status: "APPROVED",
        expiresAt: null,
      });
    });

    it("no longer verifies a producer on a legacy kind", async () => {
      const producer = await makeProducer();
      const legacy = await fileOk(producer, "FILM_SYNDICATE");
      await approve(legacy.id).expect(200);
      expect((await profileOf(producer.userId)).verified).toBe(false);
      expect((await summaryOf(producer)).state).toBe("NOT_SUBMITTED");
    });

    it("keeps a grandfathered producer approved until its date, whatever is decided meanwhile (owner Q7)", async () => {
      const verifiedAt = days(-100);
      const producer = await makeProducer({
        verified: true,
        verifiedAt,
        verificationExpiresAt: addMonthsUtc(verifiedAt, 12),
      });
      await prisma.verification.create({
        data: {
          userId: producer.userId,
          kind: "FILM_SYNDICATE",
          status: "APPROVED",
          reviewedAt: verifiedAt,
          createdAt: days(-101),
        },
      });
      expect((await summaryOf(producer)).state).toBe("APPROVED");

      const rep = await fileOk(producer, "REPRESENTATIVE_ID");
      await reject(rep.id).expect(200);
      expect((await profileOf(producer.userId)).verified).toBe(true);
      expect((await summaryOf(producer)).state).toBe("APPROVED");

      // The registry is optional: approving it while approved is the plain
      // notice, and the dates stay.
      const registry = await fileOk(producer, "COMMERCIAL_REGISTRY");
      await approve(registry.id).expect(200);
      expect((await notificationsOf(producer.userId)).at(-1)).toMatchObject({
        type: "VERIFICATION_APPROVED",
        title: "Verification approved",
      });
      expect((await profileOf(producer.userId)).verifiedAt).toEqual(verifiedAt);
    });

    it("keeps an individual approved on a passport under the old rules until the end; renewing needs a national ID", async () => {
      const expiresAt = days(20);
      const verifiedAt = addMonthsUtc(expiresAt, -12);
      const producer = await makeProducer({
        entityType: "INDIVIDUAL",
        companyType: "freelance",
        verified: true,
        verifiedAt,
        verificationExpiresAt: expiresAt,
      });
      const oldPassport = await prisma.verification.create({
        data: {
          userId: producer.userId,
          kind: "PASSPORT",
          status: "APPROVED",
          reviewedAt: verifiedAt,
          expiresAt,
          createdAt: days(-1, verifiedAt),
        },
      });
      // Nothing revokes it: decisions and the sweep leave the badge on.
      const passport = await fileOk(producer, "PASSPORT");
      await approve(passport.id).expect(200);
      await cron.sweep(new Date());
      expect(await profileOf(producer.userId)).toMatchObject({
        verified: true,
        verifiedAt,
        verificationExpiresAt: expiresAt,
      });
      // In the renewal window: the national ID only.
      expect(await summaryOf(producer)).toMatchObject({
        state: "APPROVED",
        missingKinds: ["NATIONAL_ID"],
      });

      const id = await fileOk(producer, "NATIONAL_ID");
      await approve(id.id).expect(200);
      const renewed = await profileOf(producer.userId);
      expect(renewed.verified).toBe(true);
      expect(renewed.verificationExpiresAt).toEqual(
        addMonthsUtc(renewed.verifiedAt!, 12),
      );
      expect(renewed.verifiedAt!.getTime()).toBeGreaterThan(
        verifiedAt.getTime(),
      );
      // The passports are optional: not superseded.
      for (const row of [oldPassport, passport]) {
        expect(
          (
            await prisma.verification.findUniqueOrThrow({
              where: { id: row.id },
            })
          ).status,
        ).toBe("APPROVED");
      }
    });
  });

  // ---------------------------------------------------------------------------
  // Publish gate
  // ---------------------------------------------------------------------------

  describe("publish gate", () => {
    it("holds a first approval until the producer is verified (409 PRODUCER_VERIFICATION_REQUIRED)", async () => {
      const producer = await makeProducer();
      for (const kind of ["COMMERCIAL_REGISTRY", "TAX_ID", "REPRESENTATIVE_ID"])
        await fileOk(producer, kind);
      const project = await makeProject(producer.producerId);

      const refused = await approveProject(project.id).expect(409);
      expect(refused.body).toMatchObject({
        code: "PRODUCER_VERIFICATION_REQUIRED",
        params: { state: "PENDING" },
      });

      const review = await http()
        .get(`/v1/admin/projects/${project.id}`)
        .set("Authorization", `Bearer ${adminToken}`)
        .expect(200);
      expect(review.body.producer).toMatchObject({
        entityType: "COMPANY",
        verified: false,
        verificationSummary: { state: "PENDING", missingKinds: [] },
      });
      expect(review.body.signals.producerUnverified).toBe(true);

      const pending = await prisma.verification.findMany({
        where: { userId: producer.userId },
      });
      for (const row of pending) await approve(row.id).expect(200);
      const published = await approveProject(project.id).expect(200);
      expect(published.body.status).toBe("PUBLISHED");
    });

    it("refuses an expired producer's new project but re-approves a live one", async () => {
      const verifiedAt = days(-400);
      const producer = await makeProducer({
        verified: true,
        verifiedAt,
        verificationExpiresAt: addMonthsUtc(verifiedAt, 12),
      });
      const fresh = await makeProject(producer.producerId);
      const refused = await approveProject(fresh.id).expect(409);
      expect(refused.body.params).toEqual({ state: "EXPIRED" });

      // A live project an edit sent back to review stays re-approvable.
      const live = await makeProject(producer.producerId, {
        firstPublishedAt: days(-30),
      });
      await approveProject(live.id).expect(200);
    });
  });

  // ---------------------------------------------------------------------------
  // Expiry cron, reminders and renewal
  // ---------------------------------------------------------------------------

  describe("expiry cron", () => {
    it("takes the badge off at 12 months, expires the cycle's rows and notifies once", async () => {
      const producer = await verifiedCompany();
      const granted = await profileOf(producer.userId);
      // Twelve months later.
      const now = days(1, granted.verificationExpiresAt!);

      await cron.sweep(now);

      const lapsed = await profileOf(producer.userId);
      expect(lapsed.verified).toBe(false);
      expect(lapsed.verifiedAt).toEqual(granted.verifiedAt);
      expect(lapsed.verificationExpiresAt).toEqual(
        granted.verificationExpiresAt,
      );
      // The cycle's rows, optional ones included, as before 2026-12-17.
      const rows = await prisma.verification.findMany({
        where: { userId: producer.userId },
      });
      expect(rows.map((r) => r.status)).toEqual([
        "EXPIRED",
        "EXPIRED",
        "EXPIRED",
      ]);
      const expired = (await notificationsOf(producer.userId)).filter(
        (n) => n.type === "PRODUCER_VERIFICATION_EXPIRED",
      );
      expect(expired).toHaveLength(1);
      expect(expired[0]).toMatchObject({
        subjectType: "profile",
        subjectId: producer.producerId,
        actionRoute: "/verify-producer",
        title: "Verification expired",
      });

      // The sweep ran a year ahead; ask the summary at the same instant.
      const summary = await ctx.app
        .get(ProducerVerificationService)
        .summaryForUser(producer.userId, now);
      expect(summary).toEqual({
        state: "EXPIRED",
        approvedAt: granted.verifiedAt!.toISOString(),
        expiresAt: granted.verificationExpiresAt!.toISOString(),
        missingKinds: ["REPRESENTATIVE_ID"],
      });

      // A second run finds nothing to do.
      await cron.sweep(now);
      expect(
        (await notificationsOf(producer.userId)).filter(
          (n) => n.type === "PRODUCER_VERIFICATION_EXPIRED",
        ),
      ).toHaveLength(1);

      // Re-verifying after the lapse needs a new representative's ID only.
      const filed = await fileOk(producer, "REPRESENTATIVE_ID");
      await approve(filed.id).expect(200);
      expect((await profileOf(producer.userId)).verified).toBe(true);
    });

    it("lists only the ID to renew once an approval has ended, before and after the sweep", async () => {
      const verifiedAt = addMonthsUtc(days(-1), -12);
      const expiresAt = addMonthsUtc(verifiedAt, 12);
      const cases = [
        // A company approved under the old three-document rule.
        {
          entityType: "COMPANY" as const,
          kinds: ["COMMERCIAL_REGISTRY", "TAX_ID", "REPRESENTATIVE_ID"],
          missing: ["REPRESENTATIVE_ID"],
        },
        { entityType: "INDIVIDUAL" as const, kinds: ["NATIONAL_ID"] },
        // An individual approved on a passport under the old rule.
        { entityType: "INDIVIDUAL" as const, kinds: ["PASSPORT"] },
      ];
      const producers = [];
      for (const c of cases) {
        const producer = await makeProducer({
          entityType: c.entityType,
          verified: true,
          verifiedAt,
          verificationExpiresAt: expiresAt,
        });
        for (const kind of c.kinds)
          await prisma.verification.create({
            data: {
              userId: producer.userId,
              kind,
              status: "APPROVED",
              reviewedAt: verifiedAt,
              expiresAt,
              createdAt: days(-1, verifiedAt),
            },
          });
        producers.push({
          producer,
          missing: c.missing ?? ["NATIONAL_ID"],
        });
      }
      const expected = (missing: string[]) => ({
        state: "EXPIRED",
        approvedAt: verifiedAt.toISOString(),
        expiresAt: expiresAt.toISOString(),
        missingKinds: missing,
      });

      // Before the sweep: ended by the clock, rows still APPROVED.
      for (const { producer, missing } of producers) {
        expect((await profileOf(producer.userId)).verified).toBe(true);
        expect(await summaryOf(producer)).toEqual(expected(missing));
      }

      await cron.sweep(new Date());

      for (const { producer, missing } of producers) {
        expect((await profileOf(producer.userId)).verified).toBe(false);
        const rows = await prisma.verification.findMany({
          where: { userId: producer.userId },
        });
        expect(rows.every((r) => r.status === "EXPIRED")).toBe(true);
        expect(await summaryOf(producer)).toEqual(expected(missing));
      }
    });

    it("dates an approval the previous revision granted during the rollout, once", async () => {
      // The old build approved a legacy licence: verified, no dates.
      const producer = await makeProducer({ verified: true });
      await prisma.producerProfile.update({
        where: { id: producer.producerId },
        data: { verifiedEntityType: null },
      });
      const licence = await prisma.verification.create({
        data: {
          userId: producer.userId,
          kind: "FILM_SYNDICATE",
          status: "APPROVED",
          reviewedAt: days(-2),
          createdAt: days(-3),
        },
      });
      // It approves whatever it is shown, a set-2 kind included: the latest
      // decision on any producer document dates the approval.
      const approvedAt = days(-1);
      const tax = await prisma.verification.create({
        data: {
          userId: producer.userId,
          kind: "TAX_ID",
          taxIdNumber: "123456789",
          status: "APPROVED",
          reviewedAt: approvedAt,
          createdAt: days(-2),
        },
      });
      // A producer verified by hand with nothing on file: dated from updatedAt.
      const manual = await makeProducer({ verified: true });
      const touched = (await profileOf(manual.userId)).updatedAt;

      // Before the cron: APPROVED, never with null dates.
      const before = await summaryOf(producer);
      expect(before.state).toBe("APPROVED");
      expect(before.approvedAt).not.toBeNull();
      expect(before.expiresAt).not.toBeNull();

      await cron.sweep(new Date());

      const dated = await profileOf(producer.userId);
      expect(dated).toMatchObject({
        verified: true,
        verifiedAt: approvedAt,
        verificationExpiresAt: addMonthsUtc(approvedAt, 12),
        verifiedEntityType: "COMPANY",
      });
      for (const row of [licence, tax]) {
        expect(
          (
            await prisma.verification.findUniqueOrThrow({
              where: { id: row.id },
            })
          ).expiresAt,
        ).toEqual(addMonthsUtc(approvedAt, 12));
      }
      expect(await profileOf(manual.userId)).toMatchObject({
        verifiedAt: touched,
        verificationExpiresAt: addMonthsUtc(touched, 12),
      });
      expect(await summaryOf(producer)).toMatchObject({
        state: "APPROVED",
        approvedAt: approvedAt.toISOString(),
        expiresAt: addMonthsUtc(approvedAt, 12).toISOString(),
      });

      // Idempotent: a second pass changes nothing.
      await cron.sweep(new Date());
      expect(await profileOf(producer.userId)).toEqual(dated);
    });

    it("reads EXPIRED from the clock before the cron runs", async () => {
      const verifiedAt = days(-370);
      const producer = await makeProducer({
        verified: true,
        verifiedAt,
        verificationExpiresAt: addMonthsUtc(verifiedAt, 12),
      });
      expect((await summaryOf(producer)).state).toBe("EXPIRED");
    });

    it("sends 'expires soon' 30 and 7 days before, once each", async () => {
      const expiresAt = days(20);
      const producer = await makeProducer({
        verified: true,
        verifiedAt: addMonthsUtc(expiresAt, -12),
        verificationExpiresAt: expiresAt,
      });

      await cron.sweep(new Date());
      await cron.sweep(new Date());
      let expiring = (await notificationsOf(producer.userId)).filter(
        (n) => n.type === "PRODUCER_VERIFICATION_EXPIRING",
      );
      expect(expiring).toHaveLength(1);
      expect(expiring[0]).toMatchObject({
        subjectType: "profile",
        actionRoute: "/verify-producer",
        body: "Your business verification expires in 20 days. Renew it to keep publishing new projects.",
      });

      const weekBefore = days(-6, expiresAt);
      await cron.sweep(weekBefore);
      await cron.sweep(weekBefore);
      expiring = (await notificationsOf(producer.userId)).filter(
        (n) => n.type === "PRODUCER_VERIFICATION_EXPIRING",
      );
      expect(expiring).toHaveLength(2);
      expect(expiring[1]!.body).toContain("in 6 days");
    });

    it("sends only the 7-day reminder to a producer first seen inside it", async () => {
      const expiresAt = days(5);
      const producer = await makeProducer({
        verified: true,
        verifiedAt: addMonthsUtc(expiresAt, -12),
        verificationExpiresAt: expiresAt,
      });
      await cron.sweep(new Date());
      await cron.sweep(new Date());
      expect(
        (await notificationsOf(producer.userId)).filter(
          (n) => n.type === "PRODUCER_VERIFICATION_EXPIRING",
        ),
      ).toHaveLength(1);
      const profile = await profileOf(producer.userId);
      expect(profile.verificationReminder7SentAt).not.toBeNull();
      expect(profile.verificationReminder30SentAt).not.toBeNull();
    });

    it("renews a company approved on the old full set with the representative's ID alone: new dates, reminders reset, badge never off", async () => {
      const expiresAt = days(20);
      const verifiedAt = addMonthsUtc(expiresAt, -12);
      const producer = await makeProducer({
        verified: true,
        verifiedAt,
        verificationExpiresAt: expiresAt,
      });
      // Approved under the old rules: registry, tax card and the ID.
      for (const kind of ["COMMERCIAL_REGISTRY", "TAX_ID", "REPRESENTATIVE_ID"])
        await prisma.verification.create({
          data: {
            userId: producer.userId,
            kind,
            status: "APPROVED",
            reviewedAt: verifiedAt,
            expiresAt,
            createdAt: days(-1, verifiedAt),
          },
        });
      await cron.sweep(new Date());
      expect(
        (await profileOf(producer.userId)).verificationReminder30SentAt,
      ).not.toBeNull();

      // Still approved, and the app is told to file the ID for the next cycle.
      expect(await summaryOf(producer)).toMatchObject({
        state: "APPROVED",
        expiresAt: expiresAt.toISOString(),
        missingKinds: ["REPRESENTATIVE_ID"],
      });
      const registry = await fileOk(producer, "COMMERCIAL_REGISTRY");
      const rep = await fileOk(producer, "REPRESENTATIVE_ID");
      expect(await summaryOf(producer)).toMatchObject({
        state: "APPROVED",
        missingKinds: [],
      });
      // An optional renewal document neither renews nor says "renewal".
      await approve(registry.id).expect(200);
      expect(await profileOf(producer.userId)).toMatchObject({
        verifiedAt,
        verificationExpiresAt: expiresAt,
      });
      const before = Date.now();
      await approve(rep.id).expect(200);
      const approvals = (await notificationsOf(producer.userId)).filter(
        (n) => n.type === "VERIFICATION_APPROVED",
      );
      expect(approvals.map((n) => n.title)).toEqual([
        "Verification approved",
        "Verification approved",
      ]);

      const renewed = await profileOf(producer.userId);
      expect(renewed.verified).toBe(true);
      expect(renewed.verifiedAt!.getTime()).toBeGreaterThanOrEqual(before);
      expect(renewed.verificationExpiresAt).toEqual(
        addMonthsUtc(renewed.verifiedAt!, 12),
      );
      expect(renewed.verificationReminder30SentAt).toBeNull();
      expect(renewed.verificationReminder7SentAt).toBeNull();

      // The previous cycle's ID is superseded: one approved ID. The registry
      // and tax card are optional now, so they are left as they were.
      const mine = (
        await http()
          .get("/v1/verifications/me")
          .set("Authorization", producer.auth)
          .expect(200)
      ).body as VerificationView[];
      expect(mine).toHaveLength(5);
      const ids = mine.filter((v) => v.kind === "REPRESENTATIVE_ID");
      expect(ids.map((v) => v.status).sort()).toEqual(["APPROVED", "EXPIRED"]);
      expect(ids.find((v) => v.status === "APPROVED")!.expiresAt).toBe(
        renewed.verificationExpiresAt!.toISOString(),
      );
      expect(ids.find((v) => v.status === "EXPIRED")!.expiresAt).toBe(
        renewed.verifiedAt!.toISOString(),
      );
      expect(
        mine
          .filter((v) => v.kind !== "REPRESENTATIVE_ID")
          .map((v) => [v.kind, v.status, v.expiresAt])
          .sort(),
      ).toEqual(
        [
          ["COMMERCIAL_REGISTRY", "APPROVED", expiresAt.toISOString()],
          ["COMMERCIAL_REGISTRY", "APPROVED", null],
          ["TAX_ID", "APPROVED", expiresAt.toISOString()],
        ].sort(),
      );

      // Outside the window again: no re-filing the ID until 30 days before
      // the end; an optional document is fine.
      const early = await file(producer, "REPRESENTATIVE_ID").expect(409);
      expect(early.body.code).toBe("VERIFICATION_ALREADY_APPROVED");
      expect(early.body.params.renewableFrom).toBe(
        new Date(
          renewed.verificationExpiresAt!.getTime() - 30 * DAY,
        ).toISOString(),
      );
      await fileOk(producer, "TAX_ID");
    });

    it("keeps renewal documents approved in the window when the old cycle lapses", async () => {
      const expiresAt = days(10);
      const verifiedAt = addMonthsUtc(expiresAt, -12);
      const producer = await makeProducer({
        verified: true,
        verifiedAt,
        verificationExpiresAt: expiresAt,
      });
      const old = await prisma.verification.create({
        data: {
          userId: producer.userId,
          kind: "TAX_ID",
          taxIdNumber: "123456789",
          status: "APPROVED",
          reviewedAt: verifiedAt,
          createdAt: days(-1, verifiedAt),
        },
      });
      const renewal = await fileOk(producer, "TAX_ID");
      await approve(renewal.id).expect(200);

      await cron.sweep(days(1, expiresAt));

      const rows = await prisma.verification.findMany({
        where: { userId: producer.userId },
      });
      expect(rows.find((r) => r.id === old.id)!.status).toBe("EXPIRED");
      expect(rows.find((r) => r.id === renewal.id)!.status).toBe("APPROVED");
    });

    it("closes required approvals that stopped counting, so the producer's list agrees with the summary", async () => {
      const producer = await makeProducer();
      // Approved 100 days ago, never granted (the old rule waited on more).
      const stale = await prisma.verification.create({
        data: {
          userId: producer.userId,
          kind: "REPRESENTATIVE_ID",
          status: "APPROVED",
          createdAt: days(-101),
          reviewedAt: days(-100),
        },
      });
      // Optional kinds never count, so their age does not matter: since
      // 2026-12-17 that includes the registry and the tax card.
      const optional = [];
      for (const kind of ["BUSINESS_LICENSE", "COMMERCIAL_REGISTRY", "TAX_ID"])
        optional.push(
          await prisma.verification.create({
            data: {
              userId: producer.userId,
              kind,
              status: "APPROVED",
              createdAt: days(-101),
              reviewedAt: days(-100),
            },
          }),
        );
      // ... and an individual's passport.
      const individual = await makeProducer({ entityType: "INDIVIDUAL" });
      const passport = await prisma.verification.create({
        data: {
          userId: individual.userId,
          kind: "PASSPORT",
          status: "APPROVED",
          createdAt: days(-101),
          reviewedAt: days(-100),
        },
      });
      const staleId = await prisma.verification.create({
        data: {
          userId: individual.userId,
          kind: "NATIONAL_ID",
          status: "APPROVED",
          createdAt: days(-101),
          reviewedAt: days(-100),
        },
      });

      // A live approval's documents stay approved, however old.
      const verifiedAt = days(-200);
      const live = await makeProducer({
        verified: true,
        verifiedAt,
        verificationExpiresAt: addMonthsUtc(verifiedAt, 12),
      });
      const resting = await prisma.verification.create({
        data: {
          userId: live.userId,
          kind: "REPRESENTATIVE_ID",
          status: "APPROVED",
          createdAt: days(-1, verifiedAt),
          reviewedAt: verifiedAt,
          expiresAt: addMonthsUtc(verifiedAt, 12),
        },
      });

      const listOf = async (p: { auth: string }) =>
        (
          await http()
            .get("/v1/verifications/me")
            .set("Authorization", p.auth)
            .expect(200)
        ).body as VerificationView[];
      const summaryBefore = await summaryOf(producer);
      expect(summaryBefore.missingKinds).toEqual(["REPRESENTATIVE_ID"]);
      expect(
        (await listOf(producer)).find((v) => v.id === stale.id)!.status,
      ).toBe("APPROVED");

      await cron.sweep(new Date());

      const mine = await listOf(producer);
      expect(mine.find((v) => v.id === stale.id)).toMatchObject({
        status: "EXPIRED",
        // When it stopped counting: 90 days after the decision.
        expiresAt: new Date(
          stale.reviewedAt!.getTime() + 90 * DAY,
        ).toISOString(),
      });
      for (const row of optional) {
        expect(mine.find((v) => v.id === row.id)!.status).toBe("APPROVED");
      }
      // The summary reads the same as before.
      expect(await summaryOf(producer)).toEqual(summaryBefore);
      const individualRows = await listOf(individual);
      expect(individualRows.find((v) => v.id === passport.id)!.status).toBe(
        "APPROVED",
      );
      expect(individualRows.find((v) => v.id === staleId.id)!.status).toBe(
        "EXPIRED",
      );
      expect(
        (
          await prisma.verification.findUniqueOrThrow({
            where: { id: resting.id },
          })
        ).status,
      ).toBe("APPROVED");
      expect((await summaryOf(live)).state).toBe("APPROVED");

      // Idempotent, and the closed kind can be filed again.
      const after = await prisma.verification.findMany({
        where: { userId: producer.userId },
        orderBy: { id: "asc" },
      });
      await cron.sweep(new Date());
      expect(
        await prisma.verification.findMany({
          where: { userId: producer.userId },
          orderBy: { id: "asc" },
        }),
      ).toEqual(after);
      await fileOk(producer, "REPRESENTATIVE_ID");
    });
  });

  // ---------------------------------------------------------------------------
  // Transition (owner decision 2026-12-17): approvals that already meet the
  // new rule are granted by the expiry sweep (grantCompletedSets)
  // ---------------------------------------------------------------------------

  describe("transition to the national-ID-only rule", () => {
    it("grants a company whose representative's ID was approved while it waited on the registry and tax card, once, with the 'verified' notice", async () => {
      const producer = await makeProducer();
      const rep = await prisma.verification.create({
        data: {
          userId: producer.userId,
          kind: "REPRESENTATIVE_ID",
          status: "APPROVED",
          createdAt: days(-6),
          reviewedAt: days(-5),
        },
      });
      const registry = await prisma.verification.create({
        data: {
          userId: producer.userId,
          kind: "COMMERCIAL_REGISTRY",
          status: "APPROVED",
          createdAt: days(-6),
          reviewedAt: days(-5),
        },
      });
      const tax = await fileOk(producer, "TAX_ID");
      // Before the sweep: everything required is approved, nothing grants.
      expect(await summaryOf(producer)).toMatchObject({
        state: "PENDING",
        missingKinds: [],
      });

      const before = Date.now();
      await cron.sweep(new Date());

      const granted = await profileOf(producer.userId);
      expect(granted).toMatchObject({
        verified: true,
        verifiedEntityType: "COMPANY",
      });
      expect(granted.verifiedAt!.getTime()).toBeGreaterThanOrEqual(before);
      expect(granted.verificationExpiresAt).toEqual(
        addMonthsUtc(granted.verifiedAt!, 12),
      );
      expect(await summaryOf(producer)).toEqual({
        state: "APPROVED",
        approvedAt: granted.verifiedAt!.toISOString(),
        expiresAt: granted.verificationExpiresAt!.toISOString(),
        missingKinds: [],
      });
      const rows = await prisma.verification.findMany({
        where: { userId: producer.userId },
      });
      expect(rows.find((r) => r.id === rep.id)).toMatchObject({
        status: "APPROVED",
        expiresAt: granted.verificationExpiresAt,
      });
      expect(rows.find((r) => r.id === registry.id)).toMatchObject({
        status: "APPROVED",
        expiresAt: null,
      });
      expect(rows.find((r) => r.id === tax.id)!.status).toBe("PENDING");

      // The notice of an approval that grants, on the ID row.
      const notices = await notificationsOf(producer.userId);
      expect(notices).toHaveLength(1);
      expect(notices[0]).toMatchObject({
        type: "VERIFICATION_APPROVED",
        title: "Verification approved",
        body: "Your verification was approved. Your account now shows as verified.",
        subjectType: "verification",
        subjectId: rep.id,
        actionRoute: "/verify-producer",
      });
      expect(notices[0]!.params).not.toHaveProperty("incomplete");

      // Never twice.
      await cron.sweep(new Date());
      expect(await notificationsOf(producer.userId)).toHaveLength(1);
      expect(await profileOf(producer.userId)).toEqual(granted);

      // The optional tax card is still reviewed, and moves nothing.
      await approve(tax.id).expect(200);
      expect(await profileOf(producer.userId)).toMatchObject({
        verifiedAt: granted.verifiedAt,
        verificationExpiresAt: granted.verificationExpiresAt,
      });
    });

    it("grants nobody the policy would not", async () => {
      // The ID was approved over 90 days ago.
      const stale = await makeProducer();
      await prisma.verification.create({
        data: {
          userId: stale.userId,
          kind: "REPRESENTATIVE_ID",
          status: "APPROVED",
          createdAt: days(-101),
          reviewedAt: days(-100),
        },
      });
      // Optional documents only.
      const optionalOnly = await makeProducer();
      for (const kind of ["COMMERCIAL_REGISTRY", "TAX_ID"])
        await prisma.verification.create({
          data: {
            userId: optionalOnly.userId,
            kind,
            status: "APPROVED",
            createdAt: days(-6),
            reviewedAt: days(-5),
          },
        });
      // An individual with a passport only.
      const passport = await makeProducer({ entityType: "INDIVIDUAL" });
      await prisma.verification.create({
        data: {
          userId: passport.userId,
          kind: "PASSPORT",
          status: "APPROVED",
          createdAt: days(-6),
          reviewedAt: days(-5),
        },
      });
      // Revoked: the badge was taken off while the approval still runs; the
      // ID it rests on was filed before that approval started.
      const verifiedAt = days(-30);
      const revoked = await makeProducer({
        verified: false,
        verifiedAt,
        verificationExpiresAt: addMonthsUtc(verifiedAt, 12),
      });
      await prisma.verification.create({
        data: {
          userId: revoked.userId,
          kind: "REPRESENTATIVE_ID",
          status: "APPROVED",
          createdAt: days(-1, verifiedAt),
          reviewedAt: verifiedAt,
        },
      });
      // A deleted profile.
      const deleted = await makeProducer();
      await prisma.verification.create({
        data: {
          userId: deleted.userId,
          kind: "REPRESENTATIVE_ID",
          status: "APPROVED",
          createdAt: days(-6),
          reviewedAt: days(-5),
        },
      });
      await prisma.producerProfile.update({
        where: { id: deleted.producerId },
        data: { deletedAt: new Date() },
      });
      // A talent who is also an individual producer: the ID was approved as
      // the talent's, so it stays the talent's.
      const both = await makeProducer({ entityType: "INDIVIDUAL" });
      await prisma.talentProfile.create({
        data: {
          userId: both.userId,
          displayName: "Both sides",
          gender: "FEMALE",
          dob: new Date("1995-01-01T00:00:00.000Z"),
          city: "Cairo",
          governorate: "Cairo",
        },
      });
      await prisma.verification.create({
        data: {
          userId: both.userId,
          kind: "NATIONAL_ID",
          status: "APPROVED",
          createdAt: days(-6),
          reviewedAt: days(-5),
        },
      });

      const producers = [stale, optionalOnly, passport, revoked, deleted, both];
      await cron.sweep(new Date());

      for (const producer of producers) {
        expect((await profileOf(producer.userId)).verified).toBe(false);
        expect(
          (await notificationsOf(producer.userId)).filter(
            (n) => n.type === "VERIFICATION_APPROVED",
          ),
        ).toHaveLength(0);
      }
      expect(await summaryOf(passport)).toMatchObject({
        state: "NOT_SUBMITTED",
        missingKinds: ["NATIONAL_ID"],
      });
    });
  });

  // ---------------------------------------------------------------------------
  // entityType
  // ---------------------------------------------------------------------------

  describe("entityType", () => {
    it("gives an unverified profile the entityType its companyType verifies as, during the rollout", async () => {
      // The previous revision creates every profile as COMPANY (the column
      // default) and changes companyType without touching entityType.
      const freelancer = await makeProducer({
        companyType: "freelance",
        entityType: "COMPANY",
      });
      // ... and it may already have the approval its real type needs.
      const idHolder = await makeProducer({
        companyType: "freelance",
        entityType: "COMPANY",
      });
      await prisma.verification.create({
        data: {
          userId: idHolder.userId,
          kind: "NATIONAL_ID",
          status: "APPROVED",
          createdAt: days(-3),
          reviewedAt: days(-2),
        },
      });
      // A passport is not that approval (optional since 2026-12-17).
      const passport = await makeProducer({
        companyType: "freelance",
        entityType: "COMPANY",
      });
      await prisma.verification.create({
        data: {
          userId: passport.userId,
          kind: "PASSPORT",
          status: "APPROVED",
          createdAt: days(-3),
          reviewedAt: days(-2),
        },
      });
      const studio = await makeProducer({
        companyType: "studio",
        entityType: "INDIVIDUAL",
      });
      // A verified profile keeps its type: changing it could revoke.
      const verifiedAt = days(-30);
      const grandfathered = await makeProducer({
        companyType: "freelance",
        entityType: "COMPANY",
        verified: true,
        verifiedAt,
        verificationExpiresAt: addMonthsUtc(verifiedAt, 12),
      });
      // A companyType outside the four groups leaves entityType free.
      const other = await makeProducer({
        companyType: "collective",
        entityType: "INDIVIDUAL",
      });

      await cron.sweep(new Date());

      expect((await profileOf(freelancer.userId)).entityType).toBe(
        "INDIVIDUAL",
      );
      expect(await summaryOf(freelancer)).toMatchObject({
        state: "NOT_SUBMITTED",
        missingKinds: ["NATIONAL_ID"],
      });
      // The same bookkeeping as the change made in the app: the national ID
      // on file verifies the independent professional; a passport does not.
      expect(await profileOf(idHolder.userId)).toMatchObject({
        entityType: "INDIVIDUAL",
        verified: true,
        verifiedEntityType: "INDIVIDUAL",
      });
      expect(await profileOf(passport.userId)).toMatchObject({
        entityType: "INDIVIDUAL",
        verified: false,
      });
      expect(await summaryOf(passport)).toMatchObject({
        state: "NOT_SUBMITTED",
        missingKinds: ["NATIONAL_ID"],
      });
      expect((await profileOf(studio.userId)).entityType).toBe("COMPANY");
      expect(await profileOf(grandfathered.userId)).toMatchObject({
        entityType: "COMPANY",
        verified: true,
      });
      expect((await profileOf(other.userId)).entityType).toBe("INDIVIDUAL");

      // Idempotent: a second pass changes nothing.
      const before = await profileOf(freelancer.userId);
      await cron.sweep(new Date());
      expect(await profileOf(freelancer.userId)).toEqual(before);
    });

    it("follows companyType on create unless sent, and shows on the owner's profile", async () => {
      const freelancer = await makeProducer({ profile: false });
      const created = await http()
        .post("/v1/producers/me")
        .set("Authorization", freelancer.auth)
        .send({
          companyName: "Mona Adel",
          companyType: "freelance",
          city: "Cairo",
          governorate: "Cairo",
        })
        .expect(201);
      expect(created.body.entityType).toBe("INDIVIDUAL");

      // owner Q2: the entity type follows the account group.
      const explicit = await makeProducer({ profile: false });
      const mismatch = await http()
        .post("/v1/producers/me")
        .set("Authorization", explicit.auth)
        .send({
          companyName: "Mona Adel Films",
          companyType: "freelance",
          city: "Cairo",
          governorate: "Cairo",
          entityType: "COMPANY",
        })
        .expect(400);
      expect(mismatch.body.code).toBe("VALIDATION_FAILED");
      const company = await http()
        .post("/v1/producers/me")
        .set("Authorization", explicit.auth)
        .send({
          companyName: "Mona Adel Films",
          companyType: "studio",
          city: "Cairo",
          governorate: "Cairo",
          entityType: "COMPANY",
        })
        .expect(201);
      expect(company.body.entityType).toBe("COMPANY");
      const pub = await http()
        .get(`/v1/producers/${company.body.id}`)
        .set("Authorization", explicit.auth)
        .expect(200);
      expect(pub.body).not.toHaveProperty("entityType");
    });

    it("takes the badge away on a change the approval does not cover, and gives it back on the change back", async () => {
      const producer = await verifiedCompany();

      const individual = await http()
        .patch("/v1/producers/me")
        .set("Authorization", producer.auth)
        .send({ companyType: "freelance" })
        .expect(200);
      expect(individual.body).toMatchObject({
        entityType: "INDIVIDUAL",
        verified: false,
      });
      // Revoked, not lapsed: the new type's state, without the old dates.
      expect(await summaryOf(producer)).toEqual({
        state: "NOT_SUBMITTED",
        approvedAt: null,
        expiresAt: null,
        missingKinds: ["NATIONAL_ID"],
      });

      // An independent professional cannot claim to verify as a company.
      const claimed = await http()
        .patch("/v1/producers/me")
        .set("Authorization", producer.auth)
        .send({ entityType: "COMPANY" })
        .expect(400);
      expect(claimed.body.code).toBe("VALIDATION_FAILED");

      const back = await http()
        .patch("/v1/producers/me")
        .set("Authorization", producer.auth)
        .send({ companyType: "studio" })
        .expect(200);
      expect(back.body).toMatchObject({
        entityType: "COMPANY",
        verified: true,
      });
      expect((await summaryOf(producer)).state).toBe("APPROVED");
    });

    it("refuses a production company verifying on a personal ID", async () => {
      const producer = await makeProducer();
      const res = await http()
        .patch("/v1/producers/me")
        .set("Authorization", producer.auth)
        .send({ entityType: "INDIVIDUAL" })
        .expect(400);
      expect(res.body.code).toBe("VALIDATION_FAILED");
      expect((await profileOf(producer.userId)).entityType).toBe("COMPANY");
      const personal = await file(producer, "PASSPORT").expect(403);
      expect(personal.body.code).toBe("VERIFICATION_KIND_NOT_ALLOWED");
    });

    it("gives a grandfathered producer its badge back on the change back (owner Q7)", async () => {
      // Approved under the old rules on a legacy licence 170 days ago, as
      // a company (the backfill recorded COMPANY as the approved type).
      const verifiedAt = days(-170);
      const producer = await makeProducer({
        verified: true,
        verifiedAt,
        verificationExpiresAt: addMonthsUtc(verifiedAt, 12),
      });
      await prisma.verification.create({
        data: {
          userId: producer.userId,
          kind: "FILM_SYNDICATE",
          status: "APPROVED",
          reviewedAt: verifiedAt,
          createdAt: days(-1, verifiedAt),
        },
      });

      const away = await http()
        .patch("/v1/producers/me")
        .set("Authorization", producer.auth)
        .send({ companyType: "freelance" })
        .expect(200);
      expect(away.body).toMatchObject({
        entityType: "INDIVIDUAL",
        verified: false,
      });

      const back = await http()
        .patch("/v1/producers/me")
        .set("Authorization", producer.auth)
        .send({ companyType: "agency" })
        .expect(200);
      expect(back.body).toMatchObject({
        entityType: "COMPANY",
        verified: true,
      });
      const profile = await profileOf(producer.userId);
      expect(profile.verifiedAt).toEqual(verifiedAt);
      expect(profile.verifiedEntityType).toBe("COMPANY");
      expect((await summaryOf(producer)).state).toBe("APPROVED");
    });
  });

  // ---------------------------------------------------------------------------
  // Admin queue
  // ---------------------------------------------------------------------------

  it("shows the reviewer the producer's entity type and whole case", async () => {
    const producer = await makeProducer();
    const tax = await fileOk(producer, "TAX_ID");
    const res = await http()
      .get("/v1/admin/verifications?status=PENDING")
      .set("Authorization", `Bearer ${adminToken}`)
      .expect(200);
    const row = (
      res.body as Array<{ id: string; taxIdNumber: string; profile: unknown }>
    ).find((v) => v.id === tax.id);
    expect(row).toMatchObject({
      taxIdNumber: "123456789",
      profile: {
        kind: "PRODUCER",
        entityType: "COMPANY",
        verificationSummary: {
          state: "NOT_SUBMITTED",
          missingKinds: ["REPRESENTATIVE_ID"],
        },
      },
    });
  });
});
