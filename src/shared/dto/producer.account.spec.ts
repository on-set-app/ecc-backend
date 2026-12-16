import {
  CreateProducerProfileInput,
  DiscoverRoleProducer,
  PRODUCER_ABOUT_MAX_LENGTH,
  PRODUCER_CONTACT_FIELD_MAX_LENGTH,
  ProducerOwnView,
  ProducerPublicView,
  ProducerSocialLinksInput,
  UpdateProducerProfileInput,
} from "@shared";

// =============================================================================
// Round 4 set 3 — producer sign-up extras (contract §5.1). The cross-field
// rules (group ↔ companyType ↔ entityType, the type's group, contact fields
// for organisations only) need the stored profile and the live type list, so
// the server checks them; the schemas only bound each field.
// =============================================================================

const BASE = {
  companyName: "Nile Films",
  city: "Cairo",
  governorate: "Cairo",
} as const;

describe("CreateProducerProfileInput — group or companyType", () => {
  it("takes accountGroup alone (new builds) or companyType alone (set-2 builds)", () => {
    expect(
      CreateProducerProfileInput.safeParse({ ...BASE, accountGroup: "AGENCY" })
        .success,
    ).toBe(true);
    expect(
      CreateProducerProfileInput.safeParse({ ...BASE, companyType: "studio" })
        .success,
    ).toBe(true);
    expect(
      CreateProducerProfileInput.safeParse({
        ...BASE,
        companyType: "agency",
        accountGroup: "AGENCY",
        accountTypeKey: "ADVERTISING_AGENCY",
      }).success,
    ).toBe(true);
  });

  it("refuses neither, naming accountGroup", () => {
    const result = CreateProducerProfileInput.safeParse(BASE);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0].path).toEqual(["accountGroup"]);
  });

  it("refuses an unknown group and a key outside 1..64", () => {
    expect(
      CreateProducerProfileInput.safeParse({ ...BASE, accountGroup: "STUDIO" })
        .success,
    ).toBe(false);
    for (const accountTypeKey of ["", "K".repeat(65)]) {
      expect(
        CreateProducerProfileInput.safeParse({
          ...BASE,
          accountGroup: "AGENCY",
          accountTypeKey,
        }).success,
      ).toBe(false);
    }
  });
});

describe("producer contact person, about and links", () => {
  const create = (patch: Record<string, unknown>) =>
    CreateProducerProfileInput.safeParse({
      ...BASE,
      accountGroup: "PRODUCTION_COMPANY",
      ...patch,
    });

  it("trims contactName and jobTitle and bounds them to 2..80", () => {
    const parsed = create({ contactName: "  Mona Adel ", jobTitle: " CEO " });
    expect(parsed.success && parsed.data).toMatchObject({
      contactName: "Mona Adel",
      jobTitle: "CEO",
    });
    for (const value of [
      "M",
      "  M  ",
      "x".repeat(PRODUCER_CONTACT_FIELD_MAX_LENGTH + 1),
    ]) {
      expect(create({ contactName: value }).success).toBe(false);
      expect(create({ jobTitle: value }).success).toBe(false);
    }
    expect(create({ contactName: "<b>Mona</b>" }).success).toBe(false);
  });

  it("trims about and caps it at 1000", () => {
    const parsed = create({ about: "  We make films.  " });
    expect(parsed.success && parsed.data.about).toBe("We make films.");
    expect(
      create({ about: "x".repeat(PRODUCER_ABOUT_MAX_LENGTH + 1) }).success,
    ).toBe(false);
  });

  it("lets an update clear contactName, jobTitle and about with null", () => {
    expect(
      UpdateProducerProfileInput.parse({
        contactName: null,
        jobTitle: null,
        about: null,
      }),
    ).toEqual({ contactName: null, jobTitle: null, about: null });
    expect(
      CreateProducerProfileInput.safeParse({ ...BASE, about: null }),
    ).toEqual(expect.objectContaining({ success: false }));
  });

  it("keeps every update field optional (a set-2 build sends none of them)", () => {
    expect(UpdateProducerProfileInput.parse({ city: "Giza" })).toEqual({
      city: "Giza",
    });
  });
});

describe("ProducerSocialLinksInput", () => {
  it("uses the talent rules, LINKEDIN included", () => {
    expect(
      ProducerSocialLinksInput.safeParse([
        { platform: "INSTAGRAM", url: "https://instagram.com/nilefilms" },
        { platform: "LINKEDIN", url: "https://linkedin.com/company/nile" },
      ]).success,
    ).toBe(true);
    expect(
      ProducerSocialLinksInput.safeParse([
        { platform: "INSTAGRAM", url: "https://example.com/nilefilms" },
      ]).success,
    ).toBe(false);
  });

  it("refuses WEBSITE (producers have `website`), naming the entry", () => {
    const result = ProducerSocialLinksInput.safeParse([
      { platform: "IMDB", url: "https://imdb.com/company/co1" },
      { platform: "WEBSITE", url: "https://nile.example" },
    ]);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0].path).toEqual([1, "platform"]);
  });

  it("is what create and update take", () => {
    const links = [{ platform: "WEBSITE", url: "https://nile.example" }];
    expect(create({ socialLinks: links }).success).toBe(false);
    expect(
      UpdateProducerProfileInput.safeParse({ socialLinks: links }).success,
    ).toBe(false);
    expect(UpdateProducerProfileInput.parse({ socialLinks: [] })).toEqual({
      socialLinks: [],
    });
  });

  function create(patch: Record<string, unknown>) {
    return CreateProducerProfileInput.safeParse({
      ...BASE,
      companyType: "studio",
      ...patch,
    });
  }
});

describe("producer views (round 4 set 3)", () => {
  const publicView = {
    id: "p1",
    companyName: "Nile Films",
    companyType: "studio",
    governorate: "Cairo",
    website: null,
    verified: false,
    logoUrl: null,
    foundedYear: null,
    ratingAvg: null,
    ratingCount: 0,
    referenceNumber: null,
    verifiedAt: null,
    projectsCount: 0,
    paidOnTimePct: null,
    accountGroup: "PRODUCTION_COMPANY",
    accountTypeKey: "MEDIA_PRODUCTION_HOUSE",
    about: null,
    socialLinks: [],
  };

  it("adds the account and profile fields to the public and discover views", () => {
    expect(ProducerPublicView.parse(publicView)).toEqual(publicView);
    expect(Object.keys(DiscoverRoleProducer.shape)).toEqual(
      expect.arrayContaining([
        "accountGroup",
        "accountTypeKey",
        "about",
        "socialLinks",
      ]),
    );
  });

  it("keeps the contact person off the public views, on the owner's", () => {
    for (const shape of [
      ProducerPublicView.shape,
      DiscoverRoleProducer.shape,
    ]) {
      expect(shape).not.toHaveProperty("contactName");
      expect(shape).not.toHaveProperty("jobTitle");
    }
    expect(ProducerOwnView.shape).toHaveProperty("contactName");
    expect(ProducerOwnView.shape).toHaveProperty("jobTitle");
  });
});
