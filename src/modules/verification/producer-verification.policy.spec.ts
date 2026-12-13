import {
  PRODUCER_OPTIONAL_KINDS,
  PRODUCER_REQUIRED_KINDS,
  PRODUCER_VERIFICATION_SET_WINDOW_DAYS,
  producerKindsFor,
  producerRequirementOf,
  VERIFICATION_PRODUCER_LEGACY_KINDS,
} from "@shared";

import {
  addMonthsUtc,
  approvalEndFor,
  countsTowardGrant,
  coversEntityType,
  daysUntil,
  decideRecompute,
  isApprovalLive,
  isCurrentApproval,
  isPartialApproval,
  isRecentApproval,
  isRenewalOpen,
  isStandingApproval,
  renewalOpensAt,
  requirementStatus,
  staleApprovalSince,
  summarize,
  type PolicyProfile,
  type PolicyRow,
} from "./producer-verification.policy";

// =============================================================================
// Round 4 set 2 — the producer business verification rules, without a DB.
// =============================================================================

const NOW = new Date("2026-12-12T10:00:00.000Z");
const days = (n: number): Date => new Date(NOW.getTime() + n * 86_400_000);

function profile(overrides: Partial<PolicyProfile> = {}): PolicyProfile {
  return {
    entityType: "COMPANY",
    verified: false,
    verifiedAt: null,
    verificationExpiresAt: null,
    verifiedEntityType: null,
    ...overrides,
  };
}

let seq = 0;
/** Decided when filed unless `reviewedAt` says otherwise; PENDING undecided. */
function row(
  kind: string,
  status: PolicyRow["status"],
  createdAt: Date = days(-1),
  reviewedAt: Date | null = status === "PENDING" ? null : createdAt,
): PolicyRow {
  seq += 1;
  return {
    id: `v${String(seq).padStart(3, "0")}`,
    kind,
    status,
    createdAt,
    reviewedAt,
  };
}

const companySet = (status: PolicyRow["status"], at?: Date): PolicyRow[] => [
  row("COMMERCIAL_REGISTRY", status, at),
  row("TAX_ID", status, at),
  row("REPRESENTATIVE_ID", status, at),
];

/**
 * Approved (as a COMPANY unless `verifiedEntityType` says otherwise) a
 * year-minus-`left` days ago, expiring `left` days from NOW.
 */
function approved(left: number, overrides: Partial<PolicyProfile> = {}) {
  const verificationExpiresAt = days(left);
  return profile({
    verified: true,
    verifiedAt: addMonthsUtc(verificationExpiresAt, -12),
    verificationExpiresAt,
    verifiedEntityType: "COMPANY",
    ...overrides,
  });
}

describe("requirement maps", () => {
  it("asks a company for the registry, the tax card and the representative's ID", () => {
    expect(PRODUCER_REQUIRED_KINDS.COMPANY).toEqual([
      ["COMMERCIAL_REGISTRY"],
      ["TAX_ID"],
      ["REPRESENTATIVE_ID"],
    ]);
    expect(PRODUCER_OPTIONAL_KINDS.COMPANY).toEqual([
      "BUSINESS_LICENSE",
      "AGENCY_CREDENTIALS",
    ]);
  });

  it("asks an individual for one personal ID", () => {
    expect(PRODUCER_REQUIRED_KINDS.INDIVIDUAL).toEqual([
      ["NATIONAL_ID", "PASSPORT"],
    ]);
    expect(PRODUCER_OPTIONAL_KINDS.INDIVIDUAL).toEqual([]);
    expect(producerRequirementOf("INDIVIDUAL", "PASSPORT")).toEqual([
      "NATIONAL_ID",
      "PASSPORT",
    ]);
    expect(
      producerRequirementOf("COMPANY", "BUSINESS_LICENSE"),
    ).toBeUndefined();
  });

  it("keeps the legacy kinds fileable for both", () => {
    for (const entityType of ["COMPANY", "INDIVIDUAL"] as const) {
      for (const legacy of VERIFICATION_PRODUCER_LEGACY_KINDS) {
        expect(producerKindsFor(entityType)).toContain(legacy);
      }
    }
    expect(producerKindsFor("COMPANY")).not.toContain("NATIONAL_ID");
    expect(producerKindsFor("INDIVIDUAL")).not.toContain("TAX_ID");
  });
});

