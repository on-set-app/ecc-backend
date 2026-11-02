import { OtpRequestInput, OtpVerifyInput } from "./auth";
import { EgyptPhone, toEgyptE164 } from "./phone";

// =============================================================================
// Egyptian mobile numbers are normalised to E.164 at the DTO edge
// (QA 2026-11-02): `201…`, `00201…`, Arabic-Indic and Persian digits, spaces
// and dashes were refused even though they are how people type numbers.
// =============================================================================

const E164 = "+201012345678";

describe("toEgyptE164", () => {
  it.each([
    "01012345678",
    "1012345678",
    "+201012345678",
    "201012345678",
    "00201012345678",
    "010 1234 5678",
    "010-1234-5678",
    "+20 10 1234 5678",
    "0020-10-1234-5678",
    "٠١٠١٢٣٤٥٦٧٨",
    "۰۱۰۱۲۳۴۵۶۷۸",
    "+٢٠ ١٠ ١٢٣٤ ٥٦٧٨",
    "٠١٠-١٢٣٤-٥٦٧٨",
    " 01012345678 ",
  ])("normalises %j", (raw) => {
    expect(toEgyptE164(raw)).toBe(E164);
  });

  it.each(["01112345678", "01212345678", "01512345678"])(
    "keeps the carrier in %j",
    (raw) => {
      expect(toEgyptE164(raw)).toBe(`+20${raw.slice(1)}`);
    },
  );

  it.each([
    "",
    "0101234567",
    "010123456789",
    "01312345678",
    "+441012345678",
    "2001012345678",
    "010.1234.5678x",
    "abc",
    "+20+1012345678",
  ])("refuses %j", (raw) => {
    expect(toEgyptE164(raw)).toBeNull();
  });
});

describe("EgyptPhone schema", () => {
  it("outputs E.164", () => {
    expect(EgyptPhone.parse("٠١٠ ١٢٣٤ ٥٦٧٨")).toBe(E164);
  });

  it("is what the auth inputs use", () => {
    expect(OtpRequestInput.parse({ phone: "00201012345678" }).phone).toBe(E164);
    expect(
      OtpVerifyInput.parse({ phone: "201012345678", code: "123456" }).phone,
    ).toBe(E164);
  });

  it("refuses an invalid number with the same message", () => {
    const r = EgyptPhone.safeParse("12345");
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.message).toBe("Invalid Egyptian mobile number");
  });
});
