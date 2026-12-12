import {
  defaultEntityTypeFor,
  PRODUCER_ACCOUNT_GROUPS,
  producerAccountGroup,
  ProducerCompanyTypeValues,
} from "@shared";

describe("producer account groups (round 4 set 2)", () => {
  it("labels every companyType, in picker order", () => {
    expect(PRODUCER_ACCOUNT_GROUPS.map((g) => g.value)).toEqual([
      "studio",
      "brand",
      "agency",
      "freelance",
    ]);
    expect([...ProducerCompanyTypeValues].sort()).toEqual(
      PRODUCER_ACCOUNT_GROUPS.map((g) => g.value).sort(),
    );
  });

  it("carries the owner's labels in English and Arabic", () => {
    expect(
      PRODUCER_ACCOUNT_GROUPS.map((g) => [g.value, g.label.en, g.label.ar]),
    ).toEqual([
      ["studio", "Production company", "شركة إنتاج"],
      ["brand", "Brand", "علامة تجارية"],
      ["agency", "Agency", "وكالة"],
      ["freelance", "Independent professional", "محترف مستقل"],
    ]);
  });

  it("defaults freelance to INDIVIDUAL and everything else to COMPANY", () => {
    expect(defaultEntityTypeFor("freelance")).toBe("INDIVIDUAL");
    expect(defaultEntityTypeFor("studio")).toBe("COMPANY");
    expect(defaultEntityTypeFor("brand")).toBe("COMPANY");
    expect(defaultEntityTypeFor("agency")).toBe("COMPANY");
    expect(defaultEntityTypeFor("production_house")).toBe("COMPANY");
    expect(producerAccountGroup("production_house")).toBeUndefined();
  });
});