describe("dates", () => {
  it("adds 12 months like Postgres (29 Feb → 28 Feb)", () => {
    expect(addMonthsUtc(new Date("2028-02-29T12:00:00Z"), 12)).toEqual(
      new Date("2029-02-28T12:00:00Z"),
    );
    expect(approvalEndFor(NOW)).toEqual(new Date("2027-12-12T10:00:00.000Z"));
    expect(addMonthsUtc(new Date("2026-01-31T00:00:00Z"), 1)).toEqual(
      new Date("2026-02-28T00:00:00Z"),
    );
  });

  it("opens renewal 30 days before the end", () => {
    expect(isRenewalOpen(approved(31), NOW)).toBe(false);
    expect(isRenewalOpen(approved(30), NOW)).toBe(true);
    expect(isRenewalOpen(approved(-5), NOW)).toBe(true);
    expect(isRenewalOpen(profile(), NOW)).toBe(false);
    expect(renewalOpensAt(approved(40))).toEqual(days(10));
    expect(renewalOpensAt(profile())).toBeNull();
  });

  it("counts days left rounding up", () => {
    expect(daysUntil(days(29.5), NOW)).toBe(30);
    expect(daysUntil(days(7), NOW)).toBe(7);
    expect(daysUntil(days(-1), NOW)).toBe(0);
  });

  it("is live until the end instant, from the clock rather than the cron", () => {
    expect(isApprovalLive(approved(1), NOW)).toBe(true);
    expect(isApprovalLive(approved(0), NOW)).toBe(false);
    // Rows written outside the app (fixtures) with no end date.
    expect(isApprovalLive(profile({ verified: true }), NOW)).toBe(true);
    expect(isApprovalLive(profile(), NOW)).toBe(false);
  });
});

