import {
  CreateProducerProfileInput,
  CreateVerificationInput,
  normalizeTaxIdNumber,
  ProducerOwnView,
  ProducerPublicView,
  ProducerVerificationSummary,
  UpdateProducerProfileInput,
} from "@shared";

// =============================================================================
// Round 4 set 2 — the producer verification inputs (shared with mobile).
// =============================================================================

const KEY = "private/identity/u1/doc.pdf";
const BACK = "private/identity/u1/back.pdf";

describe("normalizeTaxIdNumber", () => {
  it.each([
    ["123456789", "123456789"],
    ["123-456-789", "123456789"],
    [" 123 456 789 ", "123456789"],
    ["١٢٣-٤٥٦-٧٨٩", "123456789"],
    ["۱۲۳۴۵۶۷۸۹", "123456789"],
    // A minus sign and the dashes U+2010–2015, as pasted from a document.
    ["123\u2212456\u2212789", "123456789"],
    ["123\u2013456\u2014789", "123456789"],
    ["123\u2010456\u2015789", "123456789"],
    // Direction marks an Arabic keyboard or a paste carries.
    ["\u200f١٢٣-٤٥٦-٧٨٩\u200f", "123456789"],
    ["\u200e123\u061c456\u200e789", "123456789"],
    ["\u202b123-456-789\u202c", "123456789"],
    ["\u2067123 456 789\u2069", "123456789"],
    // Non-breaking spaces count as whitespace.
    ["123\u00a0456\u202f789", "123456789"],
  ])("reads %j as %j", (raw, expected) => {
    expect(normalizeTaxIdNumber(raw)).toBe(expected);
  });

  it.each([
    "12345678",
    "1234567890",
    "12345678a",
    "123.456.789",
    "",
    // Marks alone are not digits.
    "\u200f\u200e\u2212",
  ])(
    "refuses %j",
    (raw) => {
      expect(normalizeTaxIdNumber(raw)).toBeNull();
    },
  );
});

describe("CreateVerificationInput — new producer kinds", () => {
  it("stores a TAX_ID's number normalised to nine digits", () => {
    const parsed = CreateVerificationInput.parse({
      kind: "TAX_ID",
      documentKey: KEY,
      taxIdNumber: "١٢٣-٤٥٦-٧٨٩",
    });
    expect(parsed.taxIdNumber).toBe("123456789");
  });

  it("requires the number on a TAX_ID", () => {
    const result = CreateVerificationInput.safeParse({
      kind: "TAX_ID",
      documentKey: KEY,
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["taxIdNumber"]);
  });

  it("refuses a malformed number", () => {
    const result = CreateVerificationInput.safeParse({
      kind: "TAX_ID",
      documentKey: KEY,
      taxIdNumber: "12-34",
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((i) => i.path)).toContainEqual([
      "taxIdNumber",
    ]);
  });

  it.each(["COMMERCIAL_REGISTRY", "BUSINESS_LICENSE", "NATIONAL_ID"] as const)(
    "refuses a tax number on %s",
    (kind) => {
      const result = CreateVerificationInput.safeParse({
        kind,
        documentKey: KEY,
        taxIdNumber: "123456789",
      });
      expect(result.success).toBe(false);
      expect(result.error?.issues.map((i) => i.path)).toContainEqual([
        "taxIdNumber",
      ]);
    },
  );

  it("needs both sides of a REPRESENTATIVE_ID", () => {
    expect(
      CreateVerificationInput.safeParse({
        kind: "REPRESENTATIVE_ID",
        documentKey: KEY,
      }).success,
    ).toBe(false);
    expect(
      CreateVerificationInput.safeParse({
        kind: "REPRESENTATIVE_ID",
        documentKey: KEY,
        backKey: BACK,
      }).success,
    ).toBe(true);
  });

  it.each(["REPRESENTATIVE_ID", "NATIONAL_ID"] as const)(
    "refuses the same upload as both sides of a %s",
    (kind) => {
      const result = CreateVerificationInput.safeParse({
        kind,
        documentKey: KEY,
        backKey: KEY,
      });
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]).toMatchObject({
        path: ["backKey"],
        message: "backKey must be a different upload from documentKey",
      });
    },
  );

  it.each([
    "TAX_ID",
    "BUSINESS_LICENSE",
    "AGENCY_CREDENTIALS",
    "COMMERCIAL_REGISTRY",
  ] as const)("treats %s as one-sided", (kind) => {
    const result = CreateVerificationInput.safeParse({
      kind,
      documentKey: KEY,
      backKey: BACK,
      ...(kind === "TAX_ID" ? { taxIdNumber: "123456789" } : {}),
    });
    expect(result.success).toBe(false);
  });

  it.each(["TAX_ID", "BUSINESS_LICENSE", "AGENCY_CREDENTIALS"] as const)(
    "takes %s as an uploaded document, never a link",
    (kind) => {
      const result = CreateVerificationInput.safeParse({
        kind,
        documentUrl: "https://drive.example/scan.pdf",
        ...(kind === "TAX_ID" ? { taxIdNumber: "123456789" } : {}),
      });
      expect(result.success).toBe(false);
    },
  );
});

describe("producer profile entityType", () => {
  const base = {
    companyName: "Nile Films",
    companyType: "studio",
    city: "Cairo",
    governorate: "Cairo",
  };

  it("is optional on create and update", () => {
    expect(CreateProducerProfileInput.parse(base).entityType).toBeUndefined();
    expect(
      CreateProducerProfileInput.parse({ ...base, entityType: "INDIVIDUAL" })
        .entityType,
    ).toBe("INDIVIDUAL");
    expect(
      UpdateProducerProfileInput.parse({ entityType: "COMPANY" }).entityType,
    ).toBe("COMPANY");
    expect(
      CreateProducerProfileInput.safeParse({ ...base, entityType: "PERSON" })
        .success,
    ).toBe(false);
  });

  it("is on the owner's view only", () => {
    expect(Object.keys(ProducerOwnView.shape)).toContain("entityType");
    expect(Object.keys(ProducerPublicView.shape)).not.toContain("entityType");
  });
});

describe("ProducerVerificationSummary", () => {
  it("parses the summary the endpoint returns", () => {
    expect(
      ProducerVerificationSummary.parse({
        state: "EXPIRED",
        approvedAt: "2025-12-12T10:00:00.000Z",
        expiresAt: "2026-12-12T10:00:00.000Z",
        missingKinds: ["COMMERCIAL_REGISTRY", "TAX_ID", "REPRESENTATIVE_ID"],
      }).state,
    ).toBe("EXPIRED");
  });
});
