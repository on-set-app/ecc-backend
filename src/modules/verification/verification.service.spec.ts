import type { Verification } from "@prisma/client";
import type { EventEmitter2 } from "@nestjs/event-emitter";

import { ErrorCodes, VERIFICATION_DOC_KEY_PREFIX } from "@shared";

import { NotFoundError, ValidationError } from "../../common/errors/app-error";
import {
  VerificationDocumentGoneError,
  VerificationDocumentMismatchError,
  VerificationKindNotAllowedError,
  VerificationNotPendingError,
  VerificationPendingExistsError,
} from "../../common/errors/domain-errors";
import type { R2Service } from "../../infra/media/r2.service";
import type { PrismaService } from "../../infra/prisma/prisma.service";

import {
  VerificationService,
  VERIFICATION_RETENTION_BATCH_LIMIT,
} from "./verification.service";
import { VERIFICATION_LOCK_TX } from "./verification-lock";
import type { VerificationRepository } from "./verification.repository";

function makeRepo() {
  return {
    create: jest.fn(),
    findById: jest.fn(),
    listForUser: jest.fn(),
    findPendingForUser: jest.fn(),
    list: jest.fn(),
    update: jest.fn(),
    decide: jest.fn().mockResolvedValue(true),
    reviewers: jest.fn().mockResolvedValue(new Map()),
    listDecidedWithDocuments: jest.fn().mockResolvedValue([]),
  };
}

function makePrisma() {
  // Minimal $transaction mock — runs the callback with a tx that delegates
  // back to top-level mock functions. Lets the service drive an atomic
  // approve flow without booting a real DB.
  const verification = {
    update: jest.fn(),
    findUniqueOrThrow: jest.fn(),
    // assertUploadsUnused: no other row holds the submitted keys.
    findFirst: jest.fn().mockResolvedValue(null),
  };
  const producerProfile = {
    updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    findFirst: jest.fn().mockResolvedValue(makeProducer()),
  };
  const talentProfile = {
    updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    findFirst: jest.fn().mockResolvedValue({ id: "t1" }),
    findUnique: jest.fn().mockResolvedValue({ id: "t1" }),
  };
  const diditVerification = { findUnique: jest.fn().mockResolvedValue(null) };
  // The per-user advisory lock (lockVerificationsOf).
  const $executeRaw = jest.fn().mockResolvedValue(1);
  const tx = {
    verification,
    producerProfile,
    talentProfile,
    diditVerification,
    $executeRaw,
  };
  const $transaction = jest.fn(
    async (fn: (tx: unknown) => Promise<unknown>, _options?: unknown) => {
      return fn(tx);
    },
  );
  return {
    verification,
    producerProfile,
    talentProfile,
    $executeRaw,
    $transaction,
    tx,
    diditVerification,
  };
}

function makeProducer(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: "p1",
    userId: "u1",
    entityType: "COMPANY",
    verified: false,
    verifiedAt: null,
    verificationExpiresAt: null,
    ...overrides,
  };
}

function makeProducerVerification() {
  return {
    assertMayFileInTx: jest.fn().mockResolvedValue(undefined),
    afterApprovalInTx: jest
      .fn()
      .mockResolvedValue({ action: "NONE", incomplete: false, renewal: false }),
    factsForUsers: jest.fn().mockResolvedValue(new Map()),
  };
}

function makeR2() {
  return {
    createPresignedPut: jest.fn().mockResolvedValue({
      key: "k",
      uploadUrl: "https://upload.example/k",
      // Present on the real return type. The service must NOT forward it.
      publicUrl: "https://cdn.example/k",
      expiresAt: new Date("2026-05-01T00:15:00Z"),
      headers: { "content-type": "image/jpeg" },
    }),
    createPresignedGet: jest.fn().mockResolvedValue("https://signed.example/k"),
    deleteObject: jest.fn().mockResolvedValue(undefined),
  };
}

function makeEvents() {
  return { emitAsync: jest.fn() };
}

function makeRow(overrides: Partial<Verification> = {}): Verification {
  return {
    id: "v1",
    userId: "u1",
    kind: "PORTFOLIO_URL",
    documentUrl: "https://imdb.com/name/nm0000001",
    documentKey: null,
    backKey: null,
    documentDeletedAt: null,
    referenceNumber: null,
    taxIdNumber: null,
    note: null,
    status: "PENDING",
    rejectionReason: null,
    reviewedAt: null,
    reviewedBy: null,
    expiresAt: null,
    createdAt: new Date("2026-05-01T00:00:00Z"),
    ...overrides,
  };
}