describe("summarize", () => {
  it("NOT_SUBMITTED with every kind missing for a new company", () => {
    expect(summarize(profile(), [], NOW)).toEqual({
      state: "NOT_SUBMITTED",
      approvedAt: null,
      expiresAt: null,
      missingKinds: ["COMMERCIAL_REGISTRY", "TAX_ID", "REPRESENTATIVE_ID"],
    });
  });

  it("lists both personal IDs for a new individual", () => {
    expect(
      summarize(profile({ entityType: "INDIVIDUAL" }), [], NOW).missingKinds,
    ).toEqual(["NATIONAL_ID", "PASSPORT"]);
  });

  it("NOT_SUBMITTED while some documents are filed and others missing", () => {
    const s = summarize(
      profile(),
      [row("COMMERCIAL_REGISTRY", "PENDING"), row("TAX_ID", "APPROVED")],
      NOW,
    );
    expect(s.state).toBe("NOT_SUBMITTED");
    expect(s.missingKinds).toEqual(["REPRESENTATIVE_ID"]);
  });

  it("PENDING once everything required is filed", () => {
    const s = summarize(
      profile(),
      [
        row("COMMERCIAL_REGISTRY", "APPROVED"),
        row("TAX_ID", "PENDING"),
        row("REPRESENTATIVE_ID", "PENDING"),
      ],
      NOW,
    );
    expect(s).toEqual({
      state: "PENDING",
      approvedAt: null,
      expiresAt: null,
      missingKinds: [],
    });
  });

  it("PENDING for an individual with either ID in review", () => {
    expect(
      summarize(
        profile({ entityType: "INDIVIDUAL" }),
        [row("PASSPORT", "PENDING")],
        NOW,
      ).state,
    ).toBe("PENDING");
  });

  it("REJECTED wins over missing, and lists the rejected requirement", () => {
    const s = summarize(profile(), [row("TAX_ID", "REJECTED")], NOW);
    expect(s.state).toBe("REJECTED");
    expect(s.missingKinds).toEqual([
      "COMMERCIAL_REGISTRY",
      "TAX_ID",
      "REPRESENTATIVE_ID",
    ]);
  });

  it("a re-filed document replaces the rejection", () => {
    const s = summarize(
      profile(),
      [
        row("TAX_ID", "REJECTED", days(-3)),
        row("TAX_ID", "PENDING", days(-1)),
        row("COMMERCIAL_REGISTRY", "PENDING"),
        row("REPRESENTATIVE_ID", "PENDING"),
      ],
      NOW,
    );
    expect(s.state).toBe("PENDING");
  });

  it("an approval is not undone by a later rejected duplicate", () => {
    const s = summarize(
      profile(),
      [
        row("TAX_ID", "APPROVED", days(-3)),
        row("TAX_ID", "REJECTED", days(-1)),
        row("COMMERCIAL_REGISTRY", "PENDING"),
        row("REPRESENTATIVE_ID", "PENDING"),
      ],
      NOW,
    );
    expect(s.state).toBe("PENDING");
  });

  it("legacy and optional kinds never count", () => {
    const s = summarize(
      profile(),
      [
        row("FILM_SYNDICATE", "APPROVED"),
        row("PORTFOLIO_URL", "APPROVED"),
        row("BUSINESS_LICENSE", "APPROVED"),
        row("AGENCY_CREDENTIALS", "REJECTED"),
      ],
      NOW,
    );
    expect(s.state).toBe("NOT_SUBMITTED");
    expect(s.missingKinds).toHaveLength(3);
  });

  it("APPROVED with both dates while the approval runs", () => {
    const p = approved(100);
    expect(summarize(p, companySet("APPROVED", days(-300)), NOW)).toEqual({
      state: "APPROVED",
      approvedAt: p.verifiedAt!.toISOString(),
      expiresAt: p.verificationExpiresAt!.toISOString(),
      missingKinds: [],
    });
  });

  it("never answers APPROVED without dates: an undated approval reads as approved from now", () => {
    // What the previous revision writes during the rollout, until the cron
    // dates it.
    expect(summarize(profile({ verified: true }), [], NOW)).toEqual({
      state: "APPROVED",
      approvedAt: NOW.toISOString(),
      expiresAt: approvalEndFor(NOW).toISOString(),
      missingKinds: [],
    });
    const since = days(-10);
    expect(
      summarize(profile({ verified: true, verifiedAt: since }), [], NOW),
    ).toMatchObject({
      approvedAt: since.toISOString(),
      expiresAt: approvalEndFor(since).toISOString(),
    });
  });

  it("keeps a grandfathered producer APPROVED on legacy documents alone (owner Q7)", () => {
    expect(
      summarize(
        approved(200),
        [row("FILM_SYNDICATE", "APPROVED", days(-170))],
        NOW,
      ).state,
    ).toBe("APPROVED");
  });

  it("EXPIRED from the clock, before the cron has run, with both dates", () => {
    const p = approved(-1);
    const s = summarize(p, companySet("APPROVED", days(-370)), NOW);
    expect(s).toEqual({
      state: "EXPIRED",
      approvedAt: p.verifiedAt!.toISOString(),
      expiresAt: p.verificationExpiresAt!.toISOString(),
      missingKinds: ["COMMERCIAL_REGISTRY", "TAX_ID", "REPRESENTATIVE_ID"],
    });
  });

  it("EXPIRED after the cron marked the rows", () => {
    const p = approved(-1, { verified: false });
    expect(summarize(p, companySet("EXPIRED", days(-370)), NOW).state).toBe(
      "EXPIRED",
    );
  });

  it("PENDING once a lapsed producer has re-filed everything", () => {
    const p = approved(-1, { verified: false });
    const s = summarize(
      p,
      [
        ...companySet("EXPIRED", days(-370)),
        ...companySet("PENDING", days(-1)),
      ],
      NOW,
    );
    expect(s).toMatchObject({
      state: "PENDING",
      approvedAt: null,
      expiresAt: null,
    });
  });

  it("counts renewal documents approved in the window, not the old cycle's", () => {
    const p = approved(-1, { verified: false });
    const s = summarize(
      p,
      [
        ...companySet("APPROVED", days(-370)),
        row("COMMERCIAL_REGISTRY", "APPROVED", days(-10)),
        row("TAX_ID", "PENDING", days(-10)),
      ],
      NOW,
    );
    expect(s.state).toBe("EXPIRED");
    expect(s.missingKinds).toEqual(["REPRESENTATIVE_ID"]);
  });

  it("after a revoke, reads the new type's state with no dates — EXPIRED is only for an approval that ended", () => {
    // entityType changed to INDIVIDUAL; the company approval ends in 200 days.
    const p = approved(200, { verified: false, entityType: "INDIVIDUAL" });
    const companyRows = companySet("APPROVED", days(-170));
    expect(summarize(p, companyRows, NOW)).toEqual({
      state: "NOT_SUBMITTED",
      approvedAt: null,
      expiresAt: null,
      missingKinds: ["NATIONAL_ID", "PASSPORT"],
    });
    expect(
      summarize(p, [...companyRows, row("PASSPORT", "PENDING")], NOW).state,
    ).toBe("PENDING");
    expect(
      summarize(p, [...companyRows, row("PASSPORT", "REJECTED")], NOW).state,
    ).toBe("REJECTED");
  });

  it("stays APPROVED in the renewal window, listing what has nothing filed for the next cycle", () => {
    const p = approved(20);
    const old = companySet("APPROVED", days(-360));
    expect(summarize(p, old, NOW)).toEqual({
      state: "APPROVED",
      approvedAt: p.verifiedAt!.toISOString(),
      expiresAt: p.verificationExpiresAt!.toISOString(),
      missingKinds: ["COMMERCIAL_REGISTRY", "TAX_ID", "REPRESENTATIVE_ID"],
    });
    // Filed (in review or approved) counts as filed; a rejection does not.
    const s = summarize(
      p,
      [
        ...old,
        row("COMMERCIAL_REGISTRY", "PENDING", days(-2)),
        row("TAX_ID", "APPROVED", days(-2)),
        row("REPRESENTATIVE_ID", "REJECTED", days(-2)),
      ],
      NOW,
    );
    expect(s).toMatchObject({
      state: "APPROVED",
      missingKinds: ["REPRESENTATIVE_ID"],
    });
    // A grandfathered producer approved on a legacy kind has the whole set to file.
    expect(
      summarize(p, [row("FILM_SYNDICATE", "APPROVED", days(-360))], NOW)
        .missingKinds,
    ).toEqual(["COMMERCIAL_REGISTRY", "TAX_ID", "REPRESENTATIVE_ID"]);
  });

  it("lists nothing while APPROVED outside the renewal window", () => {
    expect(
      summarize(approved(31), companySet("APPROVED", days(-330)), NOW)
        .missingKinds,
    ).toEqual([]);
    expect(
      summarize(approved(200), [row("FILM_SYNDICATE", "APPROVED")], NOW)
        .missingKinds,
    ).toEqual([]);
  });
});

