import {
  firstNameOf,
  inviteeStatus,
  seatsOf,
  unavailableReason,
  type CodeState,
} from "./referral-rules";

const NOW = new Date("2026-12-16T12:00:00.000Z");
const live = { deletedAt: null, suspendedAt: null };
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
      personal({ owner: { deletedAt: NOW, suspendedAt: null } }),
      false,
      "REVOKED",
    ],
    [
      "suspended owner",
      personal({ owner: { deletedAt: null, suspendedAt: NOW } }),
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
