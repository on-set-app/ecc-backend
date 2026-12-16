import {
  defaultEntityTypeFor,
  PRODUCER_ACCOUNT_DEFAULT_TYPE_KEYS,
  PRODUCER_ACCOUNT_GROUPS,
  producerAccountGroup,
  producerAccountGroupMeta,
  producerAccountGroupOfCompanyType,
  ProducerAccountGroupValues,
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

describe("producer account groups (round 4 set 3)", () => {
  it("names the four groups in the contract's order", () => {
    expect(ProducerAccountGroupValues).toEqual([
      "AGENCY",
      "PRODUCTION_COMPANY",
      "INDEPENDENT",
      "BRAND",
    ]);
  });

  it("maps group ↔ companyType ↔ entityType ↔ default type in one table (contract §5.2)", () => {
    expect(
      PRODUCER_ACCOUNT_GROUPS.map((g) => [
        g.group,
        g.value,
        g.entityType,
        g.defaultTypeKey,
      ]),
    ).toEqual([
      ["PRODUCTION_COMPANY", "studio", "COMPANY", "MEDIA_PRODUCTION_HOUSE"],
      ["BRAND", "brand", "COMPANY", "BRAND"],
      ["AGENCY", "agency", "COMPANY", "ADVERTISING_AGENCY"],
      ["INDEPENDENT", "freelance", "INDIVIDUAL", "PRODUCER"],
    ]);
    expect([...ProducerAccountGroupValues].sort()).toEqual(
      PRODUCER_ACCOUNT_GROUPS.map((g) => g.group).sort(),
    );
  });

  it("looks a group up by its name or by its companyType", () => {
    for (const meta of PRODUCER_ACCOUNT_GROUPS) {
      expect(producerAccountGroupMeta(meta.group)).toBe(meta);
      expect(producerAccountGroupOfCompanyType(meta.value)).toBe(meta.group);
      expect(PRODUCER_ACCOUNT_DEFAULT_TYPE_KEYS[meta.group]).toBe(
        meta.defaultTypeKey,
      );
    }
    expect(producerAccountGroupOfCompanyType("production_house")).toBe(
      undefined,
    );
  });
});