describe("isPartialApproval", () => {
  it("is partial while the producer is not approved", () => {
    expect(isPartialApproval(profile(), "COMMERCIAL_REGISTRY", NOW)).toBe(true);
    expect(isPartialApproval(profile(), "BUSINESS_LICENSE", NOW)).toBe(true);
    expect(isPartialApproval(approved(-1), "TAX_ID", NOW)).toBe(true);
  });

  it("is partial for a required document that did not complete a renewal", () => {
    expect(isPartialApproval(approved(20), "TAX_ID", NOW)).toBe(true);
    expect(
      isPartialApproval(
        approved(20, { entityType: "INDIVIDUAL" }),
        "PASSPORT",
        NOW,
      ),
    ).toBe(true);
  });

  it("is not partial for an optional or legacy document while approved", () => {
    expect(isPartialApproval(approved(200), "BUSINESS_LICENSE", NOW)).toBe(
      false,
    );
    expect(isPartialApproval(approved(200), "FILM_SYNDICATE", NOW)).toBe(false);
  });
});

describe("requirementStatus / isCurrentApproval", () => {
  it("treats the old cycle's approval as current until renewal opens", () => {
    // Filed before the approval started (approved(n) starts ~12 months
    // before NOW + n days).
    const old = row("TAX_ID", "APPROVED", days(-360));
    expect(isCurrentApproval(old, approved(60), NOW)).toBe(true);
    expect(isCurrentApproval(old, approved(20), NOW)).toBe(false);
    expect(requirementStatus(["TAX_ID"], [old], approved(20), NOW)).toBe(
      "EXPIRED",
    );
  });
});

