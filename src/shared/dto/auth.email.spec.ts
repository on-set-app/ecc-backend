import {
  EmailStatusInput,
  EmailStatusResult,
  LoginEmail,
  OtpRequestInput,
  OtpVerifyInput,
} from "./auth";

// =============================================================================
// Email + one-time code login (2026-11-02). The address is the account key,
// so it is normalised once, at the DTO edge: every lookup, rate-limit key and
// stored row sees the same lower-cased, trimmed form.
// =============================================================================

describe("LoginEmail", () => {
  it.each([
    ["James@Demo.On-Set.app", "james@demo.on-set.app"],
    ["  phoenix@demo.on-set.app\t", "phoenix@demo.on-set.app"],
    ["MIXED.Case+tag@Example.COM", "mixed.case+tag@example.com"],
  ])("normalises %j", (raw, expected) => {
    expect(LoginEmail.parse(raw)).toBe(expected);
  });

  it.each(["", "not-an-email", "a@b", "@example.com", "x@.com"])(
    "refuses %j",
    (raw) => {
      expect(LoginEmail.safeParse(raw).success).toBe(false);
    },
  );

  it("refuses an address longer than 254 characters", () => {
    const raw = `${"a".repeat(250)}@x.io`;
    expect(LoginEmail.safeParse(raw).success).toBe(false);
  });
});

describe("OtpRequestInput", () => {
  it("takes an email and an optional locale for the code email", () => {
    expect(OtpRequestInput.parse({ email: "A@B.co" })).toEqual({
      email: "a@b.co",
    });
    expect(OtpRequestInput.parse({ email: "a@b.co", locale: "en" })).toEqual({
      email: "a@b.co",
      locale: "en",
    });
  });

  it("refuses the retired phone field on its own", () => {
    expect(OtpRequestInput.safeParse({ phone: "01012345678" }).success).toBe(
      false,
    );
  });

  it("refuses a locale the templates do not have", () => {
    expect(
      OtpRequestInput.safeParse({ email: "a@b.co", locale: "fr" }).success,
    ).toBe(false);
  });
});

// Round 4 set 2 (§1.1): the email-first status check takes the address
// exactly as the code request does, so both key the same normalised form.
describe("EmailStatusInput", () => {
  it("normalises the email like OtpRequestInput", () => {
    expect(
      EmailStatusInput.parse({ email: "  Sara@Demo.On-Set.APP " }),
    ).toEqual({ email: "sara@demo.on-set.app" });
  });

  it.each([{}, { email: "" }, { email: "not-an-email" }, { email: 42 }])(
    "refuses %j",
    (body) => {
      expect(EmailStatusInput.safeParse(body).success).toBe(false);
    },
  );

  it("refuses an address longer than 254 characters", () => {
    expect(
      EmailStatusInput.safeParse({ email: `${"a".repeat(250)}@x.io` }).success,
    ).toBe(false);
  });

  it("drops anything but the email", () => {
    expect(EmailStatusInput.parse({ email: "a@b.co", role: "TALENT" })).toEqual(
      { email: "a@b.co" },
    );
  });
});

describe("EmailStatusResult", () => {
  it("is exactly { exists: boolean }", () => {
    expect(EmailStatusResult.parse({ exists: true })).toEqual({ exists: true });
    expect(EmailStatusResult.safeParse({}).success).toBe(false);
    expect(EmailStatusResult.safeParse({ exists: "yes" }).success).toBe(false);
  });
});

describe("OtpVerifyInput", () => {
  it("normalises the email and keeps a six-digit code", () => {
    expect(OtpVerifyInput.parse({ email: " A@B.co ", code: "123456" })).toEqual(
      { email: "a@b.co", code: "123456" },
    );
  });

  it("accepts a code pasted in Arabic-Indic digits", () => {
    expect(OtpVerifyInput.parse({ email: "a@b.co", code: "١٢٣٤٥٦" }).code).toBe(
      "123456",
    );
  });

  it.each(["12345", "1234567", "12a456", ""])("refuses code %j", (code) => {
    expect(OtpVerifyInput.safeParse({ email: "a@b.co", code }).success).toBe(
      false,
    );
  });
});
