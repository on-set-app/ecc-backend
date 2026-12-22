import {
  entryAudience,
  isEntryVisible,
  isLinkOpen,
  isSafeMediaUrl,
  isTalentMediaKey,
  linkProducerIds,
  linkStatus,
  mediaKeyFromPublicUrl,
  originsOf,
  publicAge,
  publicLocation,
  publicTalentName,
  type EntryApplicationRow,
  type EntryTalentRow,
} from "./client-link.eligibility";
import type { PolicyProfile } from "../verification/producer-verification.policy";

// =============================================================================
// Decision 5: who may appear, re-checked per request; and link states.
// =============================================================================

const NOW = new Date("2026-11-10T12:00:00.000Z");
const PRODUCER = "prod1";
// UX phase B3a: whose link it is, and whether that producer is verified now
// (UX phase B6: the link's producers, see entryAudience).
const UNVERIFIED = { producerIds: [PRODUCER], producerVerified: false };
const VERIFIED = { producerIds: [PRODUCER], producerVerified: true };

function talent(overrides: Partial<EntryTalentRow> = {}): EntryTalentRow {
  return {
    id: "t1",
    displayName: "Sara Mansour",
    stageName: null,
    dob: new Date("1997-01-15T00:00:00.000Z"),
    hideAge: false,
    city: "Zamalek",
    governorate: "Cairo",
    locationPrecision: "CITY",
    heightCm: 168,
    isMinor: false,
    visibility: "PUBLIC",
    hiddenAt: null,
    deletedAt: null,
    blockedProducers: [],
    user: { deletedAt: null, suspendedAt: null },
    ...overrides,
  };
}

function app(
  overrides: Partial<EntryApplicationRow> = {},
  t: Partial<EntryTalentRow> = {},
): EntryApplicationRow {
  return {
    id: "a1",
    status: "SHORTLISTED",
    selectedMediaIds: [],
    talent: talent(t),
    ...overrides,
  };
}

describe("isEntryVisible", () => {
  it("shows a live application by a standing talent", () => {
    expect(isEntryVisible(app(), UNVERIFIED)).toBe(true);
    expect(isEntryVisible(app({ status: "SUBMITTED" }), UNVERIFIED)).toBe(true);
  });

  it.each<[string, EntryApplicationRow]>([
    ["withdrawn", app({ status: "WITHDRAWN" })],
    ["talent deleted", app({}, { deletedAt: NOW })],
    [
      "account deleted",
      app({}, { user: { deletedAt: NOW, suspendedAt: null } }),
    ],
    [
      "account suspended",
      app({}, { user: { deletedAt: null, suspendedAt: NOW } }),
    ],
    ["profile moderated", app({}, { hiddenAt: NOW })],
    ["profile hidden", app({}, { visibility: "HIDDEN" })],
    // UX phase B3a: the old value behaves as HIDDEN.
    [
      "profile applications-only (old value)",
      app({}, { visibility: "APPLICATIONS_ONLY" }),
    ],
    ["minor", app({}, { isMinor: true })],
    [
      "under 18 by date of birth, flag unset",
      app(
        {},
        {
          isMinor: false,
          dob: new Date(Date.UTC(new Date().getUTCFullYear() - 16, 0, 1)),
        },
      ),
    ],
    ["blocked this producer", app({}, { blockedProducers: ["x", PRODUCER] })],
  ])("drops out when %s, verified producer or not", (_label, row) => {
    expect(isEntryVisible(row, UNVERIFIED)).toBe(false);
    expect(isEntryVisible(row, VERIFIED)).toBe(false);
  });

  // UX phase B3a: the link shows what the producer's own listing shows.
  it("shows a verified-producers-only applicant only while the producer is verified", () => {
    const row = app({}, { visibility: "VERIFIED_PRODUCERS" });
    expect(isEntryVisible(row, VERIFIED)).toBe(true);
    expect(isEntryVisible(row, UNVERIFIED)).toBe(false);
  });

  it("ignores blocks of other producers", () => {
    expect(
      isEntryVisible(app({}, { blockedProducers: ["other"] }), UNVERIFIED),
    ).toBe(true);
  });

  it("UX phase B6: drops out when the talent blocked any of the link's producers", () => {
    const row = app({}, { blockedProducers: ["pr-member"] });
    expect(
      isEntryVisible(row, {
        producerIds: [PRODUCER, "pr-member"],
        producerVerified: true,
      }),
    ).toBe(false);
    expect(isEntryVisible(row, VERIFIED)).toBe(true);
  });
});

