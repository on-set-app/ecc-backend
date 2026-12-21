import {
  CreateProducerProfileInput,
  PRODUCER_LINK_MAX_LENGTH,
  PRODUCER_PORTFOLIO_LINKS_MAX,
  ProducerHttpsLink,
  ProducerOwnView,
  ProducerPublicView,
  UpdateProducerProfileInput,
} from "@shared";

// =============================================================================
// UX phase B3b — producer website and portfolio links (https only, bounded),
// the country (ISO 3166-1 alpha-2), and the governorate's wire rule.
// =============================================================================

const BASE = {
  companyName: "Nile Films",
  city: "Cairo",
  governorate: "Cairo",
  accountGroup: "AGENCY",
} as const;

const issuePaths = (r: { success: boolean; error?: unknown }): string[] =>
  r.success
    ? []
    : (r.error as { issues: { path: (string | number)[] }[] }).issues.map((i) =>
        i.path.join("."),
      );

/** A valid https link of exactly `length` characters. */
const linkOfLength = (length: number): string => {
  const prefix = "https://example.com/";
  return prefix + "a".repeat(length - prefix.length);
};

describe("website", () => {
  it.each([
    ["https://nilefilms.example", "https://nilefilms.example"],
    ["  https://nilefilms.example/about  ", "https://nilefilms.example/about"],
    // Older builds send whatever was typed: http is upgraded, not refused.
    ["http://nilefilms.example", "https://nilefilms.example"],
    ["HTTP://nilefilms.example/x", "https://nilefilms.example/x"],
  ])("stores %j as %j", (input, stored) => {
    const r = CreateProducerProfileInput.safeParse({ ...BASE, website: input });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.website).toBe(stored);
    // ProducerService holds a changed PATCH website to the same rule.
    expect(ProducerHttpsLink.parse(input)).toBe(stored);
  });

  it.each([
    "javascript:alert(1)",
    "ftp://nilefilms.example",
    "mailto:hello@nilefilms.example",
    "nilefilms.example",
    "https://",
    "",
  ])("refuses %j with the website path", (website) => {
    const r = CreateProducerProfileInput.safeParse({ ...BASE, website });
    expect(issuePaths(r)).toEqual(["website"]);
    expect(ProducerHttpsLink.safeParse(website).success).toBe(false);
  });

  it("keeps the old any-URL rule on update, value untouched", () => {
    // Older builds send the stored website back on every save; the service
    // compares it with the stored one before the https rule applies.
    for (const website of [
      "http://nilefilms.example",
      "ftp://nilefilms.example",
      `https://example.com/${"a".repeat(PRODUCER_LINK_MAX_LENGTH)}`,
    ]) {
      const r = UpdateProducerProfileInput.safeParse({ website });
      expect(r.success && r.data.website).toBe(website);
    }
    for (const website of ["nilefilms.example", "https://", ""]) {
      const r = UpdateProducerProfileInput.safeParse({ website });
      expect(issuePaths(r)).toEqual(["website"]);
    }
  });

  it("takes up to the length limit, and refuses one character more", () => {
    const ok = CreateProducerProfileInput.safeParse({
      ...BASE,
      website: linkOfLength(PRODUCER_LINK_MAX_LENGTH),
    });
    expect(ok.success).toBe(true);
    const long = CreateProducerProfileInput.safeParse({
      ...BASE,
      website: linkOfLength(PRODUCER_LINK_MAX_LENGTH + 1),
    });
    expect(issuePaths(long)).toEqual(["website"]);
  });

  it("is cleared by null on update only", () => {
    const r = UpdateProducerProfileInput.safeParse({ website: null });
    expect(r.success && r.data.website).toBeNull();
    expect(
      CreateProducerProfileInput.safeParse({ ...BASE, website: null }).success,
    ).toBe(false);
  });
});

