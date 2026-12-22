import {
  COUNTRY_CODES,
  DEFAULT_COUNTRY_CODE,
  isCountryCode,
} from "./countries";

// UX phase B3b: the producer's country list (ISO 3166-1 alpha-2).

describe("COUNTRY_CODES", () => {
  it("holds the 249 assigned codes, each two upper-case letters, once", () => {
    expect(COUNTRY_CODES).toHaveLength(249);
    expect(new Set(COUNTRY_CODES).size).toBe(COUNTRY_CODES.length);
    for (const code of COUNTRY_CODES) expect(code).toMatch(/^[A-Z]{2}$/);
  });

  it("is sorted, so a diff of the list reads as one line per change", () => {
    expect([...COUNTRY_CODES].sort()).toEqual(COUNTRY_CODES);
  });

  it("includes the default and the region's codes", () => {
    expect(DEFAULT_COUNTRY_CODE).toBe("EG");
    for (const code of ["EG", "SA", "AE", "JO", "LB", "MA", "GB", "US"]) {
      expect(isCountryCode(code)).toBe(true);
    }
  });

  it.each(["eg", "EGY", "", "XX", "UK", "EU", "ZZ"])(
    "refuses %j (lower case, alpha-3, unassigned or reserved)",
    (value) => {
      expect(isCountryCode(value)).toBe(false);
    },
  );
});