describe("linkProducerIds (UX phase B6)", () => {
  it("is the project's producer, plus the creator's own when they are a team member", () => {
    expect(
      linkProducerIds({
        project: { producerId: PRODUCER },
        owner: { producerProfile: { id: PRODUCER } },
      }),
    ).toEqual([PRODUCER]);
    expect(
      linkProducerIds({
        project: { producerId: PRODUCER },
        owner: { producerProfile: { id: "pr-member" } },
      }),
    ).toEqual([PRODUCER, "pr-member"]);
    expect(
      linkProducerIds({
        project: { producerId: PRODUCER },
        owner: { producerProfile: null },
      }),
    ).toEqual([PRODUCER]);
  });
});

describe("entryAudience", () => {
  const producer: PolicyProfile = {
    entityType: "INDIVIDUAL",
    verified: true,
    verifiedAt: new Date("2026-10-01T00:00:00.000Z"),
    verificationExpiresAt: null,
    verifiedEntityType: "INDIVIDUAL",
  };

  const link = (
    projectProducer: PolicyProfile,
    creator: (PolicyProfile & { id: string }) | null = null,
  ) => ({
    project: { producerId: PRODUCER, producer: projectProducer },
    owner: { producerProfile: creator },
  });

  it("is verified while the producer's approval is live", () => {
    expect(entryAudience(link(producer), NOW)).toEqual(VERIFIED);
    expect(
      entryAudience(link(producer, { ...producer, id: PRODUCER }), NOW),
    ).toEqual(VERIFIED);
  });

  it.each<[string, Partial<PolicyProfile>]>([
    ["never verified", { verified: false, verifiedAt: null }],
    [
      "approval expired",
      { verificationExpiresAt: new Date("2026-11-01T00:00:00.000Z") },
    ],
  ])("is unverified when %s", (_label, change) => {
    expect(entryAudience(link({ ...producer, ...change }), NOW)).toEqual(
      UNVERIFIED,
    );
  });

  it("UX phase B6: a team member's link needs both producers verified, and lists both", () => {
    const unverified = { ...producer, verified: false, verifiedAt: null };
    expect(
      entryAudience(link(producer, { ...producer, id: "pr-member" }), NOW),
    ).toEqual({ producerIds: [PRODUCER, "pr-member"], producerVerified: true });
    expect(
      entryAudience(link(producer, { ...unverified, id: "pr-member" }), NOW),
    ).toEqual({
      producerIds: [PRODUCER, "pr-member"],
      producerVerified: false,
    });
    expect(
      entryAudience(link(unverified, { ...producer, id: "pr-member" }), NOW),
    ).toMatchObject({ producerVerified: false });
  });
});

describe("public talent fields", () => {
  it("prefers the stage name", () => {
    expect(publicTalentName(talent())).toBe("Sara Mansour");
    expect(publicTalentName(talent({ stageName: "  Sara M " }))).toBe("Sara M");
    expect(publicTalentName(talent({ stageName: "   " }))).toBe("Sara Mansour");
  });

  it("gives age in years, or nothing when the talent hides it", () => {
    expect(publicAge(talent())).toBeGreaterThanOrEqual(29);
    expect(publicAge(talent({ hideAge: true }))).toBeNull();
  });

  it("honours location precision", () => {
    expect(publicLocation(talent())).toBe("Zamalek");
    expect(publicLocation(talent({ locationPrecision: "GOVERNORATE" }))).toBe(
      "Cairo",
    );
  });
});

