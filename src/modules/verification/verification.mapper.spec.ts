import type { DiditVerification, Verification } from "@prisma/client";

import {
  AdminVerificationProfile,
  AdminVerificationView,
  VerificationView,
} from "@shared";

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
    taxIdNumber: null,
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
          entityType: "COMPANY",
          companyType: "studio",
          accountGroup: "PRODUCTION_COMPANY",
          accountTypeKey: "MEDIA_PRODUCTION_HOUSE",
          contactName: null,
          jobTitle: null,
          deletedAt: null,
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

function producerRow(
  account: Partial<
    NonNullable<VerificationWithApplicant["user"]["producerProfile"]>
  > = {},
): VerificationWithApplicant {
  return {
    ...makeRow({ kind: "COMMERCIAL_REGISTRY", backKey: null }),
    diditSession: null,
    user: {
      id: "u1",
      role: "PRODUCER",
      fullName: "Producer",
      phone: null,
      talentProfile: null,
      producerProfile: {
        id: "p1",
        companyName: "Studio",
        logoUrl: null,
        entityType: "COMPANY",
        companyType: "agency",
        accountGroup: "AGENCY",
        accountTypeKey: "ADVERTISING_AGENCY",
        contactName: "Mona Adel",
        jobTitle: "Managing director",
        deletedAt: null,
        ...account,
      },
    },
  };
}

describe("round 4 set 2: taxIdNumber and the producer's case", () => {
  it("shows the tax number on a TAX_ID row and nowhere else", () => {
    const tax = makeRow({
      kind: "TAX_ID",
      backKey: null,
      taxIdNumber: "123456789",
    });
    expect(toVerificationView(tax).taxIdNumber).toBe("123456789");
    expect(VerificationView.parse(toVerificationView(tax))).toBeTruthy();
    // A stray value on another kind (written outside the API) stays hidden.
    expect(
      toVerificationView(makeRow({ taxIdNumber: "123456789" })).taxIdNumber,
    ).toBeNull();
  });

  it("carries entityType and the case summary on a producer applicant", () => {
    const summary = {
      state: "PENDING" as const,
      approvedAt: null,
      expiresAt: null,
      missingKinds: ["TAX_ID" as const],
    };
    const view = toAdminVerificationView(
      producerRow(),
      new Map(),
      new Map([["u1", { entityType: "COMPANY" as const, summary }]]),
    );
    expect(view.profile).toMatchObject({
      kind: "PRODUCER",
      entityType: "COMPANY",
      verificationSummary: summary,
    });
  });

  it("leaves the summary null when it was not looked up", () => {
    expect(toAdminVerificationView(producerRow()).profile).toMatchObject({
      entityType: "COMPANY",
      verificationSummary: null,
    });
  });
});

describe("round 4 set 3: who the documents should match", () => {
  it("shows the producer's group, type and contact person to the reviewer", () => {
    expect(toAdminVerificationView(producerRow()).profile).toMatchObject({
      accountGroup: "AGENCY",
      accountTypeKey: "ADVERTISING_AGENCY",
      contactName: "Mona Adel",
      jobTitle: "Managing director",
    });
  });

  it("derives group and type for a row an older revision wrote", () => {
    const profile = toAdminVerificationView(
      producerRow({
        companyType: "freelance",
        entityType: "INDIVIDUAL",
        accountGroup: null,
        accountTypeKey: null,
        contactName: null,
        jobTitle: null,
      }),
    ).profile;
    expect(profile).toMatchObject({
      accountGroup: "INDEPENDENT",
      accountTypeKey: "PRODUCER",
      contactName: null,
    });
  });
});

// =============================================================================
// Follow-up #9 (round 4 set 3, admin PR #5's backend asks).
// =============================================================================

function talentProfileOf(
  overrides: Partial<
    NonNullable<VerificationWithApplicant["user"]["talentProfile"]>
  > = {},
): NonNullable<VerificationWithApplicant["user"]["talentProfile"]> {
  return {
    id: "t1",
    displayName: "Talent",
    dob: new Date("1995-04-02T00:00:00Z"),
    mediaAssets: [],
    deletedAt: null,
    guardianSetupAt: null,
    guardianName: null,
    ...overrides,
  };
}

