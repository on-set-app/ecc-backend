import type { DiditVerification, Verification } from "@prisma/client";

import { VerificationView } from "@shared";

import {
  toAdminVerificationView,
  toReviewerVerificationView,
  toVerificationView,
  type VerificationWithApplicant,
} from "./verification.mapper";

// =============================================================================
// Owner-facing VerificationView — round 4 set 1 contract (A3).
// -----------------------------------------------------------------------------
// GET /v1/verifications/me must give the app, per check: id, kind, status, a
// submitted timestamp (`createdAt`), a decided timestamp when there is one
// (`reviewedAt`) and `rejectionReason` (null unless rejected). It must never
// carry a document key, a Didit session link/token, or who reviewed it.
// =============================================================================

function makeRow(overrides: Partial<Verification> = {}): Verification {
  return {
    id: "v1",
    userId: "u1",
    kind: "NATIONAL_ID",
    documentUrl: null,
    documentKey: "private/identity/u1/front.jpg",
    backKey: "private/identity/u1/back.jpg",
    documentDeletedAt: null,
    referenceNumber: null,
    note: null,
    status: "PENDING",
    rejectionReason: null,
    reviewedAt: null,
    reviewedBy: null,
    expiresAt: null,
    createdAt: new Date("2026-12-01T09:00:00Z"),
    ...overrides,
  };
}

function makeDiditSession(
  overrides: Partial<DiditVerification> = {},
): DiditVerification {
  return {
    id: "d1",
    verificationId: "v1",
    sessionId: "6f1c1a52-2f0e-4d47-9d43-8a1c1c1c1c1c",
    environment: "live",
    workflowId: "wf-1",
    language: "ar",
    sessionUrl:
      "https://verify.didit.me/ar/session/6f1c1a52-2f0e-4d47-9d43-8a1c1c1c1c1c",
    linkExpiresAt: new Date("2026-12-02T09:00:00Z"),
    providerStatus: "In Review",
    syncedAt: new Date("2026-12-01T09:05:00Z"),
    createdAt: new Date("2026-12-01T09:00:00Z"),
    ...overrides,
  };
}

describe("toVerificationView (owner view, A3 contract)", () => {
  it("matches the shared VerificationView schema exactly — no extra fields", () => {
    const view = toVerificationView(makeRow());

    expect(() => VerificationView.strict().parse(view)).not.toThrow();
    expect(Object.keys(view).sort()).toEqual(
      Object.keys(VerificationView.shape).sort(),
    );
  });

  it("exposes id, kind, status, submitted and decided timestamps and the reason", () => {
    const view = toVerificationView(
      makeRow({
        kind: "FILM_SYNDICATE",
        status: "REJECTED",
        createdAt: new Date("2026-12-01T09:00:00Z"),
        reviewedAt: new Date("2026-12-03T14:30:00Z"),
        rejectionReason: "The licence has expired.",
      }),
    );

    expect(view).toMatchObject({
      id: "v1",
      kind: "FILM_SYNDICATE",
      status: "REJECTED",
      // Submitted timestamp.
      createdAt: "2026-12-01T09:00:00.000Z",
      // Reviewed / decided timestamp.
      reviewedAt: "2026-12-03T14:30:00.000Z",
      rejectionReason: "The licence has expired.",
    });
  });

  it("has no decided timestamp while the check is still in review", () => {
    const view = toVerificationView(makeRow({ status: "PENDING" }));

    expect(view.reviewedAt).toBeNull();
    expect(view.rejectionReason).toBeNull();
  });

  it.each(["PENDING", "APPROVED", "EXPIRED"] as const)(
    "rejectionReason is null for a %s check even if a stale reason is stored",
    (status) => {
      const view = toVerificationView(
        makeRow({
          status,
          reviewedAt: status === "PENDING" ? null : new Date(),
          rejectionReason: "Duplicate submission",
        }),
      );

      expect(view.rejectionReason).toBeNull();
    },
  );

  it("never carries a document key, a Didit session link/token or the reviewer", () => {
    const row = makeRow({
      status: "REJECTED",
      reviewedAt: new Date("2026-12-03T14:30:00Z"),
      reviewedBy: "admin-user-id-123",
      rejectionReason: "Blurry",
    });
    const session = makeDiditSession();

    const view = toVerificationView({ ...row, diditSession: session });
    const wire = JSON.stringify(view);

    for (const field of [
      "documentKey",
      "backKey",
      "sessionId",
      "sessionUrl",
      "sessionToken",
      "workflowId",
      "reviewer",
      "userId",
    ]) {
      expect(view).not.toHaveProperty(field);
    }
    expect(view.reviewedBy).toBeNull();
    expect(wire).not.toContain("private/identity");
    expect(wire).not.toContain(session.sessionId!);
    expect(wire).not.toContain("verify.didit.me");
    expect(wire).not.toContain("admin-user-id-123");
    // A stored scan is reported as a boolean, never as a locator.
    expect(view.hasDocument).toBe(true);
    expect(view.documentUrl).toBeNull();
  });

  it("surfaces Didit identity state through the same row", () => {
    const view = toVerificationView({
      ...makeRow({ documentKey: null, backKey: null }),
      diditSession: makeDiditSession({ providerStatus: "In Review" }),
    });

    expect(view).toMatchObject({
      kind: "NATIONAL_ID",
      status: "PENDING",
      provider: "DIDIT",
      providerEnvironment: "live",
      providerStatus: "In Review",
      hasDocument: false,
    });
  });
});

describe("documentUrl (round 4 A3: never expose document URLs to the owner)", () => {
  function withApplicant(row: Verification): VerificationWithApplicant {
    return {
      ...row,
      diditSession: null,
      user: {
        id: row.userId,
        role: "PRODUCER",
        fullName: "Legacy Producer",
        phone: null,
        talentProfile: null,
        producerProfile: {
          id: "p1",
          companyName: "Legacy Studio",
          logoUrl: null,
        },
      },
    };
  }

  it.each(["FILM_SYNDICATE", "COMMERCIAL_REGISTRY"] as const)(
    "a legacy %s row's pasted URL is null in the owner view, raw in the admin view",
    (kind) => {
      // Pre-Phase-6 producer rows: a document kind carrying a pasted link
      // that may point straight at a scan of the licence or registry.
      const row = makeRow({
        kind,
        documentKey: null,
        backKey: null,
        documentUrl: "https://drive.example/licence-scan.pdf",
      });

      const owner = toVerificationView(row);
      const admin = toAdminVerificationView(withApplicant(row));

      expect(owner.documentUrl).toBeNull();
      expect(JSON.stringify(owner)).not.toContain("licence-scan.pdf");
      // Reviewers still need the legacy link to judge the row.
      expect(admin.documentUrl).toBe("https://drive.example/licence-scan.pdf");
      // Other admin-only surfaces (user detail, approve/reject responses).
      expect(toReviewerVerificationView(row).documentUrl).toBe(
        "https://drive.example/licence-scan.pdf",
      );
    },
  );

  it.each(["PORTFOLIO_URL", "REFERENCE"] as const)(
    "a %s row keeps its link in both views",
    (kind) => {
      const row = makeRow({
        kind,
        documentKey: null,
        backKey: null,
        documentUrl: "https://imdb.com/name/nm0000001",
      });

      expect(toVerificationView(row).documentUrl).toBe(
        "https://imdb.com/name/nm0000001",
      );
      expect(toAdminVerificationView(withApplicant(row)).documentUrl).toBe(
        "https://imdb.com/name/nm0000001",
      );
    },
  );
});
