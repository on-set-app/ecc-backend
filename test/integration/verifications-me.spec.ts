// =============================================================================
// Round 4 set 1 (A3) — GET /v1/verifications/me against a real Postgres.
// -----------------------------------------------------------------------------
// The status-first verification pages in the app read this list. Per the
// set-1 contract each check carries id, kind, status, a submitted timestamp
// (`createdAt`), a decided timestamp when available (`reviewedAt`) and
// `rejectionReason` (null unless rejected) — and never a document key, a Didit
// session link/token or who reviewed it. Only the caller's own rows appear.
// =============================================================================
import { randomUUID } from "node:crypto";

import request from "supertest";

import { VerificationView } from "@shared";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

const ROUTE = "/v1/verifications/me";

type Role = "TALENT" | "PRODUCER" | "ADMIN";

describe("integration — GET /v1/verifications/me (A3 contract)", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let tokens: TokenService;
  const users: string[] = [];
  let seq = 0;

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
    tokens = ctx.app.get(TokenService);
  });

  afterAll(async () => {
    // Verification, DiditVerification and RefreshToken rows cascade.
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await ctx.close();
  });

  const http = () => request(ctx.app.getHttpServer());

  async function makeUser(role: Role, email?: string) {
    const n = ++seq;
    const user = await prisma.user.create({
      data: {
        role,
        roleConfirmedAt: new Date(),
        locale: "en",
        email:
          email ?? `a3-${role.toLowerCase()}-${n}-${Date.now()}@onset.test`,
      },
    });
    users.push(user.id);
    if (role === "PRODUCER") {
      await prisma.producerProfile.create({
        data: {
          userId: user.id,
          companyName: `A3 Studio ${n}`,
          companyType: "studio",
          city: "Cairo",
          governorate: "Cairo",
        },
      });
    }
    if (role === "TALENT") {
      await prisma.talentProfile.create({
        data: {
          userId: user.id,
          displayName: `A3 Talent ${n}`,
          dob: new Date("1995-05-05T00:00:00.000Z"),
          gender: "FEMALE",
          city: "Cairo",
          governorate: "Cairo",
          categories: ["ACTOR"],
          languages: [],
          skills: [],
          dialects: [],
        },
      });
    }
    const pair = await tokens.issuePair({ userId: user.id, role });
    return { userId: user.id, email: user.email!, token: pair.accessToken };
  }

  async function getMine(token: string): Promise<VerificationView[]> {
    const res = await http()
      .get(ROUTE)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);
    return res.body as VerificationView[];
  }

  it("requires authentication", async () => {
    await http().get(ROUTE).expect(401);
  });

  it("lists the caller's checks newest first, each with the contract fields", async () => {
    const admin = await makeUser("ADMIN");
    const producer = await makeUser("PRODUCER");

    const rejected = await prisma.verification.create({
      data: {
        userId: producer.userId,
        kind: "FILM_SYNDICATE",
        status: "REJECTED",
        rejectionReason: "The licence has expired.",
        reviewedAt: new Date("2026-11-03T10:00:00Z"),
        reviewedBy: admin.userId,
        documentDeletedAt: new Date("2026-11-03T11:00:00Z"),
        createdAt: new Date("2026-11-01T10:00:00Z"),
      },
    });
    const approved = await prisma.verification.create({
      data: {
        userId: producer.userId,
        kind: "PORTFOLIO_URL",
        documentUrl: "https://a3-studio.example/work",
        status: "APPROVED",
        reviewedAt: new Date("2026-11-06T10:00:00Z"),
        reviewedBy: admin.userId,
        createdAt: new Date("2026-11-05T10:00:00Z"),
      },
    });
    const pending = await prisma.verification.create({
      data: {
        userId: producer.userId,
        kind: "COMMERCIAL_REGISTRY",
        documentKey: `private/identity/${producer.userId}/registry.pdf`,
        createdAt: new Date("2026-11-10T10:00:00Z"),
      },
    });

    const mine = await getMine(producer.token);

    expect(mine.map((v) => v.id)).toEqual([
      pending.id,
      approved.id,
      rejected.id,
    ]);
    for (const row of mine) {
      // Exactly the shared shape: nothing extra on the wire.
      expect(() => VerificationView.strict().parse(row)).not.toThrow();
    }
    expect(mine[0]).toMatchObject({
      id: pending.id,
      kind: "COMMERCIAL_REGISTRY",
      status: "PENDING",
      createdAt: "2026-11-10T10:00:00.000Z",
      reviewedAt: null,
      rejectionReason: null,
    });
    expect(mine[1]).toMatchObject({
      id: approved.id,
      kind: "PORTFOLIO_URL",
      status: "APPROVED",
      createdAt: "2026-11-05T10:00:00.000Z",
      reviewedAt: "2026-11-06T10:00:00.000Z",
      rejectionReason: null,
    });
    expect(mine[2]).toMatchObject({
      id: rejected.id,
      kind: "FILM_SYNDICATE",
      status: "REJECTED",
      createdAt: "2026-11-01T10:00:00.000Z",
      reviewedAt: "2026-11-03T10:00:00.000Z",
      rejectionReason: "The licence has expired.",
    });
  });

  it("never shows another user's rows, whatever the request asks for", async () => {
    const producer = await makeUser("PRODUCER");
    const other = await makeUser("PRODUCER");
    const talent = await makeUser("TALENT");
    const empty = await makeUser("PRODUCER");

    const own = await prisma.verification.create({
      data: {
        userId: producer.userId,
        kind: "PORTFOLIO_URL",
        documentUrl: "https://mine.example/work",
      },
    });
    const theirs = await prisma.verification.create({
      data: {
        userId: other.userId,
        kind: "PORTFOLIO_URL",
        documentUrl: "https://theirs.example/work",
      },
    });
    const talentRow = await prisma.verification.create({
      data: {
        userId: talent.userId,
        kind: "NATIONAL_ID",
        documentKey: `private/identity/${talent.userId}/front.jpg`,
      },
    });

    expect((await getMine(producer.token)).map((v) => v.id)).toEqual([own.id]);
    expect((await getMine(other.token)).map((v) => v.id)).toEqual([theirs.id]);
    expect((await getMine(talent.token)).map((v) => v.id)).toEqual([
      talentRow.id,
    ]);
    expect(await getMine(empty.token)).toEqual([]);

    // A smuggled user id is ignored: the list is keyed on the token alone.
    const smuggled = await http()
      .get(`${ROUTE}?userId=${other.userId}`)
      .set("Authorization", `Bearer ${producer.token}`)
      .expect(200);
    expect(smuggled.body.map((v: VerificationView) => v.id)).toEqual([own.id]);
  });

  it("never carries document keys, Didit session links/tokens or reviewer identities", async () => {
    const admin = await makeUser(
      "ADMIN",
      `a3-reviewer-${Date.now()}@onset.test`,
    );
    const talent = await makeUser("TALENT");
    const frontKey = `private/identity/${talent.userId}/front.jpg`;
    const backKey = `private/identity/${talent.userId}/back.jpg`;
    const sessionId = "0b6f6a3e-6f0e-4a8e-9c55-3f2b8d1d7a11";
    const sessionUrl = `https://verify.didit.me/ar/session/${sessionId}`;

    // A manual upload decided by an admin whose scan is still stored...
    const manual = await prisma.verification.create({
      data: {
        userId: talent.userId,
        kind: "NATIONAL_ID",
        documentKey: frontKey,
        backKey,
        status: "REJECTED",
        rejectionReason: "Blurry photo",
        reviewedAt: new Date("2026-11-02T10:00:00Z"),
        reviewedBy: admin.userId,
        createdAt: new Date("2026-11-01T10:00:00Z"),
      },
    });
    // ...and a Didit camera check still in the provider's review.
    const didit = await prisma.verification.create({
      data: {
        userId: talent.userId,
        kind: "NATIONAL_ID",
        createdAt: new Date("2026-11-05T10:00:00Z"),
        diditSession: {
          create: {
            sessionId,
            sessionUrl,
            environment: "live",
            workflowId: "a3-workflow",
            language: "ar",
            providerStatus: "In Review",
          },
        },
      },
    });

    const res = await http()
      .get(ROUTE)
      .set("Authorization", `Bearer ${talent.token}`)
      .expect(200);
    const mine = res.body as VerificationView[];
    const wire = JSON.stringify(res.body);

    expect(mine.map((v) => v.id)).toEqual([didit.id, manual.id]);
    for (const row of mine) {
      expect(() => VerificationView.strict().parse(row)).not.toThrow();
      for (const field of [
        "documentKey",
        "backKey",
        "sessionId",
        "sessionUrl",
        "sessionToken",
        "workflowId",
        "reviewer",
      ]) {
        expect(row).not.toHaveProperty(field);
      }
      expect(row.reviewedBy).toBeNull();
      expect(row.documentUrl).toBeNull();
    }
    for (const secret of [
      frontKey,
      backKey,
      "private/identity",
      sessionId,
      sessionUrl,
      "verify.didit.me",
      admin.userId,
      admin.email,
    ]) {
      expect(wire).not.toContain(secret);
    }

    // The stored scan shows as a flag, never as a locator.
    expect(mine[1]).toMatchObject({
      status: "REJECTED",
      rejectionReason: "Blurry photo",
      hasDocument: true,
      provider: "MANUAL",
    });
    // Didit identity state reaches the app through this same list.
    expect(mine[0]).toMatchObject({
      kind: "NATIONAL_ID",
      status: "PENDING",
      provider: "DIDIT",
      providerEnvironment: "live",
      providerStatus: "In Review",
      reviewedAt: null,
      rejectionReason: null,
    });
  });

  it("hides a legacy document-kind row's pasted URL from the owner, not from reviewers", async () => {
    const admin = await makeUser("ADMIN");
    const producer = await makeUser("PRODUCER");
    const scanUrl = "https://drive.example/a3-licence-scan.pdf";
    const registryUrl = "https://drive.example/a3-registry-scan.pdf";
    const portfolioUrl = "https://a3-legacy.example/work";

    // Pre-Phase-6 producer rows: document kinds carrying a pasted link.
    const licence = await prisma.verification.create({
      data: {
        userId: producer.userId,
        kind: "FILM_SYNDICATE",
        documentUrl: scanUrl,
        status: "REJECTED",
        rejectionReason: "Expired licence",
        reviewedAt: new Date("2026-10-02T10:00:00Z"),
        createdAt: new Date("2026-10-01T10:00:00Z"),
      },
    });
    const registry = await prisma.verification.create({
      data: {
        userId: producer.userId,
        kind: "COMMERCIAL_REGISTRY",
        documentUrl: registryUrl,
        status: "APPROVED",
        reviewedAt: new Date("2026-10-04T10:00:00Z"),
        createdAt: new Date("2026-10-03T10:00:00Z"),
      },
    });
    const portfolio = await prisma.verification.create({
      data: {
        userId: producer.userId,
        kind: "PORTFOLIO_URL",
        documentUrl: portfolioUrl,
        createdAt: new Date("2026-10-05T10:00:00Z"),
      },
    });

    const owner = await http()
      .get(ROUTE)
      .set("Authorization", `Bearer ${producer.token}`)
      .expect(200);
    const mine = owner.body as VerificationView[];
    const byId = new Map(mine.map((v) => [v.id, v]));

    expect(mine.map((v) => v.id)).toEqual([
      portfolio.id,
      registry.id,
      licence.id,
    ]);
    expect(byId.get(licence.id)?.documentUrl).toBeNull();
    expect(byId.get(registry.id)?.documentUrl).toBeNull();
    // A link kind's evidence is the producer's own public page: it stays.
    expect(byId.get(portfolio.id)?.documentUrl).toBe(portfolioUrl);
    const wire = JSON.stringify(owner.body);
    expect(wire).not.toContain(scanUrl);
    expect(wire).not.toContain(registryUrl);

    // The admin queue keeps the raw value so a reviewer can still open it.
    const queue = await http()
      .get("/v1/admin/verifications")
      .set("Authorization", `Bearer ${admin.token}`)
      .expect(200);
    const adminById = new Map(
      (queue.body as Array<{ id: string; documentUrl: string | null }>).map(
        (v) => [v.id, v],
      ),
    );
    expect(adminById.get(licence.id)?.documentUrl).toBe(scanUrl);
    expect(adminById.get(registry.id)?.documentUrl).toBe(registryUrl);
    expect(adminById.get(portfolio.id)?.documentUrl).toBe(portfolioUrl);

    // So does the admin user-detail page's recent verifications.
    const detail = await http()
      .get(`/v1/admin/users/${producer.userId}`)
      .set("Authorization", `Bearer ${admin.token}`)
      .expect(200);
    const recent = new Map(
      (
        detail.body.recent.verifications as Array<{
          id: string;
          documentUrl: string | null;
        }>
      ).map((v) => [v.id, v]),
    );
    expect(recent.get(licence.id)?.documentUrl).toBe(scanUrl);
    expect(recent.get(registry.id)?.documentUrl).toBe(registryUrl);
  });

  // Follow-up #9 (admin PR #5's backend asks): the admin reads who filed a
  // row from profile.kind, whether a back side exists from hasBackDocument,
  // and a Didit refusal from its code.
  it("follow-up #9: back side, live-profile kind and Didit refusal codes", async () => {
    const admin = await makeUser("ADMIN");
    const producer = await makeUser("PRODUCER");
    // A talent profile the account once had, soft-deleted: not the filer.
    await prisma.talentProfile.create({
      data: {
        userId: producer.userId,
        displayName: "Deleted talent",
        dob: new Date("1995-05-05T00:00:00.000Z"),
        gender: "FEMALE",
        city: "Cairo",
        governorate: "Cairo",
        categories: ["ACTOR"],
        languages: [],
        skills: [],
        dialects: [],
        deletedAt: new Date(),
      },
    });
    const prefix = `private/identity/${producer.userId}`;
    const frontOnly = await prisma.verification.create({
      data: {
        userId: producer.userId,
        kind: "NATIONAL_ID",
        documentKey: `${prefix}/front.jpg`,
      },
    });
    const twoSided = await prisma.verification.create({
      data: {
        userId: producer.userId,
        kind: "REPRESENTATIVE_ID",
        documentKey: `${prefix}/rep-front.jpg`,
        backKey: `${prefix}/rep-back.jpg`,
      },
    });

    const queue = await http()
      .get("/v1/admin/verifications?status=PENDING")
      .set("Authorization", `Bearer ${admin.token}`)
      .expect(200);
    const byId = new Map(
      (
        queue.body as Array<{
          id: string;
          hasDocument: boolean;
          hasBackDocument?: boolean;
          profile: { kind: string } | null;
        }>
      ).map((v) => [v.id, v]),
    );
    expect(byId.get(frontOnly.id)).toMatchObject({
      hasDocument: true,
      hasBackDocument: false,
      profile: { kind: "PRODUCER" },
    });
    expect(byId.get(twoSided.id)).toMatchObject({
      hasDocument: true,
      hasBackDocument: true,
    });
    // The owner view is unchanged.
    const mine = await getMine(producer.token);
    expect(mine.find((v) => v.id === twoSided.id)).not.toHaveProperty(
      "hasBackDocument",
    );

    // The same filer rule on the decide path: a producer's sandbox check.
    await prisma.diditVerification.create({
      data: {
        verificationId: frontOnly.id,
        sessionId: randomUUID(),
        environment: "sandbox",
        workflowId: "wf-follow-up-9",
        language: "en",
        providerStatus: "Approved",
      },
    });
    const refused = await http()
      .post(`/v1/admin/verifications/${frontOnly.id}/approve`)
      .set("Authorization", `Bearer ${admin.token}`)
      .send({})
      .expect(409);
    expect(refused.body).toMatchObject({
      code: "VERIFICATION_DIDIT_SANDBOX",
      status: 409,
      title:
        "This identity check ran in Didit's sandbox, which cannot verify a producer. Reject it so the producer can upload their ID instead.",
    });
  });
});
