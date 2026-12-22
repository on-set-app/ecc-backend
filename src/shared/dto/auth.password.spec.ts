import {
  AppleSignInInput,
  GoogleSignInInput,
  normalizePassword,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  PasswordResetInput,
  PasswordSignupInput,
  passwordProblem,
  UpdateMeInput,
} from "./auth";

// =============================================================================
// Round 4: email + password and Apple/Google sign-in (AUTH-CONTRACT.md).
// The password policy is checked by the service (WEAK_PASSWORD), so the
// schemas accept any string there; these tests pin both halves.
// =============================================================================

const CONSENT = { termsVersion: "t1", privacyVersion: "p1", locale: "en" };

describe("passwordProblem", () => {
  it("accepts 8 to 128 characters", () => {
    expect(passwordProblem("a".repeat(PASSWORD_MIN_LENGTH))).toBeNull();
    expect(passwordProblem("a".repeat(PASSWORD_MAX_LENGTH))).toBeNull();
    expect(passwordProblem("correct horse")).toBeNull();
  });

  it("answers TOO_SHORT under 8 and TOO_LONG over 128", () => {
    expect(passwordProblem("a".repeat(7))).toBe("TOO_SHORT");
    expect(passwordProblem("a".repeat(129))).toBe("TOO_LONG");
  });

  it("answers BLANK for an empty or whitespace-only password, whatever its length", () => {
    expect(passwordProblem("")).toBe("BLANK");
    expect(passwordProblem(" ".repeat(12))).toBe("BLANK");
    expect(passwordProblem("\t\n  \u00a0\u3000  ")).toBe("BLANK");
  });

  it("keeps inner and outer spaces of a real password", () => {
    expect(passwordProblem("  a b c d  ")).toBeNull();
  });

  it("counts characters (code points), not UTF-16 units or bytes", () => {
    // 8 emoji are 16 UTF-16 units and 32 bytes: still 8 characters.
    expect(passwordProblem("😀".repeat(8))).toBeNull();
    expect(passwordProblem("😀".repeat(7))).toBe("TOO_SHORT");
    // 128 Arabic letters are 256 bytes in UTF-8: still allowed.
    expect(passwordProblem("ب".repeat(128))).toBeNull();
    expect(passwordProblem("😀".repeat(129))).toBe("TOO_LONG");
  });
});

describe("normalizePassword", () => {
  it("makes composed and decomposed letters the same password (NFKC)", () => {
    expect(normalizePassword("cafe\u0301-latte")).toBe(
      normalizePassword("caf\u00e9-latte"),
    );
  });

  it("folds full-width digits and letters", () => {
    expect(normalizePassword("ＡＢＣ１２３")).toBe("ABC123");
  });

  it("changes nothing else: no trimming, no case folding", () => {
    expect(normalizePassword("  Secret Pass  ")).toBe("  Secret Pass  ");
  });
});

describe("PasswordSignupInput", () => {
  it("accepts a sign-up and normalises the email", () => {
    const parsed = PasswordSignupInput.parse({
      email: " New@Example.COM ",
      password: "x",
      role: "TALENT",
      consent: CONSENT,
    });
    expect(parsed.email).toBe("new@example.com");
    // The policy is the service's (WEAK_PASSWORD), not the schema's.
    expect(parsed.password).toBe("x");
  });

  it("refuses ADMIN as a role and a missing consent", () => {
    expect(
      PasswordSignupInput.safeParse({
        email: "a@b.co",
        password: "longenough",
        role: "ADMIN",
        consent: CONSENT,
      }).success,
    ).toBe(false);
    expect(
      PasswordSignupInput.safeParse({
        email: "a@b.co",
        password: "longenough",
        role: "PRODUCER",
      }).success,
    ).toBe(false);
  });

  it("UX phase B1: takes no role (the type comes later) and an optional age tick", () => {
    const parsed = PasswordSignupInput.parse({
      email: "a@b.co",
      password: "longenough",
      consent: { ...CONSENT, ageConfirmationVersion: " 2026-12-21 " },
    });
    expect(parsed.role).toBeUndefined();
    expect(parsed.consent.ageConfirmationVersion).toBe("2026-12-21");
    expect(
      PasswordSignupInput.safeParse({
        email: "a@b.co",
        password: "longenough",
        consent: { ...CONSENT, ageConfirmationVersion: "" },
      }).success,
    ).toBe(false);
  });
});

describe("PasswordResetInput", () => {
  it("UX phase B1: takes the code with its address and the new password", () => {
    const parsed = PasswordResetInput.parse({
      email: " Mona@Example.com ",
      code: " ٠١٢٣٤٥ ",
      newPassword: "p",
    });
    expect(parsed).toEqual({
      email: "mona@example.com",
      code: "012345",
      newPassword: "p",
    });
    for (const body of [
      { email: "mona@example.com", code: "12345", newPassword: "p" },
      { email: "mona@example.com", code: "123456" },
      { code: "123456", newPassword: "p" },
      {},
    ]) {
      expect(PasswordResetInput.safeParse(body).success).toBe(false);
    }
  });

  it("bounds the token length", () => {
    expect(
      PasswordResetInput.safeParse({ token: "a".repeat(1025), password: "p" })
        .success,
    ).toBe(false);
    expect(
      PasswordResetInput.safeParse({ token: "a".repeat(43), password: "p" })
        .success,
    ).toBe(true);
  });
});

describe("AppleSignInInput / GoogleSignInInput", () => {
  it("requires Apple's rawNonce and leaves Google's optional", () => {
    expect(
      AppleSignInInput.safeParse({ identityToken: "t", intent: "signin" })
        .success,
    ).toBe(false);
    expect(
      AppleSignInInput.safeParse({
        identityToken: "t",
        rawNonce: "n",
        intent: "signin",
        fullName: { givenName: "Mona", familyName: null },
      }).success,
    ).toBe(true);
    expect(
      GoogleSignInInput.safeParse({ idToken: "t", intent: "signin" }).success,
    ).toBe(true);
  });

  it("refuses an unknown intent and an ADMIN role", () => {
    expect(
      GoogleSignInInput.safeParse({ idToken: "t", intent: "login" }).success,
    ).toBe(false);
    expect(
      GoogleSignInInput.safeParse({
        idToken: "t",
        intent: "signup",
        role: "ADMIN",
      }).success,
    ).toBe(false);
  });
});

describe("UpdateMeInput", () => {
  it("takes a 2–120 character name, trimmed, as otp/verify's signup.fullName", () => {
    expect(UpdateMeInput.parse({ fullName: "  Mona Zaki  " }).fullName).toBe(
      "Mona Zaki",
    );
    expect(UpdateMeInput.safeParse({ fullName: "M" }).success).toBe(false);
    expect(UpdateMeInput.safeParse({ fullName: "x".repeat(121) }).success).toBe(
      false,
    );
    expect(UpdateMeInput.safeParse({}).success).toBe(false);
  });
});
