import type { Verification } from "@prisma/client";
import type { EventEmitter2 } from "@nestjs/event-emitter";

import { VERIFICATION_DOC_KEY_PREFIX } from "@shared";

import { NotFoundError } from "../../common/errors/app-error";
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
  const verification = { update: jest.fn(), findUniqueOrThrow: jest.fn() };
  const producerProfile = {
    updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    // The kind assertion reads this outside the transaction.
    findFirst: jest.fn().mockResolvedValue({ id: "p1" }),
  };
  const talentProfile = {
    updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    findFirst: jest.fn().mockResolvedValue({ id: "t1" }),
  };
  const $transaction = jest.fn(
    async (fn: (tx: unknown) => Promise<unknown>) => {
      return fn({ verification, producerProfile, talentProfile });
    },
  );
  return {
    verification,
    producerProfile,
    talentProfile,
    $transaction,
    diditVerification: { findUnique: jest.fn().mockResolvedValue(null) },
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
  function make() {
    const repo = makeRepo();
    const prisma = makePrisma();
    const r2 = makeR2();
    const events = makeEvents();
    const svc = new VerificationService(
      repo as unknown as VerificationRepository,
      prisma as unknown as PrismaService,
      r2 as unknown as R2Service,
      events as unknown as EventEmitter2,
    );
    return { svc, repo, prisma, r2, events };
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
      );
    });

    it("rejects when a pending request already exists for the user", async () => {
      const { svc, repo } = make();
      repo.findPendingForUser.mockResolvedValue(makeRow());

      await expect(
        svc.create("u1", {
          kind: "PORTFOLIO_URL",
          documentUrl: "https://imdb.com/x",
        }),
      ).rejects.toBeInstanceOf(VerificationPendingExistsError);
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
  });

  describe("approve", () => {
    it("flips status APPROVED, stamps reviewer + reviewedAt, and verifies the producer", async () => {
      const { svc, repo, prisma } = make();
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
      expect(prisma.producerProfile.updateMany).toHaveBeenCalledWith({
        where: { userId: "u1", deletedAt: null },
        data: { verified: true },
      });
      // A producer approval must not touch the talent trust ladder.
      expect(prisma.talentProfile.updateMany).not.toHaveBeenCalled();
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
      const { svc, repo, prisma, events } = make();
      repo.findById.mockResolvedValue(makeRow());
      repo.decide.mockResolvedValue(false);

      await expect(svc.approve("v1", "admin1")).rejects.toBeInstanceOf(
        VerificationNotPendingError,
      );
      expect(prisma.producerProfile.updateMany).not.toHaveBeenCalled();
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
      });
      expect(item?.reviewer).toEqual({
        userId: "admin1",
        email: "a@onset.dev",
        fullName: null,
      });
      expect(item?.reviewedBy).toBe("admin1");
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