describe("decideRecompute", () => {
  it("grants once every requirement has an approval, naming the case rows", () => {
    const rows = companySet("APPROVED");
    expect(decideRecompute(profile(), rows, NOW, "DECISION")).toEqual({
      action: "GRANT",
      caseRowIds: rows.map((r) => r.id),
    });
  });

  it("does nothing while a requirement is still open", () => {
    const rows = [
      row("COMMERCIAL_REGISTRY", "APPROVED"),
      row("TAX_ID", "APPROVED"),
    ];
    expect(decideRecompute(profile(), rows, NOW, "DECISION")).toEqual({
      action: "NONE",
    });
  });

  it("grants an individual on either ID", () => {
    const p = profile({ entityType: "INDIVIDUAL" });
    const passport = row("PASSPORT", "APPROVED");
    expect(decideRecompute(p, [passport], NOW, "DECISION")).toEqual({
      action: "GRANT",
      caseRowIds: [passport.id],
    });
  });

  it("never grants on optional or legacy documents", () => {
    const rows = [
      row("COMMERCIAL_REGISTRY", "APPROVED"),
      row("TAX_ID", "APPROVED"),
      row("BUSINESS_LICENSE", "APPROVED"),
      row("FILM_SYNDICATE", "APPROVED"),
    ];
    expect(decideRecompute(profile(), rows, NOW, "DECISION").action).toBe(
      "NONE",
    );
  });

  it("renews only on a full set filed after the current approval started", () => {
    const p = approved(20);
    const old = companySet("APPROVED", days(-360));
    expect(decideRecompute(p, old, NOW, "DECISION").action).toBe("NONE");
    const partial = [...old, row("TAX_ID", "APPROVED", days(-5))];
    expect(decideRecompute(p, partial, NOW, "DECISION").action).toBe("NONE");
    const fresh = companySet("APPROVED", days(-5));
    expect(decideRecompute(p, [...old, ...fresh], NOW, "DECISION")).toEqual({
      action: "GRANT",
      caseRowIds: fresh.map((r) => r.id),
    });
  });

  it("never revokes on a decision (owner Q7: approved until it expires)", () => {
    const p = approved(200);
    expect(
      decideRecompute(p, [row("TAX_ID", "REJECTED")], NOW, "DECISION").action,
    ).toBe("NONE");
  });

  it("revokes on an entityType change the approved documents do not cover", () => {
    const p = approved(200, { entityType: "INDIVIDUAL" });
    expect(
      decideRecompute(
        p,
        companySet("APPROVED", days(-170)),
        NOW,
        "ENTITY_TYPE_CHANGED",
      ),
    ).toEqual({ action: "REVOKE" });
  });

  it("restores on a change back to the approved type while that approval still runs, however old its documents", () => {
    const p = approved(200, { verified: false });
    expect(
      decideRecompute(
        p,
        companySet("APPROVED", days(-170)),
        NOW,
        "ENTITY_TYPE_CHANGED",
      ),
    ).toEqual({ action: "RESTORE" });
    const lapsed = approved(-1, { verified: false });
    expect(
      decideRecompute(
        lapsed,
        companySet("APPROVED", days(-370)),
        NOW,
        "ENTITY_TYPE_CHANGED",
      ),
    ).toEqual({ action: "NONE" });
  });

  it("revokes a grandfathered producer that changes away from the type it was approved as, and restores it on the change back", () => {
    // Approved under the old rules (owner Q7) on a legacy licence, as a
    // company: the backfill recorded COMPANY as the approved type.
    const legacy = [row("FILM_SYNDICATE", "APPROVED", days(-170))];
    const away = approved(200, { entityType: "INDIVIDUAL" });
    expect(decideRecompute(away, legacy, NOW, "ENTITY_TYPE_CHANGED")).toEqual({
      action: "REVOKE",
    });
    const back = approved(200, { verified: false });
    expect(decideRecompute(back, legacy, NOW, "ENTITY_TYPE_CHANGED")).toEqual({
      action: "RESTORE",
    });
    // Still the approved type: nothing to do.
    expect(
      decideRecompute(approved(200), legacy, NOW, "ENTITY_TYPE_CHANGED"),
    ).toEqual({ action: "NONE" });
  });

  it("leaves an approval that has already ended to the expiry cron", () => {
    const ended = approved(-1, { entityType: "INDIVIDUAL" });
    expect(
      decideRecompute(
        ended,
        companySet("APPROVED", days(-370)),
        NOW,
        "ENTITY_TYPE_CHANGED",
      ),
    ).toEqual({ action: "NONE" });
  });
});

