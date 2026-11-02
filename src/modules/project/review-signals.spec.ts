import { detectScamLanguage } from "./review-signals";

function flagsOf(text: string) {
  return detectScamLanguage([{ field: "description", text }]);
}

describe("detectScamLanguage", () => {
  it("returns nothing for an ordinary casting call", () => {
    expect(
      flagsOf(
        "Looking for a lead actress, 25-35, Cairo shoot in October. Paid role, 3 days.",
      ),
    ).toEqual([]);
  });

  it("flags payment-request language in English", () => {
    const flags = flagsOf(
      "Selected talents must pay a registration fee of 500 EGP before the shoot.",
    );
    expect(flags.map((f) => f.kind)).toContain("PAYMENT_REQUEST");
    expect(flags[0].field).toBe("description");
    expect(flags[0].excerpt).toMatch(/registration fee/);
  });

  it("flags payment-request language in Arabic", () => {
    expect(
      flagsOf("مطلوب دفع رسوم اشتراك قبل التصوير").map((f) => f.kind),
    ).toContain("PAYMENT_REQUEST");
    expect(flagsOf("التحويل على فودافون كاش").map((f) => f.kind)).toContain(
      "PAYMENT_REQUEST",
    );
  });

  it("flags redacted contact details — stored text never holds the raw number", () => {
    // QA 2026-11-02: title/description are redacted on write, so before this
    // CONTACT_DETAILS could never fire on a real project.
    expect(flagsOf("Call [hidden] to apply").map((f) => f.kind)).toContain(
      "CONTACT_DETAILS",
    );
  });

  it("flags phone numbers and emails as contact details", () => {
    expect(flagsOf("Call 01001234567 to apply").map((f) => f.kind)).toContain(
      "CONTACT_DETAILS",
    );
    expect(
      flagsOf("send your CV to casting@example.com").map((f) => f.kind),
    ).toContain("CONTACT_DETAILS");
  });

  it("flags off-platform messaging apps in English and Arabic", () => {
    expect(
      flagsOf("DM me on WhatsApp for details").map((f) => f.kind),
    ).toContain("OFF_PLATFORM_MESSAGING");
    expect(flagsOf("كلمني على واتساب").map((f) => f.kind)).toContain(
      "OFF_PLATFORM_MESSAGING",
    );
    expect(flagsOf("join our telegram group").map((f) => f.kind)).toContain(
      "OFF_PLATFORM_MESSAGING",
    );
  });

  it("does not flag a plain year or a day rate as a phone number", () => {
    expect(flagsOf("Shooting in 2026, rate 1500 EGP/day")).toEqual([]);
  });

  it("reports one flag per kind per field, not one per match", () => {
    const flags = flagsOf("WhatsApp me or Telegram me, whatsapp preferred");
    expect(
      flags.filter((f) => f.kind === "OFF_PLATFORM_MESSAGING"),
    ).toHaveLength(1);
  });

  it("scans every field it is given and labels the flag with the field", () => {
    const flags = detectScamLanguage([
      { field: "title", text: "Clean title" },
      {
        field: "roles[1].description",
        text: "Deposit required to hold your slot",
      },
    ]);
    expect(flags).toEqual([
      expect.objectContaining({
        kind: "PAYMENT_REQUEST",
        field: "roles[1].description",
      }),
    ]);
  });
});
