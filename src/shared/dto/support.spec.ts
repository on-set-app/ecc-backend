import {
  AdminSupportRequestListQuery,
  CreateSupportRequestInput,
  ResolveSupportRequestInput,
  SUPPORT_MESSAGE_MAX,
  SUPPORT_SUBJECT_MAX,
} from "./support";
import { SafeTextField, stripInvisibleText } from "./safe-text";

// =============================================================================
// UX phase B8 — support request input, and the free-text cleaning it shares
// with an offer's usage terms.
// =============================================================================

const MESSAGE = "The app logs me out every time I open it.";

describe("stripInvisibleText", () => {
  it("strips bidi overrides, isolates, zero-widths, the BOM and controls", () => {
    const dirty =
      "a\u202Eb\u2066c\u2069d\u200Be\u200Df\uFEFFg\u00ADh\u0007i\u0000j";
    expect(stripInvisibleText(dirty, { multiline: true })).toBe("abcdefghij");
  });

  it("keeps line breaks in multi-line text, normalised to LF", () => {
    expect(
      stripInvisibleText("one\r\ntwo\rthree\u2028four\tfive", {
        multiline: true,
      }),
    ).toBe("one\ntwo\nthree\nfour five");
  });

  it("folds line breaks to spaces in single-line text", () => {
    expect(stripInvisibleText("one\ntwo\r\nthree", { multiline: false })).toBe(
      "one two three",
    );
  });

  it("leaves Arabic text alone", () => {
    const arabic = "التطبيق لا يعمل";
    expect(stripInvisibleText(arabic, { multiline: false })).toBe(arabic);
  });
});

describe("SafeTextField", () => {
  it("measures the visible text: invisibles cannot pad past min", () => {
    const field = SafeTextField(3, 10);
    expect(field.safeParse("\u200B\u200B\u200Bab").success).toBe(false);
    expect(field.parse("  abc\u200B  ")).toBe("abc");
  });
});

describe("CreateSupportRequestInput", () => {
  it("trims and accepts a subject of 3-120 and a message of 10-2000", () => {
    expect(
      CreateSupportRequestInput.parse({
        subject: "  Login  ",
        message: `  ${MESSAGE}\n`,
      }),
    ).toEqual({ subject: "Login", message: MESSAGE });
  });

  it.each([
    ["subject too short", { subject: "ab", message: MESSAGE }, "subject"],
    [
      "subject too long",
      { subject: "x".repeat(SUPPORT_SUBJECT_MAX + 1), message: MESSAGE },
      "subject",
    ],
    ["message too short", { subject: "Login", message: "short" }, "message"],
    [
      "message too long",
      { subject: "Login", message: "x".repeat(SUPPORT_MESSAGE_MAX + 1) },
      "message",
    ],
    ["subject missing", { message: MESSAGE }, "subject"],
  ])("refuses %s", (_label, body, field) => {
    const result = CreateSupportRequestInput.safeParse(body);
    expect(result.success).toBe(false);
    expect(result.error!.issues[0].path).toEqual([field]);
  });

  it("keeps the message's line breaks and makes the subject one line", () => {
    const parsed = CreateSupportRequestInput.parse({
      subject: "Two\nlines",
      message: "First line\nsecond line",
    });
    expect(parsed).toEqual({
      subject: "Two lines",
      message: "First line\nsecond line",
    });
  });
});

describe("admin inputs", () => {
  it("lists with an optional status and a bounded limit", () => {
    expect(AdminSupportRequestListQuery.parse({})).toEqual({ limit: 20 });
    expect(
      AdminSupportRequestListQuery.parse({ status: "OPEN", limit: "5" }),
    ).toEqual({ status: "OPEN", limit: 5 });
    expect(
      AdminSupportRequestListQuery.safeParse({ limit: "51" }).success,
    ).toBe(false);
    expect(
      AdminSupportRequestListQuery.safeParse({ status: "CLOSED" }).success,
    ).toBe(false);
  });

  it("resolves with an optional note of at most 500", () => {
    expect(ResolveSupportRequestInput.parse({})).toEqual({});
    expect(ResolveSupportRequestInput.parse({ note: " done " })).toEqual({
      note: "done",
    });
    expect(
      ResolveSupportRequestInput.safeParse({ note: "x".repeat(501) }).success,
    ).toBe(false);
  });
});
