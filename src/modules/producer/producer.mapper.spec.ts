import type { ProducerProfile } from "@prisma/client";

import { TRUST_PAID_ATTESTATION_MIN_SAMPLE } from "@shared";

import { paidOnTimePctOf, toProducerPublicView } from "./producer.mapper";

function makeProfile(
  overrides: Partial<ProducerProfile> = {},
): ProducerProfile {
  const now = new Date("2026-01-01T00:00:00Z");
  return {
    hiddenAt: null,
    hiddenReason: null,
    hiddenBy: null,
    id: "p1",
    userId: "u1",
    companyName: "Phoenix Pictures",
    companyType: "studio",
    entityType: "COMPANY",
    verifiedAt: null,
    verificationExpiresAt: null,
    verifiedEntityType: null,
    verificationReminder30SentAt: null,
    verificationReminder7SentAt: null,
    city: "Cairo",
    governorate: "Cairo",
    website: null,
    logoUrl: null,
    foundedYear: null,
    verified: true,
    firstProjectApprovedAt: now,
    canSearchTalent: true,
    applicantsSeenAt: null,
    ratingAvg: null,
    ratingCount: 0,
    paidOnTimeCount: 0,
    paidAttestationCount: 0,
    // Round 4 set 3: account type and sign-up extras.
    accountGroup: "PRODUCTION_COMPANY",
    accountTypeKey: "MEDIA_PRODUCTION_HOUSE",
    contactName: null,
    jobTitle: null,
    about: null,
    socialLinks: [],
    country: "EG",
    portfolioLinks: [],
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    ...overrides,
  };
}

describe("paidOnTimePctOf", () => {
  it("returns null — not 0 — when nobody has attested", () => {
    // "0%" would read as "this producer never pays", which is a fabricated
    // accusation against someone who has simply never been asked.
    expect(
      paidOnTimePctOf({ paidOnTimeCount: 0, paidAttestationCount: 0 }),
    ).toBeNull();
  });

  it("returns null below the minimum sample even when every answer was yes", () => {
    // Below the threshold a single talent's answer is visible as a 100%/0%
    // swing, so the producer could work out who said it.
    const belowSample = TRUST_PAID_ATTESTATION_MIN_SAMPLE - 1;
    expect(
      paidOnTimePctOf({
        paidOnTimeCount: belowSample,
        paidAttestationCount: belowSample,
      }),
    ).toBeNull();
  });

  it("returns a percentage once the sample is large enough", () => {
    expect(
      paidOnTimePctOf({
        paidOnTimeCount: TRUST_PAID_ATTESTATION_MIN_SAMPLE,
        paidAttestationCount: TRUST_PAID_ATTESTATION_MIN_SAMPLE,
      }),
    ).toBe(100);
  });

  it("rounds to a whole percentage", () => {
    expect(
      paidOnTimePctOf({ paidOnTimeCount: 2, paidAttestationCount: 3 }),
    ).toBe(67);
  });

  it("reports 0 honestly when the sample is large enough and every answer was no", () => {
    // This 0 is a real measurement, unlike the null cases above.
    expect(
      paidOnTimePctOf({
        paidOnTimeCount: 0,
        paidAttestationCount: TRUST_PAID_ATTESTATION_MIN_SAMPLE,
      }),
    ).toBe(0);
  });
});

describe("toProducerPublicView trust surfaces", () => {
  it("defaults trust facts to empty when the caller did not look them up", () => {
    const view = toProducerPublicView(makeProfile());

    expect(view.referenceNumber).toBeNull();
    expect(view.verifiedAt).toBeNull();
    expect(view.projectsCount).toBe(0);
  });

  it("renders the checked licence number and date when supplied", () => {
    const view = toProducerPublicView(makeProfile(), {
      referenceNumber: "4471",
      verifiedAt: new Date("2026-06-12T00:00:00Z"),
      projectsCount: 7,
    });

    expect(view.referenceNumber).toBe("4471");
    expect(view.verifiedAt).toBe("2026-06-12T00:00:00.000Z");
    expect(view.projectsCount).toBe(7);
  });

  it("gates paidOnTimePct through the sample-size rule", () => {
    const view = toProducerPublicView(
      makeProfile({ paidOnTimeCount: 1, paidAttestationCount: 1 }),
    );
    expect(view.paidOnTimePct).toBeNull();
  });
});

// UX phase B3b: a website stored before the https rule is served only as an
// http(s) link; anything else stays stored and reads as null.
describe("toProducerPublicView website", () => {
  it.each([
    ["https://nile.example/about", "https://nile.example/about"],
    ["http://nile.example", "http://nile.example"],
    ["javascript:alert(1)", null],
    ["data:text/html,hello", null],
    ["ftp://files.nile.example", null],
    ["not a url", null],
    [null, null],
  ])("serves %j as %j", (website, served) => {
    expect(toProducerPublicView(makeProfile({ website })).website).toBe(served);
  });
});