describe("UX phase B7: a guardian's ID in the admin queue", () => {
  const SETUP = new Date("2026-12-21T10:00:00Z");

  // A talent's own filing: the producer fixture without a producer profile.
  const talentFiling = (
    talent: ReturnType<typeof talentProfileOf>,
  ): VerificationWithApplicant => {
    const row = producerRow({ deletedAt: new Date("2026-11-01T00:00:00Z") });
    return {
      ...row,
      kind: "NATIONAL_ID",
      user: { ...row.user, role: "TALENT", talentProfile: talent },
    };
  };

  it("flags a guardian-managed profile and names the guardian", () => {
    const profile = toAdminVerificationView(
      talentFiling(
        talentProfileOf({
          guardianSetupAt: SETUP,
          guardianName: "Guardian Name",
        }),
      ),
    ).profile;
    expect(profile).toMatchObject({
      kind: "TALENT",
      guardianManaged: true,
      guardianName: "Guardian Name",
    });
    expect(() =>
      AdminVerificationProfile.strict().parse(profile),
    ).not.toThrow();
  });

  it("leaves both keys out for any other talent", () => {
    const profile = toAdminVerificationView(
      talentFiling(talentProfileOf()),
    ).profile;
    expect(profile).not.toHaveProperty("guardianManaged");
    expect(profile).not.toHaveProperty("guardianName");
  });
});

describe("follow-up #9: hasBackDocument on the admin view", () => {
  it("is true while the stored back side still exists", () => {
    const view = toAdminVerificationView({
      ...producerRow(),
      ...makeRow({ kind: "REPRESENTATIVE_ID" }),
    });
    expect(view.hasBackDocument).toBe(true);
    expect(() => AdminVerificationView.strict().parse(view)).not.toThrow();
  });

  it("is false on a two-sided kind filed with the front only", () => {
    // NATIONAL_ID may carry a back side; this one did not.
    const view = toAdminVerificationView({
      ...producerRow(),
      ...makeRow({ kind: "NATIONAL_ID", backKey: null }),
    });
    expect(view.hasDocument).toBe(true);
    expect(view.hasBackDocument).toBe(false);
  });

  it("is false once retention destroyed the scans", () => {
    const view = toAdminVerificationView({
      ...producerRow(),
      ...makeRow({
        kind: "REPRESENTATIVE_ID",
        status: "APPROVED",
        // Retention stamps documentDeletedAt; a key left behind still reads
        // as gone, the same rule as hasDocument.
        documentDeletedAt: new Date("2026-12-02T00:00:00Z"),
      }),
    });
    expect(view.hasDocument).toBe(false);
    expect(view.hasBackDocument).toBe(false);
  });

  it("stays off the owner view: the app has no use for it", () => {
    const owner = toVerificationView(makeRow({ kind: "REPRESENTATIVE_ID" }));
    expect(owner).not.toHaveProperty("hasBackDocument");
  });
});

describe("follow-up #9: the admin profile kind ignores soft-deleted profiles", () => {
  // The backend decides who filed an identity row (filedAsOf) from profiles
  // with deletedAt null; the admin reads profile.kind as that answer. The two
  // must agree, or the panel offers buttons the API refuses.
  it("a deleted talent profile beside a live producer one reads as PRODUCER", () => {
    const row = producerRow();
    const view = toAdminVerificationView({
      ...row,
      user: {
        ...row.user,
        talentProfile: talentProfileOf({
          deletedAt: new Date("2026-11-01T00:00:00Z"),
        }),
      },
    });
    expect(view.profile).toMatchObject({ kind: "PRODUCER", id: "p1" });
  });

  it("a live talent profile still wins over a live producer one", () => {
    const row = producerRow();
    const view = toAdminVerificationView({
      ...row,
      user: { ...row.user, talentProfile: talentProfileOf() },
    });
    expect(view.profile).toMatchObject({ kind: "TALENT", id: "t1" });
  });

  it("no profile when every profile on the account is deleted", () => {
    const row = producerRow({ deletedAt: new Date("2026-11-01T00:00:00Z") });
    expect(toAdminVerificationView(row).profile).toBeNull();
    expect(
      toAdminVerificationView({
        ...row,
        user: {
          ...row.user,
          talentProfile: talentProfileOf({
            deletedAt: new Date("2026-11-01T00:00:00Z"),
          }),
        },
      }).profile,
    ).toBeNull();
  });
});
