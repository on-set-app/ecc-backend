import {
  BLOCK_REASON_META,
  BLOCK_WITHOUT_REASON_REPORT,
  BlockReasonValues,
  blockReasonLabel,
  blockReportFor,
} from "./block-reasons";

// Owner's list of 2026-12-16 (SET3-CONTRACT §4.1, §4.3).
describe("block reasons", () => {
  it("lists the owner's seven reasons in picker order", () => {
    expect(BlockReasonValues).toEqual([
      "UNPROFESSIONAL",
      "HARASSMENT",
      "SCAM",
      "PAYMENT",
      "UNSAFE",
      "NOT_INTERESTED",
      "OTHER",
    ]);
    expect(BLOCK_REASON_META.map((m) => m.value)).toEqual([
      ...BlockReasonValues,
    ]);
  });

  it.each([
    ["UNPROFESSIONAL", "Unprofessional behaviour", "تعامل مش احترافي"],
    ["HARASSMENT", "Harassment or abuse", "تحرّش أو إساءة"],
    ["SCAM", "Scam or a suspicious request", "نصب أو طلب مريب"],
    ["PAYMENT", "A payment problem", "مشكلة في الفلوس"],
    ["UNSAFE", "I didn't feel safe", "محستش إني في أمان"],
    ["NOT_INTERESTED", "Not interested in their work", "مش مهتم بشغلهم"],
    ["OTHER", "Something else", "حاجة تانية"],
  ])("labels %s in both languages", (value, en, ar) => {
    expect(blockReasonLabel(value, "en")).toBe(en);
    expect(blockReasonLabel(value, "ar")).toBe(ar);
  });

  it("falls back to the wire value for an unknown reason", () => {
    expect(blockReasonLabel("RETIRED", "en")).toBe("RETIRED");
  });

  it("uses Latin digits only in the Arabic labels", () => {
    for (const meta of BLOCK_REASON_META) {
      expect(meta.label.ar).not.toMatch(/[٠-٩]/);
    }
  });

  it.each([
    ["HARASSMENT", "HARASSMENT", "HIGH"],
    ["UNSAFE", "OTHER", "HIGH"],
    ["SCAM", "FAKE_PROFILE", null],
    ["UNPROFESSIONAL", "OTHER", null],
    ["PAYMENT", "OTHER", null],
    ["NOT_INTERESTED", "OTHER", null],
    ["OTHER", "OTHER", null],
  ] as const)(
    "files %s as a %s report (priority %s)",
    (value, reason, prio) => {
      expect(blockReportFor(value)).toEqual({ reason, priority: prio });
    },
  );

  it("files a block without a reason as OTHER with the usual priority", () => {
    expect(blockReportFor(undefined)).toEqual(BLOCK_WITHOUT_REASON_REPORT);
    expect(blockReportFor(null)).toEqual({ reason: "OTHER", priority: null });
  });
});
