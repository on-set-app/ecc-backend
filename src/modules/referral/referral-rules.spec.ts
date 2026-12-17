import {
  firstNameOf,
  inviteeStatus,
  inviterIsPublic,
  mayHoldPersonalCode,
  referralRequiredFor,
  seatsOf,
  unavailableReason,
  type CodeOwnerState,
  type CodeState,
} from "./referral-rules";

const NOW = new Date("2026-12-16T12:00:00.000Z");
const profile = { deletedAt: null, isMinor: false };
const live: CodeOwnerState = {
  role: "TALENT",
  deletedAt: null,
  suspendedAt: null,
  talentProfile: profile,
};
const personal = (over: Partial<CodeState> = {}): CodeState => ({
  kind: "PERSONAL",
  status: "ACTIVE",
  maxUses: 5,
  usesCount: 0,
  expiresAt: null,
  owner: live,
  ...over,
});

describe("unavailableReason (contract §3)", () => {
  it("is null for a usable code", () => {
    expect(unavailableReason(personal(), false, NOW)).toBeNull();
    expect(
      unavailableReason(
        personal({ kind: "CAMPAIGN", owner: null, usesCount: 4 }),
        false,
        NOW,
      ),
    ).toBeNull();
  });

  it.each<[string, CodeState | null, boolean, string]>([
    ["no code", null, false, "NOT_FOUND"],
    ["revoked code", personal({ status: "REVOKED" }), true, "REVOKED"],
    ["erased owner", personal({ owner: null }), false, "REVOKED"],
    [
      "deleted owner",
      personal({ owner: { ...live, deletedAt: NOW } }),
      false,
      "REVOKED",
    ],
    [
      "suspended owner",
      personal({ owner: { ...live, suspendedAt: NOW } }),
      false,
      "REVOKED",
    ],
    [
      "owner with no talent profile (unconfirmed sign-up)",
      personal({ owner: { ...live, talentProfile: null } }),
      false,
      "REVOKED",
    ],
    [
      "owner whose talent profile is deleted",
      personal({
        owner: { ...live, talentProfile: { ...profile, deletedAt: NOW } },
      }),
      false,
      "REVOKED",
    ],
    [
      "minor owner",
      personal({
        owner: { ...live, talentProfile: { ...profile, isMinor: true } },
      }),
      false,
      "REVOKED",
    ],
    [
      "owner who is no longer a talent",
      personal({ owner: { ...live, role: "PRODUCER" } }),
      false,
      "REVOKED",
    ],
    ["paused code", personal({ status: "PAUSED" }), false, "PAUSED"],
    ["global pause", personal(), true, "PAUSED"],
    [
      "expired",
      personal({ expiresAt: new Date("2026-12-16T12:00:00.000Z") }),
      false,
      "EXPIRED",
    ],
    ["used up", personal({ usesCount: 5 }), false, "USED_UP"],
  ])("%s → %s", (_label, code, paused, reason) => {
    expect(unavailableReason(code, paused, NOW)).toBe(reason);
  });
});

describe("mayHoldPersonalCode", () => {
  it("is true only for a talent with a live, adult talent profile", () => {
    expect(mayHoldPersonalCode(live)).toBe(true);
    // Suspension is checked where the code is used, not here.
    expect(mayHoldPersonalCode({ ...live, suspendedAt: NOW })).toBe(true);
    expect(mayHoldPersonalCode(null)).toBe(false);
    expect(mayHoldPersonalCode({ ...live, talentProfile: null })).toBe(false);
    expect(mayHoldPersonalCode({ ...live, deletedAt: NOW })).toBe(false);
    expect(mayHoldPersonalCode({ ...live, role: "ADMIN" })).toBe(false);
    expect(
      mayHoldPersonalCode({
        ...live,
        talentProfile: { deletedAt: NOW, isMinor: false },
      }),
    ).toBe(false);
    expect(
      mayHoldPersonalCode({
        ...live,
        talentProfile: { deletedAt: null, isMinor: true },
      }),
    ).toBe(false);
  });
});

describe("inviterIsPublic", () => {
  const visible = {
    deletedAt: null,
    hiddenAt: null,
    isMinor: false,
    visibility: "PUBLIC" as const,
  };
  it("is true only for a live, public, unhidden adult profile", () => {
    expect(inviterIsPublic(visible)).toBe(true);
    expect(inviterIsPublic(null)).toBe(false);
    expect(inviterIsPublic({ ...visible, deletedAt: NOW })).toBe(false);
    expect(inviterIsPublic({ ...visible, hiddenAt: NOW })).toBe(false);
    expect(inviterIsPublic({ ...visible, isMinor: true })).toBe(false);
    expect(
      inviterIsPublic({ ...visible, visibility: "APPLICATIONS_ONLY" }),
    ).toBe(false);
    expect(inviterIsPublic({ ...visible, visibility: "HIDDEN" })).toBe(false);
  });
});

describe("referralRequiredFor (the switch, by talent-role confirmation)", () => {
  const since = new Date("2026-12-16T10:00:00.000Z");
  const on = {
    talentReferralRequired: true,
    talentReferralRequiredSince: since,
  };
  const before = new Date("2026-12-16T09:59:59.999Z");

  it("is false while the switch is off", () => {
    expect(
      referralRequiredFor(
        { talentReferralRequired: false, talentReferralRequiredSince: null },
        null,
      ),
    ).toBe(false);
  });

  it("applies to a role confirmed at or after the switch went on, or not yet", () => {
    expect(referralRequiredFor(on, null)).toBe(true);
    expect(referralRequiredFor(on, since)).toBe(true);
    expect(referralRequiredFor(on, NOW)).toBe(true);
  });

  it("never applies to a role confirmed before the switch went on", () => {
    expect(referralRequiredFor(on, before)).toBe(false);
  });

  it("with no recorded start, strands no confirmed account", () => {
    const unknown = { ...on, talentReferralRequiredSince: null };
    expect(referralRequiredFor(unknown, before)).toBe(false);
    expect(referralRequiredFor(unknown, null)).toBe(true);
  });
});

describe("seatsOf", () => {
  it("never reports negative seats left", () => {
    expect(seatsOf({ maxUses: 5, usesCount: 2 })).toEqual({
      seatsTotal: 5,
      seatsUsed: 2,
      seatsLeft: 3,
      seatsCap: 20,
    });
    expect(seatsOf({ maxUses: 3, usesCount: 4 }).seatsLeft).toBe(0);
  });
});

describe("inviteeStatus", () => {
  it("follows the invitee's progress", () => {
    expect(
      inviteeStatus({ qualifiedAt: null, hasLiveTalentProfile: false }),
    ).toBe("JOINED");
    expect(
      inviteeStatus({ qualifiedAt: null, hasLiveTalentProfile: true }),
    ).toBe("PROFILE_DONE");
    expect(
      inviteeStatus({ qualifiedAt: NOW, hasLiveTalentProfile: true }),
    ).toBe("VERIFIED");
  });
});

describe("firstNameOf", () => {
  it("takes the first word of the first name given", () => {
    expect(firstNameOf("  Mona Ali ", "x")).toBe("Mona");
    expect(firstNameOf(null, "", "Omar Khaled")).toBe("Omar");
    expect(firstNameOf(null, undefined)).toBeNull();
  });
});
