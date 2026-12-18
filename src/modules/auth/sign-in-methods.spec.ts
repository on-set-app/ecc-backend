import { isSocialOnly, signInMethods } from "./sign-in-methods";

const AT = (iso: string) => new Date(iso);

describe("signInMethods / isSocialOnly", () => {
  it("an account with no linked identity signs in by email code", () => {
    const user = { emailVerifiedAt: null, authIdentities: [] };
    expect(signInMethods(user)).toEqual(["EMAIL_CODE"]);
    expect(isSocialOnly(user)).toBe(false);
  });

  it("an account created by Apple counts as Apple only", () => {
    const now = AT("2026-12-01T10:00:00Z");
    const user = {
      emailVerifiedAt: now,
      authIdentities: [{ provider: "APPLE" as const, createdAt: now }],
    };
    expect(signInMethods(user)).toEqual(["APPLE"]);
    expect(isSocialOnly(user)).toBe(true);
  });

  it("an email-code account that later linked Google keeps EMAIL_CODE", () => {
    const user = {
      emailVerifiedAt: AT("2026-11-01T10:00:00Z"),
      authIdentities: [
        { provider: "GOOGLE" as const, createdAt: AT("2026-12-01T10:00:00Z") },
      ],
    };
    expect(signInMethods(user)).toEqual(["GOOGLE", "EMAIL_CODE"]);
    expect(isSocialOnly(user)).toBe(false);
  });

  it("an unproven password sign-up taken over by a link counts as social only", () => {
    // The takeover guard stamps emailVerifiedAt and the identity together.
    const at = AT("2026-12-01T10:00:00Z");
    const user = {
      emailVerifiedAt: at,
      authIdentities: [
        { provider: "GOOGLE" as const, createdAt: at },
        { provider: "APPLE" as const, createdAt: AT("2026-12-02T10:00:00Z") },
      ],
    };
    expect(signInMethods(user)).toEqual(["APPLE", "GOOGLE"]);
    expect(isSocialOnly(user)).toBe(true);
  });
});