describe("VerificationService", () => {
  function make(options: { didit?: "disabled" | "sandbox" | "live" } = {}) {
    const repo = makeRepo();
    const prisma = makePrisma();
    const r2 = makeR2();
    const events = makeEvents();
    const producerVerification = makeProducerVerification();
    const svc = new VerificationService(
      repo as unknown as VerificationRepository,
      prisma as unknown as PrismaService,
      r2 as unknown as R2Service,
      events as unknown as EventEmitter2,
      producerVerification as unknown as ConstructorParameters<
        typeof VerificationService
      >[4],
      (options.didit
        ? { didit: { environment: options.didit } }
        : undefined) as unknown as ConstructorParameters<
        typeof VerificationService
      >[5],
    );
    return { svc, repo, prisma, r2, events, producerVerification };
  }

  describe("createDocUploadUrl", () => {
    it("keys the upload under the private identity prefix for this user", async () => {
      const { svc, r2 } = make();

      const view = await svc.createDocUploadUrl("u1", {
        contentType: "image/jpeg",
        sizeBytes: 1024,
      });

      const call = r2.createPresignedPut.mock.calls[0]?.[0] as { key: string };
      expect(call.key).toMatch(
        new RegExp(`^${VERIFICATION_DOC_KEY_PREFIX}/u1/[0-9A-Z]+\\.jpg$`),
      );
      expect(view.uploadUrl).toBe("https://upload.example/k");
    });

    it("NEVER returns a public URL for an identity document", async () => {
      // The single most important assertion in this file. R2 hands back a
      // publicUrl; forwarding it would mint a permanent unauthenticated link
      // to someone's national ID.
      const { svc } = make();

      const view = await svc.createDocUploadUrl("u1", {
        contentType: "image/jpeg",
        sizeBytes: 1024,
      });

      expect(view).not.toHaveProperty("publicUrl");
      expect(JSON.stringify(view)).not.toContain("cdn.example");
    });
  });

  describe("create", () => {
    it("creates a PENDING verification and returns the view", async () => {
      const { svc, repo } = make();
      repo.findPendingForUser.mockResolvedValue(null);
      repo.create.mockResolvedValue(makeRow());

      const view = await svc.create("u1", {
        kind: "PORTFOLIO_URL",
        documentUrl: "https://imdb.com/name/nm0000001",
      });

      expect(view.id).toBe("v1");
      expect(view.status).toBe("PENDING");
      expect(view.kind).toBe("PORTFOLIO_URL");
      expect(repo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          user: { connect: { id: "u1" } },
          kind: "PORTFOLIO_URL",
          documentUrl: "https://imdb.com/name/nm0000001",
          documentKey: null,
          note: null,
        }),
        expect.anything(),
      );
    });

    it("rejects when a talent already has a pending request", async () => {
      const { svc, repo, prisma } = make();
      repo.findPendingForUser.mockResolvedValue(makeRow());

      await expect(
        svc.create("u1", {
          kind: "NATIONAL_ID",
          documentKey: `${VERIFICATION_DOC_KEY_PREFIX}/u1/front.jpg`,
        }),
      ).rejects.toBeInstanceOf(VerificationPendingExistsError);
      expect(repo.findPendingForUser).toHaveBeenCalledWith("u1", prisma.tx);
      expect(repo.create).not.toHaveBeenCalled();
    });

    it("checks a producer's duplicates per requirement, under the user's lock", async () => {
      const { svc, repo, prisma, producerVerification } = make();
      producerVerification.assertMayFileInTx.mockRejectedValue(
        new VerificationPendingExistsError("pending"),
      );

      await expect(
        svc.create("u1", {
          kind: "PORTFOLIO_URL",
          documentUrl: "https://imdb.com/x",
        }),
      ).rejects.toBeInstanceOf(VerificationPendingExistsError);
      expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
      expect(producerVerification.assertMayFileInTx).toHaveBeenCalledWith(
        prisma.tx,
        "u1",
        expect.objectContaining({ id: "p1", entityType: "COMPANY" }),
        "PORTFOLIO_URL",
        expect.any(Date),
      );
      // The talent rule (one pending per user) is not a producer's rule.
      expect(repo.findPendingForUser).not.toHaveBeenCalled();
      expect(repo.create).not.toHaveBeenCalled();
    });

    it("maps a lost parallel-submit race (P2002) to VERIFICATION_PENDING_EXISTS", async () => {
      // QA 2026-11-02: parallel submits all passed findPendingForUser; the
      // partial unique index on (userId) WHERE PENDING admits one.
      const { svc, repo } = make();
      repo.findPendingForUser.mockResolvedValue(null);
      const { Prisma } = jest.requireActual("@prisma/client");
      repo.create.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError("dup", {
          code: "P2002",
          clientVersion: "5",
        }),
      );

      await expect(
        svc.create("u1", {
          kind: "PORTFOLIO_URL",
          documentUrl: "https://imdb.com/x",
        }),
      ).rejects.toBeInstanceOf(VerificationPendingExistsError);
    });

    it("stores a NATIONAL_ID as keys, never as a URL", async () => {
      const { svc, repo } = make();
      repo.findPendingForUser.mockResolvedValue(null);
      repo.create.mockResolvedValue(makeRow({ kind: "NATIONAL_ID" }));

      await svc.create("u1", {
        kind: "NATIONAL_ID",
        documentKey: `${VERIFICATION_DOC_KEY_PREFIX}/u1/front.jpg`,
        backKey: `${VERIFICATION_DOC_KEY_PREFIX}/u1/back.jpg`,
      });

      expect(repo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          documentUrl: null,
          documentKey: `${VERIFICATION_DOC_KEY_PREFIX}/u1/front.jpg`,
          backKey: `${VERIFICATION_DOC_KEY_PREFIX}/u1/back.jpg`,
        }),
        expect.anything(),
      );
    });

    it("refuses a document key under someone else's prefix", async () => {
      // Without this check a user could claim another user's uploaded ID as
      // their own and inherit whatever verification it earns.
      const { svc, repo } = make();
      repo.findPendingForUser.mockResolvedValue(null);

      await expect(
        svc.create("u1", {
          kind: "NATIONAL_ID",
          documentKey: `${VERIFICATION_DOC_KEY_PREFIX}/u2/front.jpg`,
        }),
      ).rejects.toBeInstanceOf(VerificationDocumentMismatchError);
      expect(repo.create).not.toHaveBeenCalled();
    });

    it("refuses an upload another verification row already holds", async () => {
      const { svc, repo, prisma } = make();
      repo.findPendingForUser.mockResolvedValue(null);
      prisma.verification.findFirst.mockResolvedValue({ id: "v0" });
      const front = `${VERIFICATION_DOC_KEY_PREFIX}/u1/front.jpg`;
      const back = `${VERIFICATION_DOC_KEY_PREFIX}/u1/back.jpg`;

      await expect(
        svc.create("u1", {
          kind: "NATIONAL_ID",
          documentKey: front,
          backKey: back,
        }),
      ).rejects.toMatchObject({
        code: "VALIDATION_FAILED",
        message: expect.stringContaining("already attached"),
      });
      expect(prisma.verification.findFirst).toHaveBeenCalledWith({
        where: {
          userId: "u1",
          OR: [
            { documentKey: { in: [front, back] } },
            { backKey: { in: [front, back] } },
          ],
        },
        select: { id: true },
      });
      expect(repo.create).not.toHaveBeenCalled();
    });

    it("refuses one upload as both sides", async () => {
      const { svc, repo } = make();
      repo.findPendingForUser.mockResolvedValue(null);
      const key = `${VERIFICATION_DOC_KEY_PREFIX}/u1/front.jpg`;

      await expect(
        svc.create("u1", {
          kind: "NATIONAL_ID",
          documentKey: key,
          backKey: key,
        }),
      ).rejects.toBeInstanceOf(ValidationError);
      expect(repo.create).not.toHaveBeenCalled();
    });

    it("refuses a talent kind from a user with no talent profile", async () => {
      const { svc, prisma, repo } = make();
      prisma.talentProfile.findFirst.mockResolvedValue(null);

      await expect(
        svc.create("u1", {
          kind: "NATIONAL_ID",
          documentKey: `${VERIFICATION_DOC_KEY_PREFIX}/u1/front.jpg`,
        }),
      ).rejects.toBeInstanceOf(VerificationKindNotAllowedError);
      expect(repo.create).not.toHaveBeenCalled();
    });

    it("refuses a producer kind from a user with no producer profile", async () => {
      const { svc, prisma, repo } = make();
      prisma.producerProfile.findFirst.mockResolvedValue(null);

      await expect(
        svc.create("u1", {
          kind: "FILM_SYNDICATE",
          documentKey: `${VERIFICATION_DOC_KEY_PREFIX}/u1/licence.pdf`,
        }),
      ).rejects.toBeInstanceOf(VerificationKindNotAllowedError);
      expect(repo.create).not.toHaveBeenCalled();
    });

    describe("producers (round 4 set 2)", () => {
      function asProducer(entityType: "COMPANY" | "INDIVIDUAL") {
        const deps = make();
        deps.prisma.talentProfile.findFirst.mockResolvedValue(null);
        deps.prisma.producerProfile.findFirst.mockResolvedValue(
          makeProducer({ entityType }),
        );
        deps.repo.create.mockImplementation(async (data) =>
          makeRow({
            kind: data.kind,
            documentUrl: null,
            documentKey: data.documentKey,
            backKey: data.backKey,
            taxIdNumber: data.taxIdNumber,
          }),
        );
        return deps;
      }

      it("stores a TAX_ID's tax number and returns it", async () => {
        const { svc, repo } = asProducer("COMPANY");
        const view = await svc.create("u1", {
          kind: "TAX_ID",
          documentKey: `${VERIFICATION_DOC_KEY_PREFIX}/u1/tax.pdf`,
          taxIdNumber: "123456789",
        });
        expect(repo.create).toHaveBeenCalledWith(
          expect.objectContaining({ kind: "TAX_ID", taxIdNumber: "123456789" }),
          expect.anything(),
        );
        expect(view.taxIdNumber).toBe("123456789");
      });

      it.each(["COMMERCIAL_REGISTRY", "TAX_ID", "REPRESENTATIVE_ID"] as const)(
        "refuses a company document (%s) from an individual producer",
        async (kind) => {
          const { svc, repo } = asProducer("INDIVIDUAL");
          await expect(
            svc.create("u1", {
              kind,
              documentKey: `${VERIFICATION_DOC_KEY_PREFIX}/u1/doc.pdf`,
              backKey:
                kind === "REPRESENTATIVE_ID"
                  ? `${VERIFICATION_DOC_KEY_PREFIX}/u1/back.pdf`
                  : undefined,
              taxIdNumber: kind === "TAX_ID" ? "123456789" : undefined,
            }),
          ).rejects.toBeInstanceOf(VerificationKindNotAllowedError);
          expect(repo.create).not.toHaveBeenCalled();
        },
      );

      it("tells an individual producer it verifies with a national ID only", async () => {
        const { svc } = asProducer("INDIVIDUAL");
        await expect(
          svc.create("u1", {
            kind: "COMMERCIAL_REGISTRY",
            documentKey: `${VERIFICATION_DOC_KEY_PREFIX}/u1/doc.pdf`,
          }),
        ).rejects.toMatchObject({
          code: "VERIFICATION_KIND_NOT_ALLOWED",
          message:
            "COMMERCIAL_REGISTRY is for company accounts. An individual producer verifies with NATIONAL_ID.",
        });
      });

      it.each(["NATIONAL_ID", "PASSPORT"] as const)(
        "refuses a personal ID (%s) from a company — it files REPRESENTATIVE_ID",
        async (kind) => {
          const { svc } = asProducer("COMPANY");
          await expect(
            svc.create("u1", {
              kind,
              documentKey: `${VERIFICATION_DOC_KEY_PREFIX}/u1/id.jpg`,
            }),
          ).rejects.toMatchObject({
            code: "VERIFICATION_KIND_NOT_ALLOWED",
            message: expect.stringContaining("REPRESENTATIVE_ID"),
          });
        },
      );

      it("lets an individual producer upload a passport (optional since 2026-12-17)", async () => {
        const { svc, repo } = asProducer("INDIVIDUAL");
        await svc.create("u1", {
          kind: "PASSPORT",
          documentKey: `${VERIFICATION_DOC_KEY_PREFIX}/u1/passport.jpg`,
        });
        expect(repo.create).toHaveBeenCalledTimes(1);
      });

      it("needs both sides of an individual producer's NATIONAL_ID", async () => {
        const { svc, repo } = asProducer("INDIVIDUAL");
        await expect(
          svc.create("u1", {
            kind: "NATIONAL_ID",
            documentKey: `${VERIFICATION_DOC_KEY_PREFIX}/u1/front.jpg`,
          }),
        ).rejects.toBeInstanceOf(ValidationError);
        expect(repo.create).not.toHaveBeenCalled();
      });

      it("keeps legacy kinds fileable for both entity types", async () => {
        for (const entityType of ["COMPANY", "INDIVIDUAL"] as const) {
          const { svc, repo } = asProducer(entityType);
          await svc.create("u1", {
            kind: "FILM_SYNDICATE",
            documentKey: `${VERIFICATION_DOC_KEY_PREFIX}/u1/licence.pdf`,
          });
          expect(repo.create).toHaveBeenCalledTimes(1);
        }
      });

      it("lets an individual producer upload its ID while Didit is in sandbox", async () => {
        const sandbox = make({ didit: "sandbox" });
        sandbox.prisma.talentProfile.findFirst.mockResolvedValue(null);
        sandbox.prisma.producerProfile.findFirst.mockResolvedValue(
          makeProducer({ entityType: "INDIVIDUAL" }),
        );
        sandbox.repo.create.mockResolvedValue(makeRow({ kind: "NATIONAL_ID" }));
        await sandbox.svc.create("u1", {
          kind: "NATIONAL_ID",
          documentKey: `${VERIFICATION_DOC_KEY_PREFIX}/u1/front.jpg`,
          backKey: `${VERIFICATION_DOC_KEY_PREFIX}/u1/back.jpg`,
        });
        expect(sandbox.repo.create).toHaveBeenCalledTimes(1);
        // ...while a talent still uses the camera in sandbox.
        const talent = make({ didit: "sandbox" });
        await expect(
          talent.svc.create("u1", {
            kind: "NATIONAL_ID",
            documentKey: `${VERIFICATION_DOC_KEY_PREFIX}/u1/front.jpg`,
          }),
        ).rejects.toThrow("Use camera identity verification");
      });

      it("sends an individual producer's ID to Didit while Didit is live, but not a company's documents", async () => {
        const individual = make({ didit: "live" });
        individual.prisma.talentProfile.findFirst.mockResolvedValue(null);
        individual.prisma.producerProfile.findFirst.mockResolvedValue(
          makeProducer({ entityType: "INDIVIDUAL" }),
        );
        await expect(
          individual.svc.create("u1", {
            kind: "NATIONAL_ID",
            documentKey: `${VERIFICATION_DOC_KEY_PREFIX}/u1/front.jpg`,
            backKey: `${VERIFICATION_DOC_KEY_PREFIX}/u1/back.jpg`,
          }),
        ).rejects.toThrow("Use camera identity verification");

        const company = make({ didit: "live" });
        company.prisma.talentProfile.findFirst.mockResolvedValue(null);
        company.repo.create.mockResolvedValue(
          makeRow({ kind: "REPRESENTATIVE_ID" }),
        );
        await company.svc.create("u1", {
          kind: "REPRESENTATIVE_ID",
          documentKey: `${VERIFICATION_DOC_KEY_PREFIX}/u1/front.jpg`,
          backKey: `${VERIFICATION_DOC_KEY_PREFIX}/u1/back.jpg`,
        });
        expect(company.repo.create).toHaveBeenCalledTimes(1);
        // A producer can still mint upload URLs with Didit on.
        company.prisma.talentProfile.findUnique.mockResolvedValue(null);
        await expect(
          company.svc.createDocUploadUrl("u1", {
            contentType: "application/pdf",
            sizeBytes: 1024,
          }),
        ).resolves.toHaveProperty("uploadUrl");
      });
    });
  });

  describe("approve", () => {
    it("flips status APPROVED, stamps reviewer + reviewedAt, and runs the producer's approval bookkeeping", async () => {
      const { svc, repo, prisma, producerVerification } = make();
      const pending = makeRow();
      repo.findById.mockResolvedValue(pending);
      prisma.verification.findUniqueOrThrow.mockResolvedValue({
        ...pending,
        status: "APPROVED" as const,
        reviewedBy: "admin1",
        reviewedAt: new Date(),
      });

      const view = await svc.approve("v1", "admin1");

      expect(view.status).toBe("APPROVED");
      // QA 2026-11-02: the owner view never carries the admin's id.
      expect(view.reviewedBy).toBeNull();
      expect(repo.decide).toHaveBeenCalledWith(
        "v1",
        expect.objectContaining({ status: "APPROVED", reviewedBy: "admin1" }),
        expect.anything(),
      );
      // Round 4 set 2: one approved document no longer verifies a producer
      // by itself; the bookkeeping grants the badge once the set is complete.
      expect(prisma.producerProfile.updateMany).not.toHaveBeenCalled();
      expect(producerVerification.afterApprovalInTx).toHaveBeenCalledWith(
        prisma.tx,
        "u1",
        "PORTFOLIO_URL",
        expect.any(Date),
      );
      expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
      // Waits behind a Didit call holding the lock without timing out.
      expect(prisma.$transaction).toHaveBeenCalledWith(
        expect.any(Function),
        VERIFICATION_LOCK_TX,
      );
      expect(VERIFICATION_LOCK_TX.timeout).toBeGreaterThan(8_000);
      // A producer approval must not touch the talent trust ladder.
      expect(prisma.talentProfile.updateMany).not.toHaveBeenCalled();
    });

    it("tells the producer when the approval leaves the verification incomplete", async () => {
      const { svc, repo, prisma, events, producerVerification } = make();
      repo.findById.mockResolvedValue(makeRow({ kind: "COMMERCIAL_REGISTRY" }));
      prisma.verification.findUniqueOrThrow.mockResolvedValue(
        makeRow({ kind: "COMMERCIAL_REGISTRY", status: "APPROVED" }),
      );
      producerVerification.afterApprovalInTx.mockResolvedValue({
        action: "NONE",
        incomplete: true,
      });

      await svc.approve("v1", "admin1");

      expect(events.emitAsync).toHaveBeenCalledWith(
        "verification.approved",
        expect.objectContaining({ filedAs: "PRODUCER", incomplete: true }),
      );
      expect(events.emitAsync.mock.calls[0][1]).not.toHaveProperty("renewal");
    });

    it("marks a document toward a renewal, so the notice says so", async () => {
      const { svc, repo, prisma, events, producerVerification } = make();
      repo.findById.mockResolvedValue(makeRow({ kind: "REPRESENTATIVE_ID" }));
      prisma.verification.findUniqueOrThrow.mockResolvedValue(
        makeRow({ kind: "REPRESENTATIVE_ID", status: "APPROVED" }),
      );
      producerVerification.afterApprovalInTx.mockResolvedValue({
        action: "NONE",
        incomplete: true,
        renewal: true,
      });

      await svc.approve("v1", "admin1");

      expect(events.emitAsync).toHaveBeenCalledWith(
        "verification.approved",
        expect.objectContaining({ incomplete: true, renewal: true }),
      );
    });

    it("treats an individual producer's NATIONAL_ID as a producer document", async () => {
      const { svc, repo, prisma, events, producerVerification } = make();
      prisma.talentProfile.findFirst.mockResolvedValue(null);
      const pending = makeRow({ kind: "NATIONAL_ID" });
      repo.findById.mockResolvedValue(pending);
      prisma.verification.findUniqueOrThrow.mockResolvedValue({
        ...pending,
        status: "APPROVED" as const,
      });

      await svc.approve("v1", "admin1");

      expect(prisma.talentProfile.updateMany).not.toHaveBeenCalled();
      expect(producerVerification.afterApprovalInTx).toHaveBeenCalledTimes(1);
      expect(events.emitAsync).toHaveBeenCalledWith(
        "verification.approved",
        expect.not.objectContaining({ incomplete: true }),
      );
      expect(events.emitAsync.mock.calls[0][1].filedAs).toBe("PRODUCER");
    });

    describe("Didit rows", () => {
      it("refuses a manual decision on a talent's Didit check", async () => {
        const { svc, repo, prisma } = make();
        repo.findById.mockResolvedValue(makeRow({ kind: "NATIONAL_ID" }));
        prisma.diditVerification.findUnique.mockResolvedValue({
          providerStatus: "Approved",
        });
        await expect(svc.approve("v1", "admin1")).rejects.toThrow(
          "Review this verification in Didit",
        );
        await expect(
          svc.reject("v1", "admin1", { reason: "No" }),
        ).rejects.toThrow("Review this verification in Didit");
      });

      it("approves an individual producer's Didit check only once Didit passed it; rejects any time", async () => {
        const { svc, repo, prisma } = make();
        prisma.talentProfile.findFirst.mockResolvedValue(null);
        const pending = makeRow({ kind: "NATIONAL_ID" });
        repo.findById.mockResolvedValue(pending);
        prisma.verification.findUniqueOrThrow.mockResolvedValue(pending);
        prisma.diditVerification.findUnique.mockResolvedValue({
          environment: "live",
          providerStatus: "In Review",
        });

        await expect(svc.approve("v1", "admin1")).rejects.toThrow(
          "Wait until Didit has passed this identity check",
        );
        await expect(
          svc.reject("v1", "admin1", { reason: "Not the account holder" }),
        ).resolves.toBeDefined();

        prisma.diditVerification.findUnique.mockResolvedValue({
          environment: "live",
          providerStatus: "Approved",
        });
        await expect(svc.approve("v1", "admin1")).resolves.toBeDefined();
      });

      it("never approves an individual producer on a sandbox Didit pass", async () => {
        const { svc, repo, prisma, producerVerification } = make();
        prisma.talentProfile.findFirst.mockResolvedValue(null);
        repo.findById.mockResolvedValue(makeRow({ kind: "NATIONAL_ID" }));
        prisma.diditVerification.findUnique.mockResolvedValue({
          environment: "sandbox",
          providerStatus: "Approved",
        });

        await expect(svc.approve("v1", "admin1")).rejects.toThrow(
          "ran in Didit's sandbox, which cannot verify a producer",
        );
        expect(repo.decide).not.toHaveBeenCalled();
        expect(producerVerification.afterApprovalInTx).not.toHaveBeenCalled();
        // The reviewer can still reject it.
        prisma.verification.findUniqueOrThrow.mockResolvedValue(
          makeRow({ kind: "NATIONAL_ID", status: "REJECTED" }),
        );
        await expect(
          svc.reject("v1", "admin1", { reason: "Upload your ID instead" }),
        ).resolves.toBeDefined();
      });

      // Follow-up #9: the admin tells these refusals apart by a stable code,
      // not by matching the message. Still 409, and the message is still the
      // title the admin shows, so the panel in production reads them as before.
      describe("refusal codes", () => {
        it("a sandbox check: VERIFICATION_DIDIT_SANDBOX (409)", async () => {
          const { svc, repo, prisma } = make();
          prisma.talentProfile.findFirst.mockResolvedValue(null);
          repo.findById.mockResolvedValue(makeRow({ kind: "NATIONAL_ID" }));
          prisma.diditVerification.findUnique.mockResolvedValue({
            environment: "sandbox",
            providerStatus: "Approved",
          });

          await expect(svc.approve("v1", "admin1")).rejects.toMatchObject({
            code: ErrorCodes.VERIFICATION_DIDIT_SANDBOX,
            status: 409,
            title:
              "This identity check ran in Didit's sandbox, which cannot verify a producer. Reject it so the producer can upload their ID instead.",
          });
        });

        it("a live check Didit has not passed: VERIFICATION_DIDIT_NOT_PASSED (409)", async () => {
          const { svc, repo, prisma } = make();
          prisma.talentProfile.findFirst.mockResolvedValue(null);
          repo.findById.mockResolvedValue(makeRow({ kind: "NATIONAL_ID" }));
          prisma.diditVerification.findUnique.mockResolvedValue({
            environment: "live",
            providerStatus: "In Review",
          });

          await expect(svc.approve("v1", "admin1")).rejects.toMatchObject({
            code: ErrorCodes.VERIFICATION_DIDIT_NOT_PASSED,
            status: 409,
            title:
              "Wait until Didit has passed this identity check before approving it. You can reject it at any time.",
          });
        });

        it("a talent's check, approve or reject: VERIFICATION_DIDIT_DECIDES (409)", async () => {
          const { svc, repo, prisma } = make();
          repo.findById.mockResolvedValue(makeRow({ kind: "NATIONAL_ID" }));
          prisma.diditVerification.findUnique.mockResolvedValue({
            environment: "live",
            providerStatus: "Approved",
          });
          const refusal = {
            code: ErrorCodes.VERIFICATION_DIDIT_DECIDES,
            status: 409,
            title:
              "Review this verification in Didit. Its signed result updates ON-SET automatically.",
          };

          await expect(svc.approve("v1", "admin1")).rejects.toMatchObject(
            refusal,
          );
          await expect(
            svc.reject("v1", "admin1", { reason: "No" }),
          ).rejects.toMatchObject(refusal);
          expect(repo.decide).not.toHaveBeenCalled();
        });
      });
    });

    it("stamps idVerifiedAt on the talent for an identity kind", async () => {
      const { svc, repo, prisma } = make();
      const pending = makeRow({ kind: "NATIONAL_ID" });
      repo.findById.mockResolvedValue(pending);
      prisma.verification.findUniqueOrThrow.mockResolvedValue({
        ...pending,
        status: "APPROVED" as const,
      });

      await svc.approve("v1", "admin1");

      expect(prisma.talentProfile.updateMany).toHaveBeenCalledWith({
        where: { userId: "u1", deletedAt: null },
        data: { idVerifiedAt: expect.any(Date) },
      });
      // ...and must not silently verify a producer profile as a side effect.
      expect(prisma.producerProfile.updateMany).not.toHaveBeenCalled();
    });

    it("leaves the producer bookkeeping alone for a talent", async () => {
      const { svc, repo, prisma, events, producerVerification } = make();
      const pending = makeRow({ kind: "PASSPORT" });
      repo.findById.mockResolvedValue(pending);
      prisma.verification.findUniqueOrThrow.mockResolvedValue({
        ...pending,
        status: "APPROVED" as const,
      });

      await svc.approve("v1", "admin1");

      expect(producerVerification.afterApprovalInTx).not.toHaveBeenCalled();
      expect(events.emitAsync.mock.calls[0][1].filedAs).toBe("TALENT");
    });

    it("records the reviewer-entered reference number", async () => {
      const { svc, repo, prisma } = make();
      repo.findById.mockResolvedValue(makeRow({ kind: "FILM_SYNDICATE" }));
      prisma.verification.findUniqueOrThrow.mockResolvedValue(
        makeRow({ status: "APPROVED", referenceNumber: "4471" }),
      );

      const view = await svc.approve("v1", "admin1", {
        referenceNumber: "4471",
      });

      expect(view.referenceNumber).toBe("4471");
      expect(repo.decide).toHaveBeenCalledWith(
        "v1",
        expect.objectContaining({ referenceNumber: "4471" }),
        expect.anything(),
      );
    });

    it.each(["NATIONAL_ID", "PASSPORT", "REPRESENTATIVE_ID"] as const)(
      "refuses a reference number on a personal ID (%s): it would be public",
      async (kind) => {
        const { svc, repo, events } = make();
        repo.findById.mockResolvedValue(makeRow({ kind }));

        await expect(
          svc.approve("v1", "admin1", { referenceNumber: "29001011234567" }),
        ).rejects.toMatchObject({
          code: "VALIDATION_FAILED",
          message: expect.stringContaining("personal ID"),
        });
        expect(repo.decide).not.toHaveBeenCalled();
        expect(events.emitAsync).not.toHaveBeenCalled();
      },
    );

    it("approves a personal ID without a reference number", async () => {
      const { svc, repo, prisma } = make();
      prisma.talentProfile.findFirst.mockResolvedValue(null);
      const pending = makeRow({ kind: "REPRESENTATIVE_ID" });
      repo.findById.mockResolvedValue(pending);
      prisma.verification.findUniqueOrThrow.mockResolvedValue({
        ...pending,
        status: "APPROVED" as const,
      });

      await svc.approve("v1", "admin1", {});

      expect(repo.decide).toHaveBeenCalledWith(
        "v1",
        expect.objectContaining({ referenceNumber: null }),
        expect.anything(),
      );
    });

    it("emits the approval event so the user is notified", async () => {
      const { svc, repo, prisma, events } = make();
      repo.findById.mockResolvedValue(makeRow());
      prisma.verification.findUniqueOrThrow.mockResolvedValue(
        makeRow({ status: "APPROVED" }),
      );

      await svc.approve("v1", "admin1");

      expect(events.emitAsync).toHaveBeenCalledWith(
        "verification.approved",
        expect.objectContaining({
          verificationId: "v1",
          recipientUserId: "u1",
        }),
      );
    });

    it("answers the admin with a legacy row's raw documentUrl", async () => {
      // Round 4 A3 nulls it in the owner view only; approve is admin-only.
      const { svc, repo, prisma } = make();
      const legacy = makeRow({
        kind: "FILM_SYNDICATE",
        documentUrl: "https://drive.example/licence-scan.pdf",
      });
      repo.findById.mockResolvedValue(legacy);
      prisma.verification.findUniqueOrThrow.mockResolvedValue({
        ...legacy,
        status: "APPROVED" as const,
      });

      const view = await svc.approve("v1", "admin1");

      expect(view.documentUrl).toBe("https://drive.example/licence-scan.pdf");
    });

    it("refuses to approve a non-pending verification", async () => {
      const { svc, repo } = make();
      repo.findById.mockResolvedValue(makeRow({ status: "APPROVED" }));

      await expect(svc.approve("v1", "admin1")).rejects.toBeInstanceOf(
        VerificationNotPendingError,
      );
    });

    it("the loser of a parallel decision gets 409 and emits nothing", async () => {
      const { svc, repo, prisma, events, producerVerification } = make();
      repo.findById.mockResolvedValue(makeRow());
      repo.decide.mockResolvedValue(false);

      await expect(svc.approve("v1", "admin1")).rejects.toBeInstanceOf(
        VerificationNotPendingError,
      );
      expect(prisma.producerProfile.updateMany).not.toHaveBeenCalled();
      expect(producerVerification.afterApprovalInTx).not.toHaveBeenCalled();
      expect(events.emitAsync).not.toHaveBeenCalled();
    });

    it("throws NotFoundError when the verification does not exist", async () => {
      const { svc, repo } = make();
      repo.findById.mockResolvedValue(null);

      await expect(svc.approve("vX", "admin1")).rejects.toBeInstanceOf(
        NotFoundError,
      );
    });
  });

  describe("reject", () => {
    it("flips status REJECTED with reviewer + reason", async () => {
      const { svc, repo, prisma } = make();
      repo.findById.mockResolvedValue(makeRow());
      prisma.verification.findUniqueOrThrow.mockResolvedValue(
        makeRow({
          status: "REJECTED",
          reviewedBy: "admin1",
          reviewedAt: new Date(),
          rejectionReason: "Document is illegible",
        }),
      );

      const view = await svc.reject("v1", "admin1", {
        reason: "Document is illegible",
      });

      expect(view.status).toBe("REJECTED");
      expect(view.rejectionReason).toBe("Document is illegible");
    });

    it("decides under the user's lock, in one transaction (round 4 set 2)", async () => {
      // An individual producer's Didit row can be rejected while Didit is
      // still deciding it; the reconcile takes the same lock.
      const { svc, repo, prisma } = make();
      prisma.talentProfile.findFirst.mockResolvedValue(null);
      repo.findById.mockResolvedValue(makeRow({ kind: "NATIONAL_ID" }));
      prisma.verification.findUniqueOrThrow.mockResolvedValue(
        makeRow({ kind: "NATIONAL_ID", status: "REJECTED" }),
      );

      await svc.reject("v1", "admin1", { reason: "Not the account holder" });

      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(prisma.$transaction).toHaveBeenCalledWith(
        expect.any(Function),
        VERIFICATION_LOCK_TX,
      );
      expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
      expect(repo.decide).toHaveBeenCalledWith(
        "v1",
        expect.objectContaining({ status: "REJECTED", reviewedBy: "admin1" }),
        prisma.tx,
      );
    });

    it("emits the rejection event carrying the reason", async () => {
      const { svc, repo, prisma, events } = make();
      repo.findById.mockResolvedValue(makeRow());
      prisma.verification.findUniqueOrThrow.mockResolvedValue(
        makeRow({ status: "REJECTED" }),
      );

      await svc.reject("v1", "admin1", { reason: "Blurry" });

      expect(events.emitAsync).toHaveBeenCalledWith(
        "verification.rejected",
        expect.objectContaining({ recipientUserId: "u1", reason: "Blurry" }),
      );
    });

    it("the loser of a parallel reject gets 409 and emits nothing", async () => {
      const { svc, repo, events } = make();
      repo.findById.mockResolvedValue(makeRow());
      repo.decide.mockResolvedValue(false);
      await expect(
        svc.reject("v1", "admin1", { reason: "Blurry" }),
      ).rejects.toBeInstanceOf(VerificationNotPendingError);
      expect(events.emitAsync).not.toHaveBeenCalled();
    });

    it("answers the admin with a legacy row's raw documentUrl", async () => {
      const { svc, repo, prisma } = make();
      const legacy = makeRow({
        kind: "COMMERCIAL_REGISTRY",
        documentUrl: "https://drive.example/registry-scan.pdf",
      });
      repo.findById.mockResolvedValue(legacy);
      prisma.verification.findUniqueOrThrow.mockResolvedValue({
        ...legacy,
        status: "REJECTED" as const,
        rejectionReason: "Illegible",
      });

      const view = await svc.reject("v1", "admin1", { reason: "Illegible" });

      expect(view.documentUrl).toBe("https://drive.example/registry-scan.pdf");
    });

    it("refuses to reject a non-pending verification", async () => {
      const { svc, repo } = make();
      repo.findById.mockResolvedValue(makeRow({ status: "APPROVED" }));

      await expect(
        svc.reject("v1", "admin1", { reason: "Should have been pending" }),
      ).rejects.toBeInstanceOf(VerificationNotPendingError);
    });
  });

  describe("readDocument", () => {
    it("mints a signed URL for the requested side", async () => {
      const { svc, repo, r2 } = make();
      repo.findById.mockResolvedValue(
        makeRow({ documentKey: "front.jpg", backKey: "back.jpg" }),
      );

      const view = await svc.readDocument("v1", "back");

      expect(r2.createPresignedGet).toHaveBeenCalledWith(
        expect.objectContaining({ key: "back.jpg" }),
      );
      expect(view.url).toBe("https://signed.example/k");
    });

    it("reports GONE once retention destroyed the document", async () => {
      const { svc, repo } = make();
      repo.findById.mockResolvedValue(
        makeRow({ documentKey: null, documentDeletedAt: new Date() }),
      );

      await expect(svc.readDocument("v1", "front")).rejects.toBeInstanceOf(
        VerificationDocumentGoneError,
      );
    });
  });

  describe("sweepDecidedDocuments", () => {
    it("deletes both sides and stamps documentDeletedAt", async () => {
      const { svc, repo, r2 } = make();
      repo.listDecidedWithDocuments.mockResolvedValue([
        makeRow({
          status: "APPROVED",
          documentKey: "front.jpg",
          backKey: "back.jpg",
        }),
      ]);

      const swept = await svc.sweepDecidedDocuments(
        new Date("2026-05-02T00:00:00Z"),
      );

      expect(swept).toBe(1);
      expect(r2.deleteObject).toHaveBeenCalledWith("front.jpg");
      expect(r2.deleteObject).toHaveBeenCalledWith("back.jpg");
      expect(repo.update).toHaveBeenCalledWith(
        "v1",
        expect.objectContaining({
          documentKey: null,
          backKey: null,
          documentDeletedAt: new Date("2026-05-02T00:00:00Z"),
        }),
      );
    });

    it("does NOT record a deletion that failed", async () => {
      // The Phase 5 lesson, restated: stamping documentDeletedAt also nulls
      // the keys, so recording an uncarried deletion strands the bytes in
      // storage forever with nothing left pointing at them to retry.
      const { svc, repo, r2 } = make();
      repo.listDecidedWithDocuments.mockResolvedValue([
        makeRow({ status: "APPROVED", documentKey: "front.jpg" }),
      ]);
      r2.deleteObject.mockRejectedValue(new Error("R2 unreachable"));

      const swept = await svc.sweepDecidedDocuments();

      expect(swept).toBe(0);
      expect(repo.update).not.toHaveBeenCalled();
    });

    it("bounds each tick so a backlog cannot turn one run unbounded", async () => {
      const { svc, repo } = make();

      await svc.sweepDecidedDocuments(new Date("2026-05-02T00:00:00Z"));

      expect(repo.listDecidedWithDocuments).toHaveBeenCalledWith(
        VERIFICATION_RETENTION_BATCH_LIMIT,
      );
    });

    it("leaves the row retryable when only ONE side fails to delete", async () => {
      const { svc, repo, r2 } = make();
      repo.listDecidedWithDocuments.mockResolvedValue([
        makeRow({
          status: "APPROVED",
          documentKey: "front.jpg",
          backKey: "back.jpg",
        }),
      ]);
      r2.deleteObject.mockImplementation(async (key: string) => {
        if (key === "back.jpg") throw new Error("R2 unreachable");
      });

      const swept = await svc.sweepDecidedDocuments();

      expect(swept).toBe(0);
      expect(repo.update).not.toHaveBeenCalled();
    });
  });

  describe("listForUser / listForAdmin", () => {
    it("returns the user list, latest-first", async () => {
      const { svc, repo } = make();
      repo.listForUser.mockResolvedValue([makeRow()]);
      const list = await svc.listForUser("u1");
      expect(list).toHaveLength(1);
      expect(list[0]?.id).toBe("v1");
    });

    it("never exposes a document key to the owner", async () => {
      const { svc, repo } = make();
      repo.listForUser.mockResolvedValue([
        makeRow({
          kind: "NATIONAL_ID",
          documentUrl: null,
          documentKey: "secret.jpg",
        }),
      ]);

      const list = await svc.listForUser("u1");

      expect(JSON.stringify(list)).not.toContain("secret.jpg");
      expect(list[0]?.hasDocument).toBe(true);
    });

    it("passes the status filter through to the repo", async () => {
      const { svc, repo } = make();
      repo.list.mockResolvedValue([]);
      await svc.listForAdmin({ status: "PENDING" });
      expect(repo.list).toHaveBeenCalledWith({ status: "PENDING" });
    });

    it("admin list carries who filed it (the queue is useless as anonymous documents)", async () => {
      const { svc, repo } = make();
      repo.list.mockResolvedValue([
        {
          ...makeRow({ kind: "NATIONAL_ID", documentKey: "k.jpg" }),
          user: {
            id: "u1",
            role: "TALENT",
            fullName: "Sara Test",
            phone: "+201000000010",
            talentProfile: {
              id: "t1",
              displayName: "Sara",
              dob: new Date("1995-05-05T00:00:00Z"),
              mediaAssets: [{ url: "https://cdn/p.jpg", thumbUrl: null }],
            },
            producerProfile: null,
          },
          reviewedBy: "admin1",
        },
      ]);
      repo.reviewers.mockResolvedValue(
        new Map([
          [
            "admin1",
            { userId: "admin1", email: "a@onset.dev", fullName: null },
          ],
        ]),
      );

      const [item] = await svc.listForAdmin({ status: "PENDING" });

      expect(item?.applicant).toEqual({
        userId: "u1",
        role: "TALENT",
        fullName: "Sara Test",
        phone: "+201000000010",
      });
      expect(item).not.toHaveProperty("documentKey");
      // QA 2026-11-02: who the document should match, and who decided.
      expect(item?.profile).toEqual({
        kind: "TALENT",
        id: "t1",
        displayName: "Sara",
        photoUrl: "https://cdn/p.jpg",
        dob: "1995-05-05",
        // Round 4 set 2: producer-only fields.
        entityType: null,
        verificationSummary: null,
        // Round 4 set 3: producer-only fields.
        accountGroup: null,
        accountTypeKey: null,
        contactName: null,
        jobTitle: null,
      });
      expect(item?.reviewer).toEqual({
        userId: "admin1",
        email: "a@onset.dev",
        fullName: null,
      });
      expect(item?.reviewedBy).toBe("admin1");
    });

    it("admin list carries a producer's whole case (round 4 set 2)", async () => {
      const { svc, repo, producerVerification } = make();
      repo.list.mockResolvedValue([
        {
          ...makeRow({ kind: "TAX_ID", documentKey: "k.pdf" }),
          diditSession: null,
          user: {
            id: "u1",
            role: "PRODUCER",
            fullName: "Mona",
            phone: null,
            talentProfile: null,
            producerProfile: {
              id: "p1",
              companyName: "Nile Films",
              logoUrl: null,
              entityType: "COMPANY",
            },
          },
        },
      ]);
      const summary = {
        state: "PENDING",
        approvedAt: null,
        expiresAt: null,
        missingKinds: [],
      };
      producerVerification.factsForUsers.mockResolvedValue(
        new Map([["u1", { producerId: "p1", entityType: "COMPANY", summary }]]),
      );

      const [item] = await svc.listForAdmin({ status: "PENDING" });

      expect(producerVerification.factsForUsers).toHaveBeenCalledWith(["u1"]);
      expect(item?.profile).toMatchObject({
        kind: "PRODUCER",
        entityType: "COMPANY",
        verificationSummary: summary,
      });
    });

    it("the owner list never carries the reviewing admin's id", async () => {
      const { svc, repo } = make();
      repo.listForUser.mockResolvedValue([
        makeRow({ status: "APPROVED", reviewedBy: "admin1" }),
      ]);
      const [mine] = await svc.listForUser("u1");
      expect(mine?.reviewedBy).toBeNull();
    });
  });
});
