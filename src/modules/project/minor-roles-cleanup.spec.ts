import {
  GuardianMinorsNotSetError,
  scriptGuardianMinors,
} from "./minor-roles-cleanup";

// =============================================================================
// B7 review: scripts/close-minor-roles.ts needs GUARDIAN_MINORS set to "on"
// or "off". Unlike the app (unset means off), the script refuses to guess.
// =============================================================================

describe("scriptGuardianMinors", () => {
  it('reads "on" and "off"', () => {
    expect(scriptGuardianMinors("on")).toBe(true);
    expect(scriptGuardianMinors("off")).toBe(false);
  });

  it.each([
    ["unset", undefined],
    ["empty", ""],
    ["blank", "  "],
  ])("refuses %s with a message that names the fix", (_label, raw) => {
    expect(() => scriptGuardianMinors(raw)).toThrow(GuardianMinorsNotSetError);
    expect(() => scriptGuardianMinors(raw)).toThrow(
      /GUARDIAN_MINORS is not set\. Set it to "on" or "off"/,
    );
  });

  it.each(["yes", "ON", "true", "1"])("refuses %p as not on or off", (raw) => {
    expect(() => scriptGuardianMinors(raw)).toThrow(
      `GUARDIAN_MINORS must be "on" or "off" (got ${JSON.stringify(raw)})`,
    );
  });
});