describe("coversEntityType", () => {
  it("covers the type the approval was granted for, with or without documents", () => {
    expect(coversEntityType(approved(200), [], NOW)).toBe(true);
    expect(
      coversEntityType(
        approved(200, {
          entityType: "INDIVIDUAL",
          verifiedEntityType: "INDIVIDUAL",
        }),
        [],
        NOW,
      ),
    ).toBe(true);
  });

  it("covers another type only on approvals decided in the last 90 days", () => {
    const p = approved(200, { entityType: "INDIVIDUAL" });
    expect(coversEntityType(p, companySet("APPROVED", days(-10)), NOW)).toBe(
      false,
    );
    expect(
      coversEntityType(p, [row("NATIONAL_ID", "APPROVED", days(-10))], NOW),
    ).toBe(true);
    expect(
      coversEntityType(p, [row("NATIONAL_ID", "APPROVED", days(-120))], NOW),
    ).toBe(false);
  });
});

describe("the 90-day set window (PRODUCER_VERIFICATION_SET_WINDOW_DAYS)", () => {
  it("is 90 days", () => {
    expect(PRODUCER_VERIFICATION_SET_WINDOW_DAYS).toBe(90);
  });

  it("counts an approval toward a grant only while it is 90 days old or less", () => {
    const edge = row("TAX_ID", "APPROVED", days(-90));
    expect(isRecentApproval(edge, NOW)).toBe(true);
    expect(countsTowardGrant(edge, profile(), NOW)).toBe(true);
    const stale = row("TAX_ID", "APPROVED", days(-91));
    expect(isRecentApproval(stale, NOW)).toBe(false);
    expect(countsTowardGrant(stale, profile(), NOW)).toBe(false);
    // Decided recently counts, however long ago it was filed.
    expect(
      isRecentApproval(row("TAX_ID", "APPROVED", days(-200), days(-3)), NOW),
    ).toBe(true);
    expect(isRecentApproval(row("TAX_ID", "PENDING", days(-3)), NOW)).toBe(
      false,
    );
  });

  it("does not grant on a set whose first approvals waited too long", () => {
    const stale = [
      row("COMMERCIAL_REGISTRY", "APPROVED", days(-120)),
      row("TAX_ID", "APPROVED", days(-95)),
      row("REPRESENTATIVE_ID", "APPROVED", days(-1)),
    ];
    expect(decideRecompute(profile(), stale, NOW, "DECISION").action).toBe(
      "NONE",
    );
    const refiled = [
      ...stale,
      row("COMMERCIAL_REGISTRY", "APPROVED", days(-2)),
      row("TAX_ID", "APPROVED", days(-2)),
    ];
    expect(decideRecompute(profile(), refiled, NOW, "DECISION")).toEqual({
      action: "GRANT",
      caseRowIds: [refiled[3]!.id, refiled[4]!.id, refiled[2]!.id],
    });
  });

  it("does not renew on renewal documents approved more than 90 days ago", () => {
    // A grandfathered producer filed early, the rest came too late.
    const p = approved(10);
    const rows = [
      row("COMMERCIAL_REGISTRY", "APPROVED", days(-100)),
      row("TAX_ID", "APPROVED", days(-2)),
      row("REPRESENTATIVE_ID", "APPROVED", days(-1)),
    ];
    expect(decideRecompute(p, rows, NOW, "DECISION").action).toBe("NONE");
  });

  it("lets a stale approval be filed again and lists it as missing", () => {
    const stale = row("TAX_ID", "APPROVED", days(-100));
    expect(isCurrentApproval(stale, profile(), NOW)).toBe(false);
    expect(requirementStatus(["TAX_ID"], [stale], profile(), NOW)).toBe(
      "EXPIRED",
    );
    const s = summarize(
      profile(),
      [
        stale,
        row("COMMERCIAL_REGISTRY", "APPROVED"),
        row("REPRESENTATIVE_ID", "PENDING"),
      ],
      NOW,
    );
    expect(s).toMatchObject({
      state: "NOT_SUBMITTED",
      missingKinds: ["TAX_ID"],
    });
  });

  it("keeps the documents a live approval rests on, however old, until renewal opens", () => {
    const p = approved(100);
    const old = row("TAX_ID", "APPROVED", days(-300));
    expect(isStandingApproval(old, p, NOW)).toBe(true);
    expect(isCurrentApproval(old, p, NOW)).toBe(true);
    // Not once the badge is off (revoked or lapsed).
    expect(isCurrentApproval(old, { ...p, verified: false }, NOW)).toBe(false);
  });

  it("keeps the badge across an entityType change only on recent approvals", () => {
    // Approved ~65 days ago as a company; the passport was decided before.
    const p = approved(300, { entityType: "INDIVIDUAL" });
    expect(
      decideRecompute(
        p,
        [row("PASSPORT", "APPROVED", days(-70))],
        NOW,
        "ENTITY_TYPE_CHANGED",
      ).action,
    ).toBe("NONE");
    expect(
      decideRecompute(
        p,
        [row("PASSPORT", "APPROVED", days(-100))],
        NOW,
        "ENTITY_TYPE_CHANGED",
      ).action,
    ).toBe("REVOKE");
  });
});

