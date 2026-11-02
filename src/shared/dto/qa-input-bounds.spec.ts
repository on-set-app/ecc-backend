import {
  CreateProducerProfileInput,
  UpdateProducerProfileInput,
} from "./producer";
import { CreateTalentProfileInput, UpdateTalentProfileInput } from "./talent";
import { CreateVerificationInput } from "./verification";

// =============================================================================
// QA 2026-11-02 — unbounded arrays, javascript: URLs, bidi controls and HTML
// in names that render on other people's screens.
// =============================================================================

const yearsAgo = (years: number): string => {
  const d = new Date();
  d.setUTCFullYear(d.getUTCFullYear() - years);
  return d.toISOString();
};

const TALENT = {
  displayName: "Salma",
  gender: "FEMALE",
  dob: yearsAgo(25),
  categories: ["ACTOR"],
  governorate: "Cairo",
} as const;

const PRODUCER = {
  companyName: "Nile Films",
  companyType: "studio",
  city: "Cairo",
  governorate: "Cairo",
} as const;

describe("talent skills and languages are bounded", () => {
  it.each([
    ["an over-long skill", { skills: ["x".repeat(61)] }],
    ["an empty skill", { skills: ["  "] }],
    [
      "too many languages",
      { languages: Array.from({ length: 21 }, (_, i) => `l${i}`) },
    ],
    ["an over-long language", { languages: ["y".repeat(41)] }],
  ])("rejects %s on create and update", (_label, patch) => {
    expect(
      CreateTalentProfileInput.safeParse({ ...TALENT, ...patch }).success,
    ).toBe(false);
    expect(UpdateTalentProfileInput.safeParse(patch).success).toBe(false);
  });

  it("accepts ordinary lists", () => {
    expect(
      CreateTalentProfileInput.safeParse({
        ...TALENT,
        skills: ["تمثيل", "غناء"],
        languages: ["ARABIC", "ENGLISH"],
      }).success,
    ).toBe(true);
  });
});

describe("names on other people's screens", () => {
  it("strips bidi overrides from displayName", () => {
    const r = CreateTalentProfileInput.parse({
      ...TALENT,
      displayName: "Sal‮ma⁦",
    });
    expect(r.displayName).toBe("Salma");
  });

  it.each(["<b>Salma</b>", "Salma<script>", "<img src=x onerror=1>"])(
    "rejects HTML in displayName %j",
    (displayName) => {
      expect(
        CreateTalentProfileInput.safeParse({ ...TALENT, displayName }).success,
      ).toBe(false);
      expect(UpdateTalentProfileInput.safeParse({ displayName }).success).toBe(
        false,
      );
    },
  );

  it("strips bidi controls and rejects HTML in companyName", () => {
    expect(
      CreateProducerProfileInput.parse({
        ...PRODUCER,
        companyName: "‮Nile Films",
      }).companyName,
    ).toBe("Nile Films");
    expect(
      CreateProducerProfileInput.safeParse({
        ...PRODUCER,
        companyName: "<a href=x>Nile</a>",
      }).success,
    ).toBe(false);
    expect(
      UpdateProducerProfileInput.safeParse({ companyName: "<i>x</i>" }).success,
    ).toBe(false);
  });
});

describe("verification documentUrl", () => {
  it.each(["javascript:alert(1)", "data:text/html,hi", "ftp://x.test/a"])(
    "rejects %j",
    (documentUrl) => {
      expect(
        CreateVerificationInput.safeParse({
          kind: "PORTFOLIO_URL",
          documentUrl,
        }).success,
      ).toBe(false);
    },
  );

  it("accepts https", () => {
    expect(
      CreateVerificationInput.safeParse({
        kind: "PORTFOLIO_URL",
        documentUrl: "https://imdb.com/name/nm1",
      }).success,
    ).toBe(true);
  });
});
