import { ValidationError } from "../../common/errors/app-error";

import {
  assertLinkKeepsPhoneHidden,
  assertPortfolioKeepsPhoneHidden,
  producerPlaceFields,
} from "./producer-profile.rules";

// UX phase B3b: the place and link rules ProducerService applies.

function issuePath(run: () => unknown): unknown {
  try {
    run();
  } catch (err) {
    expect(err).toBeInstanceOf(ValidationError);
    const { issues } = (err as ValidationError).params as {
      issues: { path: unknown }[];
    };
    return issues[0]?.path;
  }
  throw new Error("expected a ValidationError");
}

const ABROAD = { country: "AE", governorate: "Dubai", city: "Al Barsha" };
const CAIRO = { country: "EG", governorate: "Cairo", city: "Nasr City" };

describe("producerPlaceFields", () => {
  describe("in Egypt", () => {
    it("takes a governorate from the list on create (EG by default)", () => {
      expect(
        producerPlaceFields({ governorate: "Giza", city: "Dokki" }, null),
      ).toEqual({ governorate: "Giza", city: "Dokki" });
    });

    it.each([
      ["create", null],
      ["update", CAIRO],
    ] as const)("refuses a governorate off the list on %s", (_, current) => {
      expect(
        issuePath(() =>
          producerPlaceFields({ governorate: "Dubai", city: "x" }, current),
        ),
      ).toEqual(["governorate"]);
    });

    it("leaves out what an update does not send", () => {
      expect(producerPlaceFields({}, CAIRO)).toEqual({});
    });
  });

  describe("outside Egypt", () => {
    it("takes free text on create, cleaned, trimmed and redacted", () => {
      expect(
        producerPlaceFields(
          {
            country: "AE",
            governorate: " \u202EDubai\u200B ",
            city: "Al Barsha, call 01012345678",
          },
          null,
        ),
      ).toEqual({ governorate: "Dubai", city: "Al Barsha, call [hidden]" });
    });

    it.each([
      ["governorate", { governorate: "\u200B\u2066 \u2069" }],
      ["governorate", { governorate: "x".repeat(81) }],
      ["city", { city: "\u0007\u200D" }],
      ["city", { city: "y".repeat(81) }],
    ] as const)("refuses %s %j", (field, sent) => {
      expect(
        issuePath(() =>
          producerPlaceFields(
            { country: "AE", governorate: "Dubai", city: "Deira", ...sent },
            null,
          ),
        ),
      ).toEqual([field]);
    });

    it("takes 80 characters", () => {
      const long = "z".repeat(80);
      expect(
        producerPlaceFields({ governorate: long, city: long }, ABROAD),
      ).toEqual({ governorate: long, city: long });
    });

    it("leaves a stored value sent back unchanged as it is (older builds)", () => {
      const stored = { ...ABROAD, governorate: "x".repeat(90) };
      expect(
        producerPlaceFields(
          { governorate: stored.governorate, city: " Al Barsha " },
          stored,
        ),
      ).toEqual({});
    });

    it("cleans a changed value with the stored country", () => {
      expect(
        producerPlaceFields({ governorate: "Sharjah\u200B" }, ABROAD),
      ).toEqual({ governorate: "Sharjah" });
    });

    it("keeps an Egyptian governorate when the profile moves abroad", () => {
      expect(producerPlaceFields({ country: "AE" }, CAIRO)).toEqual({});
    });
  });

  describe("moving to Egypt", () => {
    it("refuses when no governorate from the list is sent or stored", () => {
      expect(
        issuePath(() => producerPlaceFields({ country: "EG" }, ABROAD)),
      ).toEqual(["governorate"]);
      expect(
        issuePath(() =>
          producerPlaceFields({ country: "EG", governorate: "Dubai" }, ABROAD),
        ),
      ).toEqual(["governorate"]);
    });

    it("takes a governorate from the list", () => {
      expect(
        producerPlaceFields(
          { country: "EG", governorate: "Alexandria" },
          ABROAD,
        ),
      ).toEqual({ governorate: "Alexandria" });
    });

    it("takes the move alone when the stored governorate is on the list", () => {
      expect(
        producerPlaceFields(
          { country: "EG" },
          { ...ABROAD, governorate: "Cairo" },
        ),
      ).toEqual({});
    });
  });
});

describe("phone links", () => {
  it("refuses a portfolio link at its index", () => {
    expect(
      issuePath(() =>
        assertPortfolioKeepsPhoneHidden([
          "https://vimeo.com/76979871",
          "https://wa.me/201012345678",
        ]),
      ),
    ).toEqual(["portfolioLinks", 1]);
  });

  it("takes ordinary links and no links", () => {
    expect(() =>
      assertPortfolioKeepsPhoneHidden(["https://vimeo.com/1012345678"]),
    ).not.toThrow();
    expect(() => assertPortfolioKeepsPhoneHidden(undefined)).not.toThrow();
    expect(() => assertPortfolioKeepsPhoneHidden(null)).not.toThrow();
  });

  it("refuses a website at its path", () => {
    expect(
      issuePath(() =>
        assertLinkKeepsPhoneHidden("https://t.me/+201012345678", ["website"]),
      ),
    ).toEqual(["website"]);
  });
});
