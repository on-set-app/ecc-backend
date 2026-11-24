import {
  MISSING_PUBLISHED_LOCATION,
  publishedCity,
  publishedGovernorate,
  publishedLocation,
} from "./published-location";

describe("published location narrowing (decision 6)", () => {
  it("passes a stored location through untouched", () => {
    expect(publishedLocation({ city: "Maadi", governorate: "Cairo" })).toEqual({
      city: "Maadi",
      governorate: "Cairo",
    });
  });

  it("never lets a null reach a public contract", () => {
    // Unreachable past submit; the fallback is explicit so a data bug shows
    // as a blank line, not as a null the apps were never told about.
    expect(publishedLocation({ city: null, governorate: null })).toEqual({
      city: MISSING_PUBLISHED_LOCATION,
      governorate: MISSING_PUBLISHED_LOCATION,
    });
    expect(publishedCity(null)).toBe("");
    expect(publishedGovernorate(null)).toBe("");
  });
});