describe("staleApprovalSince (closed by the expiry cron)", () => {
  it("closes an approval that waited too long for the rest of the set, from day 90", () => {
    const stale = row("TAX_ID", "APPROVED", days(-101), days(-100));
    expect(staleApprovalSince(stale, profile(), NOW)).toEqual(days(-10));
    // Day 90 still counts.
    expect(
      staleApprovalSince(row("TAX_ID", "APPROVED", days(-90)), profile(), NOW),
    ).toBeNull();
  });

  it("closes a renewal document filed after the cycle start once it is stale", () => {
    // A grandfathered producer filed early; nothing followed in 90 days.
    const p = approved(100);
    const early = row("TAX_ID", "APPROVED", days(-120));
    expect(isCurrentApproval(early, p, NOW)).toBe(false);
    expect(staleApprovalSince(early, p, NOW)).toEqual(days(-30));
  });

  it("never closes the documents a running approval rests on", () => {
    // Filed before each cycle below started.
    const old = row("TAX_ID", "APPROVED", days(-400));
    // Live, before and inside the renewal window.
    expect(staleApprovalSince(old, approved(100), NOW)).toBeNull();
    expect(staleApprovalSince(old, approved(10), NOW)).toBeNull();
    // Revoked by an entityType change: a change back may restore it.
    expect(
      staleApprovalSince(old, { ...approved(100), verified: false }, NOW),
    ).toBeNull();
    // Undated (the previous revision's approval, until the cron dates it).
    expect(
      staleApprovalSince(
        old,
        profile({ verified: true, verifiedAt: null }),
        NOW,
      ),
    ).toBeNull();
  });

  it("closes a cycle that has ended at its end", () => {
    const p = approved(-5);
    const old = row("TAX_ID", "APPROVED", days(-380));
    expect(staleApprovalSince(old, p, NOW)).toEqual(days(-5));
  });

  it("leaves optional, legacy and other-type kinds, and rows not APPROVED", () => {
    const at = days(-200);
    for (const kind of ["BUSINESS_LICENSE", "FILM_SYNDICATE", "PASSPORT"]) {
      expect(
        staleApprovalSince(row(kind, "APPROVED", at), profile(), NOW),
      ).toBeNull();
    }
    for (const status of ["PENDING", "REJECTED", "EXPIRED"] as const) {
      expect(
        staleApprovalSince(row("TAX_ID", status, at, at), profile(), NOW),
      ).toBeNull();
    }
    // An individual's ID is in its set.
    expect(
      staleApprovalSince(
        row("PASSPORT", "APPROVED", at),
        profile({ entityType: "INDIVIDUAL" }),
        NOW,
      ),
    ).toEqual(days(-110));
  });
});
