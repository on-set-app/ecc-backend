import { WeakPasswordError } from "../../../common/errors/domain-errors";
import { appleFullName } from "../social/social-auth.service";

import { assertStrongPassword } from "./password-auth.service";

describe("assertStrongPassword", () => {
  it.each([
    ["short", "TOO_SHORT"],
    ["a".repeat(129), "TOO_LONG"],
    ["          ", "BLANK"],
  ])("answers 400 WEAK_PASSWORD for %j (%s)", (password, reason) => {
    let thrown: unknown;
    try {
      assertStrongPassword(password);
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(WeakPasswordError);
    expect(thrown).toMatchObject({
      code: "WEAK_PASSWORD",
      status: 400,
      params: { reason, minLength: 8, maxLength: 128 },
    });
  });

  it("passes a password of 8 to 128 characters", () => {
    expect(() => assertStrongPassword("12345678")).not.toThrow();
    expect(() => assertStrongPassword("a".repeat(128))).not.toThrow();
  });
});

describe("appleFullName", () => {
  it("joins Apple's given and family names", () => {
    expect(appleFullName({ givenName: "Mona", familyName: "Zaki" })).toBe(
      "Mona Zaki",
    );
    expect(appleFullName({ givenName: " Mona ", familyName: null })).toBe(
      "Mona",
    );
  });

  it("strips invisible characters as SafeNameField does", () => {
    expect(appleFullName({ givenName: "Mo\u202ena", familyName: "Zaki" })).toBe(
      "Mona Zaki",
    );
  });

  it("is null when Apple sent no usable name", () => {
    expect(appleFullName(undefined)).toBeNull();
    expect(appleFullName(null)).toBeNull();
    expect(appleFullName({ givenName: null, familyName: null })).toBeNull();
    expect(appleFullName({ givenName: "M" })).toBeNull();
  });
});
