import { EgyptGovernorates } from "../taxonomy/egypt";
import { DiscoverRolesQuery } from "./discovery";
import { CreateProjectInput } from "./project";
import { CreateTalentProfileInput, TalentSearchQuery } from "./talent";

// Q2.9 (QA P-38): governorates are taxonomy keys everywhere they are written
// or filtered on. Labels are localised by the clients.
const yearsAgo = (years: number): string => {
  const d = new Date();
  d.setUTCFullYear(d.getUTCFullYear() - years);
  return d.toISOString();
};

describe("governorate as a taxonomy key", () => {
  it("accepts every key from the taxonomy on a talent profile", () => {
    for (const governorate of EgyptGovernorates) {
      const r = CreateTalentProfileInput.safeParse({
        displayName: "Salma",
        gender: "FEMALE",
        dob: yearsAgo(25),
        categories: ["ACTOR"],
        governorate,
      });
      expect(r.success).toBe(true);
    }
  });

  it("rejects an Arabic label or free text", () => {
    for (const governorate of ["الجيزة", "cairo ", "Nasr City"]) {
      expect(
        CreateProjectInput.safeParse({
          title: "Feature film",
          type: "FILM",
          description: "A long enough description for the schema to accept it.",
          city: "Cairo",
          governorate,
        }).success,
      ).toBe(false);
    }
  });

  it("filters take keys too", () => {
    expect(
      TalentSearchQuery.safeParse({ governorate: "South Sinai" }).success,
    ).toBe(true);
    expect(
      TalentSearchQuery.safeParse({ governorate: "جنوب سيناء" }).success,
    ).toBe(false);
    expect(
      DiscoverRolesQuery.safeParse({ governorate: "Red Sea" }).success,
    ).toBe(true);
  });
});