describe("link state", () => {
  const owner = {
    project: {
      deletedAt: null,
      hiddenAt: null,
      producer: {
        deletedAt: null,
        hiddenAt: null,
        user: { deletedAt: null, suspendedAt: null },
      },
    },
  };
  const later = new Date(NOW.getTime() + 60_000);

  it("is OFF before EXPIRED, else ACTIVE", () => {
    expect(linkStatus({ disabledAt: null, expiresAt: later }, NOW)).toBe(
      "ACTIVE",
    );
    expect(linkStatus({ disabledAt: null, expiresAt: NOW }, NOW)).toBe(
      "EXPIRED",
    );
    expect(linkStatus({ disabledAt: NOW, expiresAt: NOW }, NOW)).toBe("OFF");
  });

  it("is open only while active and the project and producer still stand", () => {
    const base = { disabledAt: null, expiresAt: later, ...owner };
    expect(isLinkOpen(base, NOW)).toBe(true);
    expect(isLinkOpen({ ...base, disabledAt: NOW }, NOW)).toBe(false);
    expect(
      isLinkOpen(
        { ...base, project: { ...owner.project, hiddenAt: NOW } },
        NOW,
      ),
    ).toBe(false);
    expect(
      isLinkOpen(
        {
          ...base,
          project: {
            ...owner.project,
            producer: {
              ...owner.project.producer,
              user: { deletedAt: null, suspendedAt: NOW },
            },
          },
        },
        NOW,
      ),
    ).toBe(false);
  });
});

describe("isTalentMediaKey", () => {
  it("accepts only keys under the talent's own prefix, with no odd segments", () => {
    expect(isTalentMediaKey("talent/t1/image/a.jpg", "t1")).toBe(true);
    expect(isTalentMediaKey("talent/t1/video/x.mp4", "t1")).toBe(true);
    expect(isTalentMediaKey("talent/t2/image/a.jpg", "t1")).toBe(false);
    expect(isTalentMediaKey("talent/t10/image/a.jpg", "t1")).toBe(false);
    expect(isTalentMediaKey("talent/t1/../t2/image/a.jpg", "t1")).toBe(false);
    expect(isTalentMediaKey("talent/t1//a.jpg", "t1")).toBe(false);
    expect(isTalentMediaKey("producer/p1/logo/a.png", "t1")).toBe(false);
    expect(isTalentMediaKey("talent//image/a.jpg", "")).toBe(false);
  });
});

describe("media helpers", () => {
  const base = "https://media.example/";

  it("recovers the key only from our own public URLs", () => {
    expect(mediaKeyFromPublicUrl(`${base}talents/t1/a.jpg`, base)).toBe(
      "talents/t1/a.jpg",
    );
    expect(
      mediaKeyFromPublicUrl(
        `${base}${encodeURIComponent("talents/t1/a.jpg")}`,
        base,
      ),
    ).toBe("talents/t1/a.jpg");
    expect(
      mediaKeyFromPublicUrl("https://evil.example/a.jpg", base),
    ).toBeNull();
    expect(mediaKeyFromPublicUrl(`${base}../secret`, base)).toBeNull();
    expect(mediaKeyFromPublicUrl(base, base)).toBeNull();
  });

  it("accepts only http(s) URLs and lists distinct origins", () => {
    expect(isSafeMediaUrl("https://a.example/x")).toBe(true);
    expect(isSafeMediaUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeMediaUrl("not a url")).toBe(false);
    expect(
      originsOf([
        "https://b.example/1",
        "https://a.example/2",
        "https://b.example/3",
        "x",
      ]),
    ).toEqual(["https://a.example", "https://b.example"]);
  });
});