describe("portfolioLinks", () => {
  it("takes up to five https links in order, upgrading http and dropping repeats", () => {
    const r = CreateProducerProfileInput.safeParse({
      ...BASE,
      portfolioLinks: [
        "https://vimeo.com/nile/reel",
        "http://youtube.com/watch?v=1",
        "https://vimeo.com/nile/reel",
        " https://behance.net/nile ",
      ],
    });
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.portfolioLinks).toEqual([
        "https://vimeo.com/nile/reel",
        "https://youtube.com/watch?v=1",
        "https://behance.net/nile",
      ]);
    }
  });

  it("refuses more than five links", () => {
    const links = Array.from(
      { length: PRODUCER_PORTFOLIO_LINKS_MAX + 1 },
      (_, i) => `https://example.com/${i}`,
    );
    const r = UpdateProducerProfileInput.safeParse({ portfolioLinks: links });
    expect(issuePaths(r)).toEqual(["portfolioLinks"]);
    expect(
      UpdateProducerProfileInput.safeParse({
        portfolioLinks: links.slice(0, PRODUCER_PORTFOLIO_LINKS_MAX),
      }).success,
    ).toBe(true);
  });

  it("refuses a bad link at its index", () => {
    const r = UpdateProducerProfileInput.safeParse({
      portfolioLinks: [
        "https://example.com/ok",
        "javascript:alert(1)",
        linkOfLength(PRODUCER_LINK_MAX_LENGTH + 1),
      ],
    });
    expect(issuePaths(r)).toEqual(["portfolioLinks.1", "portfolioLinks.2"]);
  });

  it("is cleared by null or [] on update; null is refused on create", () => {
    expect(UpdateProducerProfileInput.parse({ portfolioLinks: null })).toEqual({
      portfolioLinks: null,
    });
    expect(UpdateProducerProfileInput.parse({ portfolioLinks: [] })).toEqual({
      portfolioLinks: [],
    });
    expect(
      CreateProducerProfileInput.safeParse({ ...BASE, portfolioLinks: null })
        .success,
    ).toBe(false);
  });
});

describe("country", () => {
  it.each([
    ["EG", "EG"],
    ["eg", "EG"],
    [" sa ", "SA"],
    ["Ae", "AE"],
  ])("stores %j as %j", (input, stored) => {
    const r = UpdateProducerProfileInput.safeParse({ country: input });
    expect(r.success && r.data.country).toBe(stored);
  });

  it.each(["EGY", "Egypt", "XX", "", "E"])("refuses %j", (country) => {
    const r = CreateProducerProfileInput.safeParse({ ...BASE, country });
    expect(issuePaths(r)).toEqual(["country"]);
  });

  it("is optional and never null", () => {
    expect(CreateProducerProfileInput.safeParse(BASE).success).toBe(true);
    expect(
      UpdateProducerProfileInput.safeParse({ country: null }).success,
    ).toBe(false);
  });

  it("is not a way to send the phone: an unknown phone key is dropped", () => {
    const r = UpdateProducerProfileInput.safeParse({ phone: "+201000000000" });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data).not.toHaveProperty("phone");
  });
});

describe("governorate", () => {
  // The country is only known with the stored row: the server holds the
  // value to the list in Egypt and to the free-text rules elsewhere.
  it("takes any non-empty text, on create and update", () => {
    expect(
      CreateProducerProfileInput.safeParse({
        ...BASE,
        country: "AE",
        governorate: "Dubai",
      }).success,
    ).toBe(true);
    expect(
      UpdateProducerProfileInput.safeParse({ governorate: "Riyadh Province" })
        .success,
    ).toBe(true);
  });

  it("is still required on create and not empty", () => {
    const { governorate: _governorate, ...rest } = BASE;
    expect(issuePaths(CreateProducerProfileInput.safeParse(rest))).toEqual([
      "governorate",
    ]);
    expect(
      issuePaths(UpdateProducerProfileInput.safeParse({ governorate: "" })),
    ).toEqual(["governorate"]);
  });
});

describe("views", () => {
  const PUBLIC = {
    id: "p1",
    companyName: "Nile Films",
    companyType: "agency",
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
    accountGroup: "AGENCY",
    accountTypeKey: "CASTING_AGENCY",
    about: null,
    socialLinks: [],
  } as const;
  const OWN = {
    ...PUBLIC,
    city: "Cairo",
    memberSince: "2026-12-01T00:00:00.000Z",
    entityType: "COMPANY",
    contactName: null,
    jobTitle: null,
  } as const;

  it("keeps the new keys optional, so older payloads still parse", () => {
    expect(ProducerPublicView.safeParse(PUBLIC).success).toBe(true);
    expect(ProducerOwnView.safeParse(OWN).success).toBe(true);
  });

  it("carries country and portfolio links publicly, the phone on the owner's view only", () => {
    const pub = ProducerPublicView.parse({
      ...PUBLIC,
      country: "EG",
      portfolioLinks: ["https://vimeo.com/nile"],
      phone: "+201000000000",
    });
    expect(pub).toMatchObject({
      country: "EG",
      portfolioLinks: ["https://vimeo.com/nile"],
    });
    expect(pub).not.toHaveProperty("phone");
    expect(
      ProducerOwnView.parse({ ...OWN, phone: "+201000000000" }).phone,
    ).toBe("+201000000000");
  });
});
