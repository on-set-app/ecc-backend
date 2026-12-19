import { createHmac, randomUUID } from "node:crypto";
import request from "supertest";
import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { AppConfigService } from "../../src/config/config.service";
import { DiditClient } from "../../src/modules/verification/didit.client";
import { DiditService } from "../../src/modules/verification/didit.service";
import { lockVerificationsOf } from "../../src/modules/verification/verification-lock";
import { VerificationService } from "../../src/modules/verification/verification.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

const workflowId = randomUUID();
const applicationId = randomUUID();
const webhookSecret = "didit-test-webhook-secret";
const decisions = new Map<
  string,
  {
    session_id: string;
    vendor_data: string;
    workflow_id: string;
    status: string;
  }
>();
const client = {
  create: jest.fn(async (userId: string) => {
    const session = {
      session_id: randomUUID(),
      vendor_data: userId,
      workflow_id: workflowId,
      status: "Not Started",
    };
    decisions.set(session.session_id, session);
    return {
      ...session,
      url: `https://verify.didit.me/ar/session/${session.session_id}`,
      expires_at: new Date(Date.now() + 86400000).toISOString(),
    };
  }),
  decision: jest.fn(async (id: string) => ({ ...decisions.get(id)! })),
};

describe("Didit identity integration", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let userId: string;
  let bearer: string;
  let id: string;
  let sessionId: string;
  const users: string[] = [];
  let environment = "sandbox";
  beforeAll(async () => {
    const config = AppConfigService.fromProcessEnv();
    Object.defineProperty(config, "didit", {
      get: () => ({
        environment,
        apiKey: "test-key",
        webhookSecret,
        workflowId,
        applicationId,
      }),
    });
    ctx = await createTestApp((b) =>
      b
        .overrideProvider(AppConfigService)
        .useValue(config)
        .overrideProvider(DiditClient)
        .useValue(client),
    );
    prisma = ctx.app.get(PrismaService);
  });
  beforeEach(async () => {
    environment = "sandbox";
    const user = await prisma.user.create({
      data: {
        role: "TALENT",
        roleConfirmedAt: new Date(),
        talentProfile: {
          create: {
            displayName: "Didit test",
            gender: "MALE",
            dob: new Date("1990-01-01"),
            city: "Cairo",
            governorate: "Cairo",
            categories: [],
            languages: [],
            dialects: [],
            skills: [],
          },
        },
      },
    });
    userId = user.id;
    users.push(userId);
    bearer = `Bearer ${(await ctx.app.get(TokenService).issuePair({ userId, role: "TALENT" })).accessToken}`;
    const result = await ctx.app.get(DiditService).start(userId, "ar");
    id = result.verificationId;
    sessionId = (
      await prisma.diditVerification.findUniqueOrThrow({
        where: { verificationId: id },
      })
    ).sessionId!;
  });
  afterAll(async () => {
    await prisma.refreshToken.deleteMany({ where: { userId: { in: users } } });
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await ctx.close();
  });
  const webhook = (overrides = {}, signed = true) => {
    const timestamp = Math.floor(Date.now() / 1000);
    const raw = JSON.stringify({
      event_id: randomUUID(),
      webhook_type: "status.updated",
      session_id: sessionId,
      application_id: applicationId,
      environment: "sandbox",
      vendor_data: userId,
      timestamp,
      status: "In Progress",
      ...overrides,
    });
    return request(ctx.app.getHttpServer())
      .post("/v1/verifications/didit/webhook")
      .set("Content-Type", "application/json")
      .set("x-timestamp", String(timestamp))
      .set(
        "x-signature",
        signed
          ? createHmac("sha256", webhookSecret).update(raw).digest("hex")
          : "0".repeat(64),
      )
      .send(raw);
  };
  it("only returns the owner's SDK token through an authenticated, non-cacheable start", async () => {
    await request(ctx.app.getHttpServer())
      .post("/v1/verifications/identity/session")
      .send({ language: "ar" })
      .expect(401);
    const response = await request(ctx.app.getHttpServer())
      .post("/v1/verifications/identity/session")
      .set("Authorization", bearer)
      .send({ language: "ar", userId: "another-user" })
      .expect(201);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.body).toMatchObject({
      verificationId: id,
      sessionToken: sessionId,
    });
    expect(response.body.url).toBe(
      `https://verify.didit.me/ar/session/${sessionId}`,
    );
  });
  it("resumes one session under concurrent start calls", async () => {
    const service = ctx.app.get(DiditService);
    const results = await Promise.all([
      service.start(userId, "en"),
      service.start(userId, "ar"),
    ]);
    expect(results.map((r) => r.verificationId)).toEqual([id, id]);
    expect(
      await prisma.verification.count({ where: { userId, status: "PENDING" } }),
    ).toBe(1);
  });
  it("authenticates the webhook without app JWT and keeps sandbox approval out of trust badges", async () => {
    decisions.get(sessionId)!.status = "Approved";
    await webhook().expect(200);
    const first = await prisma.verification.findUniqueOrThrow({
      where: { id },
    });
    expect(first.status).toBe("APPROVED");
    expect(first.reviewedBy).toBeNull();
    expect(
      (await prisma.talentProfile.findUniqueOrThrow({ where: { userId } }))
        .idVerifiedAt,
    ).toBeNull();
    await webhook().expect(200);
    expect(
      (await prisma.verification.findUniqueOrThrow({ where: { id } }))
        .reviewedAt,
    ).toEqual(first.reviewedAt);
    const response = await request(ctx.app.getHttpServer())
      .get("/v1/verifications/me")
      .set("Authorization", bearer)
      .expect(200);
    expect(response.body[0]).toMatchObject({
      provider: "DIDIT",
      providerEnvironment: "sandbox",
      providerStatus: "Approved",
    });
    expect(response.body[0]).not.toHaveProperty("sessionUrl");
    expect(response.body[0]).not.toHaveProperty("sessionToken");
  });
  it("rejects forged, wrong-environment, wrong-application and wrong-user callbacks", async () => {
    await webhook({}, false).expect(401);
    await webhook({ environment: "live" }).expect(401);
    await webhook({ application_id: randomUUID() }).expect(401);
    await webhook({ vendor_data: "other-user" }).expect(401);
    expect(
      (await prisma.verification.findUniqueOrThrow({ where: { id } })).status,
    ).toBe("PENDING");
  });
  it("refreshes authoritative state instead of trusting a delayed callback status", async () => {
    decisions.get(sessionId)!.status = "Declined";
    await webhook({ status: "Approved" }).expect(200);
    expect(
      (await prisma.verification.findUniqueOrThrow({ where: { id } })).status,
    ).toBe("REJECTED");
    await request(ctx.app.getHttpServer())
      .post(`/v1/verifications/identity/${id}/refresh`)
      .expect(401);
    await request(ctx.app.getHttpServer())
      .post(`/v1/verifications/identity/${id}/refresh`)
      .set("Authorization", bearer)
      .expect(200);
  });
  it("prevents provider records from being manually approved or rejected", async () => {
    const service = ctx.app.get(VerificationService);
    await expect(service.approve(id, "admin")).rejects.toThrow(
      "Review this verification in Didit",
    );
    await expect(
      service.reject(id, "admin", { reason: "test" }),
    ).rejects.toThrow("Review this verification in Didit");
  });
  it("blocks legacy talent uploads and rejects producers at the camera endpoint", async () => {
    await request(ctx.app.getHttpServer())
      .post("/v1/verifications/upload-url")
      .set("Authorization", bearer)
      .send({ contentType: "image/jpeg", sizeBytes: 50 })
      .expect(409);
    const producer = await prisma.user.create({ data: { role: "PRODUCER" } });
    users.push(producer.id);
    await expect(
      ctx.app.get(DiditService).start(producer.id, "en"),
    ).rejects.toThrow("Only talents");
  });
  // Round 4 set 2: an individual producer verifies its ID through Didit too.
  // A pass is evidence for the reviewer, not the decision.
  describe("individual producers (round 4 set 2)", () => {
    async function makeProducer(entityType: "COMPANY" | "INDIVIDUAL") {
      const producer = await prisma.user.create({
        data: {
          role: "PRODUCER",
          roleConfirmedAt: new Date(),
          producerProfile: {
            create: {
              companyName: "Didit producer",
              companyType: entityType === "INDIVIDUAL" ? "freelance" : "studio",
              entityType,
              city: "Cairo",
              governorate: "Cairo",
            },
          },
        },
      });
      users.push(producer.id);
      return producer.id;
    }

    const producerWebhook = (producerId: string, session: string) =>
      webhook({ session_id: session, vendor_data: producerId, environment });

    const tokenFor = async (userId: string) =>
      `Bearer ${(await ctx.app.get(TokenService).issuePair({ userId, role: "PRODUCER" })).accessToken}`;

    async function startFor(producerId: string) {
      const started = await ctx.app.get(DiditService).start(producerId, "en");
      const session = (
        await prisma.diditVerification.findUniqueOrThrow({
          where: { verificationId: started.verificationId },
        })
      ).sessionId!;
      return { verificationId: started.verificationId, session };
    }

    it("sends an individual producer to the document upload unless Didit is live", async () => {
      const producerId = await makeProducer("INDIVIDUAL");
      const auth = await tokenFor(producerId);
      const config = () =>
        request(ctx.app.getHttpServer())
          .get("/v1/verifications/identity/config")
          .set("Authorization", auth)
          .expect(200);

      // Sandbox: the camera is for talents only; the producer uploads.
      expect((await config()).body).toEqual({
        enabled: true,
        environment: "sandbox",
        producerIdMethod: "UPLOAD",
      });
      await expect(
        ctx.app.get(DiditService).start(producerId, "en"),
      ).rejects.toThrow("Upload photos of your ID instead");
      await request(ctx.app.getHttpServer())
        .post("/v1/verifications")
        .set("Authorization", auth)
        .send({
          kind: "PASSPORT",
          documentKey: `private/identity/${producerId}/passport.jpg`,
        })
        .expect(201);

      // Live: the camera, and an uploaded ID is refused.
      environment = "live";
      expect((await config()).body.producerIdMethod).toBe("DIDIT");
      // The passport uploaded in sandbox is optional (2026-12-17): it waits
      // for review without holding up the national ID check, which is filed
      // as NATIONAL_ID.
      const { verificationId } = await startFor(producerId);
      expect(
        await prisma.verification.findMany({
          where: { userId: producerId, status: "PENDING" },
          select: { id: true, kind: true },
          orderBy: { createdAt: "asc" },
        }),
      ).toEqual([
        { id: expect.any(String), kind: "PASSPORT" },
        { id: verificationId, kind: "NATIONAL_ID" },
      ]);
      const other = await makeProducer("INDIVIDUAL");
      await request(ctx.app.getHttpServer())
        .post("/v1/verifications")
        .set("Authorization", await tokenFor(other))
        .send({
          kind: "NATIONAL_ID",
          documentKey: `private/identity/${other}/front.jpg`,
          backKey: `private/identity/${other}/back.jpg`,
        })
        .expect(409);
    });

    it("never approves a producer on a sandbox Didit pass", async () => {
      const producerId = await makeProducer("INDIVIDUAL");
      // A sandbox session Didit passed (as one started before this rule).
      const row = await prisma.verification.create({
        data: {
          userId: producerId,
          kind: "NATIONAL_ID",
          diditSession: {
            create: {
              sessionId: randomUUID(),
              environment: "sandbox",
              workflowId,
              language: "en",
              providerStatus: "Approved",
            },
          },
        },
      });
      const admin = await prisma.user.create({ data: { role: "ADMIN" } });
      users.push(admin.id);
      const service = ctx.app.get(VerificationService);

      await expect(service.approve(row.id, admin.id)).rejects.toThrow(
        "ran in Didit's sandbox, which cannot verify a producer",
      );
      expect(
        (await prisma.verification.findUniqueOrThrow({ where: { id: row.id } }))
          .status,
      ).toBe("PENDING");
      expect(
        (
          await prisma.producerProfile.findUniqueOrThrow({
            where: { userId: producerId },
          })
        ).verified,
      ).toBe(false);
      await service.reject(row.id, admin.id, { reason: "Upload your ID" });
    });

    it("keeps a passed check PENDING for the reviewer, who then grants the badge", async () => {
      environment = "live";
      const producerId = await makeProducer("INDIVIDUAL");
      const { verificationId, session } = await startFor(producerId);
      const service = ctx.app.get(VerificationService);

      await expect(service.approve(verificationId, "admin")).rejects.toThrow(
        "Wait until Didit has passed this identity check",
      );

      decisions.get(session)!.status = "Approved";
      await producerWebhook(producerId, session).expect(200);
      const passed = await prisma.verification.findUniqueOrThrow({
        where: { id: verificationId },
        include: { diditSession: true },
      });
      expect(passed.kind).toBe("NATIONAL_ID");
      expect(passed.status).toBe("PENDING");
      expect(passed.diditSession!.providerStatus).toBe("Approved");
      expect(
        (
          await prisma.producerProfile.findUniqueOrThrow({
            where: { userId: producerId },
          })
        ).verified,
      ).toBe(false);

      const admin = await prisma.user.create({ data: { role: "ADMIN" } });
      users.push(admin.id);
      await service.approve(verificationId, admin.id);
      expect(
        (
          await prisma.producerProfile.findUniqueOrThrow({
            where: { userId: producerId },
          })
        ).verified,
      ).toBe(true);

      // A later provider update does not rewrite the reviewer's decision.
      decisions.get(session)!.status = "Declined";
      await producerWebhook(producerId, session).expect(200);
      expect(
        (
          await prisma.verification.findUniqueOrThrow({
            where: { id: verificationId },
          })
        ).status,
      ).toBe("APPROVED");

      // Approved: no new ID check until renewal opens.
      await expect(
        ctx.app.get(DiditService).start(producerId, "en"),
      ).rejects.toMatchObject({ code: "VERIFICATION_ALREADY_APPROVED" });
    });

    it("rejects on a Didit decline and lets the reviewer reject any time", async () => {
      environment = "live";
      const producerId = await makeProducer("INDIVIDUAL");
      const first = await startFor(producerId);
      decisions.get(first.session)!.status = "Declined";
      await producerWebhook(producerId, first.session).expect(200);
      expect(
        (
          await prisma.verification.findUniqueOrThrow({
            where: { id: first.verificationId },
          })
        ).status,
      ).toBe("REJECTED");

      const second = await startFor(producerId);
      expect(second.verificationId).not.toBe(first.verificationId);
      const admin = await prisma.user.create({ data: { role: "ADMIN" } });
      users.push(admin.id);
      await ctx.app
        .get(VerificationService)
        .reject(second.verificationId, admin.id, { reason: "Not the owner" });
      expect(
        (
          await prisma.verification.findUniqueOrThrow({
            where: { id: second.verificationId },
          })
        ).status,
      ).toBe("REJECTED");
    });

    it("never lets a Didit update overwrite an admin's rejection, even racing it", async () => {
      environment = "live";
      const producerId = await makeProducer("INDIVIDUAL");
      const { verificationId, session } = await startFor(producerId);
      const admin = await prisma.user.create({ data: { role: "ADMIN" } });
      users.push(admin.id);

      // The admin's decision commits after the reconcile read the row and
      // while it asks Didit for the decision — a writer that did not wait
      // for the lock. The provider's pass must not reopen the row.
      decisions.get(session)!.status = "Approved";
      client.decision.mockImplementationOnce(async (id: string) => {
        await prisma.verification.update({
          where: { id: verificationId },
          data: {
            status: "REJECTED",
            reviewedBy: admin.id,
            reviewedAt: new Date(),
            rejectionReason: "Not the account holder",
          },
        });
        return { ...decisions.get(id)! };
      });
      await webhook({
        session_id: session,
        vendor_data: producerId,
        environment: "live",
      }).expect(200);

      const row = await prisma.verification.findUniqueOrThrow({
        where: { id: verificationId },
        include: { diditSession: true },
      });
      expect(row).toMatchObject({
        status: "REJECTED",
        reviewedBy: admin.id,
        rejectionReason: "Not the account holder",
      });
      // The provider's outcome is still recorded on the session.
      expect(row.diditSession!.providerStatus).toBe("Approved");
    });

    it("rejects under the reconcile's lock", async () => {
      environment = "live";
      const producerId = await makeProducer("INDIVIDUAL");
      const { verificationId } = await startFor(producerId);
      const admin = await prisma.user.create({ data: { role: "ADMIN" } });
      users.push(admin.id);

      let release!: () => void;
      const released = new Promise<void>((resolve) => (release = resolve));
      let locked!: () => void;
      const lockTaken = new Promise<void>((resolve) => (locked = resolve));
      // Stands in for a reconcile in flight: it holds the user's lock.
      const holder = prisma.$transaction(
        async (tx) => {
          await lockVerificationsOf(tx, producerId);
          locked();
          await released;
        },
        { timeout: 20_000 },
      );
      await lockTaken;

      let decided = false;
      const rejecting = ctx.app
        .get(VerificationService)
        .reject(verificationId, admin.id, { reason: "Not the account holder" })
        .then(() => (decided = true));
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(decided).toBe(false);
      expect(
        (
          await prisma.verification.findUniqueOrThrow({
            where: { id: verificationId },
          })
        ).status,
      ).toBe("PENDING");

      release();
      await holder;
      await rejecting;
      expect(
        (
          await prisma.verification.findUniqueOrThrow({
            where: { id: verificationId },
          })
        ).status,
      ).toBe("REJECTED");
    });

    it("leaves a company to upload its representative's ID", async () => {
      const producerId = await makeProducer("COMPANY");
      await expect(
        ctx.app.get(DiditService).start(producerId, "en"),
      ).rejects.toThrow("Only talents and individual producers");
    });
  });

  it("rolls back a failed creation and allows retry", async () => {
    decisions.get(sessionId)!.status = "Expired";
    await webhook().expect(200);
    client.create.mockRejectedValueOnce(new Error("temporary failure"));
    await expect(
      ctx.app.get(DiditService).start(userId, "en"),
    ).rejects.toThrow();
    expect(
      await prisma.verification.count({ where: { userId, status: "PENDING" } }),
    ).toBe(0);
    await expect(
      ctx.app.get(DiditService).start(userId, "en"),
    ).resolves.toHaveProperty("url");
  });
  it("applies live approvals and revocations only to their owner", async () => {
    environment = "live";
    await prisma.diditVerification.update({
      where: { verificationId: id },
      data: { environment: "live" },
    });
    decisions.get(sessionId)!.status = "Approved";
    await webhook({ environment: "live" }).expect(200);
    expect(
      (await prisma.talentProfile.findUniqueOrThrow({ where: { userId } }))
        .idVerifiedAt,
    ).not.toBeNull();
    const approvedAt = (
      await prisma.talentProfile.findUniqueOrThrow({ where: { userId } })
    ).idVerifiedAt;
    await webhook({ environment: "live" }).expect(200);
    expect(
      (await prisma.talentProfile.findUniqueOrThrow({ where: { userId } }))
        .idVerifiedAt,
    ).toEqual(approvedAt);
    decisions.get(sessionId)!.status = "Kyc Expired";
    await webhook({ environment: "live" }).expect(200);
    expect(
      (await prisma.talentProfile.findUniqueOrThrow({ where: { userId } }))
        .idVerifiedAt,
    ).toBeNull();
    await request(ctx.app.getHttpServer())
      .post(`/v1/verifications/identity/another-users-verification/refresh`)
      .set("Authorization", bearer)
      .expect(404);
  });
});
