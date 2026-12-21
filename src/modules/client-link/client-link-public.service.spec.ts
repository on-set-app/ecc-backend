// expo-server-sdk is ESM-only; NotificationSender pulls it in transitively.
jest.mock("expo-server-sdk", () => ({ Expo: class {} }));

import { ValidationError } from "../../common/errors/app-error";
import {
  fakeProjectAccess,
  type FakeProjectTeam,
} from "../../../test/helpers/project-access";

import {
  ClientLinkPublicService,
  formToPicks,
} from "./client-link-public.service";
import { DAY_MS } from "./client-link.constants";
import {
  ClientLinkPicksFullError,
  ClientLinkPicksLimitError,
} from "./client-link.errors";
import type { ClientLinkPageRow } from "./client-link.repository";
import { ClientLinkSigner } from "./client-link.signer";

// =============================================================================
// ClientLinkPublicService (R-19) with a mocked repository: the gate order
// (signature → open → PIN → per-entry), PIN counting and lock, picks
// validation, the hourly cap and the producer notification.
// =============================================================================

const NOW = new Date("2026-11-10T12:00:00.000Z");
const LINK_ID = "clxlinkid000000000000000001";

const signer = new ClientLinkSigner({
  auth: { accessSecret: "unit_test_access_secret_value_min_32_chars" },
  clientLinks: { baseUrl: "https://api.on-set.app" },
} as never);
const TOKEN = signer.tokenFor(LINK_ID);

function entry(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    position: 0,
    application: {
      id: `app-${id}`,
      status: "SHORTLISTED",
      selectedMediaIds: [`m-${id}`],
      talent: {
        id: `t-${id}`,
        displayName: `Talent ${id}`,
        stageName: null,
        dob: new Date("1995-01-01T00:00:00.000Z"),
        hideAge: false,
        city: "Cairo",
        governorate: "Cairo",
        locationPrecision: "CITY",
        heightCm: 170,
        isMinor: false,
        visibility: "PUBLIC",
        hiddenAt: null,
        deletedAt: null,
        blockedProducers: [] as string[],
        user: { deletedAt: null, suspendedAt: null },
        ...overrides,
      },
    },
  };
}

function link(overrides: Partial<ClientLinkPageRow> = {}): ClientLinkPageRow {
  return {
    id: LINK_ID,
    ownerUserId: "owner1",
    owner: { producerProfile: { id: "prod1" } },
    includePhotos: true,
    includeNotes: true,
    pin: null,
    pinAttempts: 0,
    pinLockedUntil: null,
    expiresAt: new Date(NOW.getTime() + DAY_MS),
    disabledAt: null,
    role: { title: "Lead" },
    project: {
      id: "p1",
      title: "Crossroads",
      deletedAt: null,
      hiddenAt: null,
      producerId: "prod1",
      producer: {
        companyName: "Nile Pictures",
        deletedAt: null,
        hiddenAt: null,
        user: { deletedAt: null, suspendedAt: null },
      },
    },
    entries: [entry("e1"), entry("e2", { blockedProducers: ["prod1"] })],
    ...overrides,
  } as ClientLinkPageRow;
}

/**
 * A link a team member made: `member1` (producer profile `prod-m`), an
 * EDITOR on the project unless the test changes the team.
 */
function memberLink(entries: ReturnType<typeof entry>[]) {
  return link({
    ownerUserId: "member1",
    owner: { producerProfile: { id: "prod-m" } },
    entries,
  } as Partial<ClientLinkPageRow>);
}

function setup(
  row: ClientLinkPageRow | null = link(),
  team: Partial<FakeProjectTeam> = {},
) {
  const { access, team: liveTeam } = fakeProjectAccess({
    projects: { p1: { producerId: "prod1", userId: "owner1" } },
    members: { "p1:member1": "EDITOR" },
    ...team,
  });
  const repo = {
    findForPage: jest.fn().mockResolvedValue(row),
    findPhotos: jest.fn().mockResolvedValue([
      {
        id: "m-e1",
        talentId: "t-e1",
        url: "https://example.test/media/talent/t-e1/image/a.jpg",
      },
    ]),
    findOwnerNotes: jest
      .fn()
      .mockResolvedValue([
        { applicationId: "app-e1", body: "Call her on 01012345678, great" },
      ]),
    latestSubmission: jest.fn().mockResolvedValue(null),
    recordView: jest.fn().mockResolvedValue(undefined),
    countSubmissions: jest.fn().mockResolvedValue(0),
    decidePin: jest.fn(),
    createSubmissionCapped: jest.fn().mockResolvedValue({
      kind: "ok",
      value: { id: "s1", createdAt: NOW, notify: true },
    }),
  };
  const r2 = {
    publicUrlFor: (key: string) => `https://example.test/media/${key}`,
    createPresignedGet: jest.fn(
      async ({ key }: { key: string }) => `https://r2.example/${key}?sig=1`,
    ),
  };
  const notifications = { send: jest.fn().mockResolvedValue(undefined) };
  const service = new ClientLinkPublicService(
    repo as never,
    signer,
    r2 as never,
    notifications as never,
    access,
  );
  return { service, repo, r2, notifications, team: liveTeam };
}

const noCookie = () => undefined;

beforeEach(() => jest.useFakeTimers({ now: NOW }));
afterEach(() => jest.useRealTimers());

describe("page", () => {
  it("is NOT FOUND for a bad signature, without touching the database", async () => {
    const { service, repo } = setup();
    const bad = `${LINK_ID}.${"A".repeat(22)}`;
    await expect(service.page(bad, noCookie, false)).resolves.toEqual({
      kind: "notFound",
    });
    expect(repo.findForPage).not.toHaveBeenCalled();
  });

  it("is EXPIRED (company only) when off or expired", async () => {
    const { service, repo } = setup(link({ disabledAt: NOW }));
    await expect(service.page(TOKEN, noCookie, false)).resolves.toEqual({
      kind: "expired",
      company: "Nile Pictures",
    });
    expect(repo.recordView).not.toHaveBeenCalled();
  });

  it("asks for the PIN without a valid cookie, and opens with one", async () => {
    const { service } = setup(link({ pin: "4821" }));
    const asked = await service.page(TOKEN, noCookie, false);
    expect(asked.kind).toBe("pin");
    const cookie = signer.pinCookie(LINK_ID, "4821");
    const opened = await service.page(TOKEN, () => cookie, false);
    expect(opened.kind).toBe("share");
  });

  it("drops blocked entries, signs media, redacts notes, counts the view", async () => {
    const { service, repo, r2 } = setup();
    const out = await service.page(TOKEN, noCookie, false);
    if (out.kind !== "share") throw new Error(out.kind);
    expect(out.model.entries.map((e) => e.entryId)).toEqual(["e1"]);
    const [e1] = out.model.entries;
    expect(e1.photoUrls).toEqual([
      "https://r2.example/talent/t-e1/image/a.jpg?sig=1",
    ]);
    expect(e1.notes[0]).not.toContain("01012345678");
    expect(r2.createPresignedGet).toHaveBeenCalledWith(
      expect.objectContaining({ ttlSeconds: 1800 }),
    );
    expect(out.mediaOrigins).toEqual(["https://r2.example"]);
    expect(repo.recordView).toHaveBeenCalledWith(LINK_ID, NOW, 30_000);
    expect(out.model.acceptsPicks).toBe(true);
  });

  it("UX phase B6: also drops talents who blocked the team member who made the link", async () => {
    const { service } = setup(
      memberLink([
        entry("e1"),
        entry("e2", { blockedProducers: ["prod1"] }),
        // Blocked after the link was made: the page reads it live.
        entry("e3", { blockedProducers: ["prod-m"] }),
      ]),
    );
    const out = await service.page(TOKEN, noCookie, false);
    if (out.kind !== "share") throw new Error(out.kind);
    expect(out.model.entries.map((e) => e.entryId)).toEqual(["e1"]);
  });

  it("skips photos and notes the link does not include", async () => {
    const { service, repo } = setup(
      link({ includePhotos: false, includeNotes: false }),
    );
    const out = await service.page(TOKEN, noCookie, false);
    if (out.kind !== "share") throw new Error(out.kind);
    expect(out.model.entries[0].photoUrls).toEqual([]);
    expect(repo.findPhotos).not.toHaveBeenCalled();
    expect(repo.findOwnerNotes).not.toHaveBeenCalled();
  });
});

describe("submitPin", () => {
  it("opens with the right PIN and a cookie that lives until expiry", async () => {
    const { service, repo } = setup(link({ pin: "4821" }));
    repo.decidePin.mockImplementation(
      async (
        _id: string,
        _now: Date,
        _policy: unknown,
        matches: (p: string) => boolean,
      ) =>
        matches("4821")
          ? { kind: "ok", pin: "4821" }
          : { kind: "wrong", attempts: 1 },
    );
    const out = await service.submitPin(TOKEN, "4821");
    expect(out).toEqual({
      kind: "open",
      cookie: {
        name: `cl_${LINK_ID}`,
        value: signer.pinCookie(LINK_ID, "4821"),
        maxAgeMs: DAY_MS,
      },
    });
    expect(repo.decidePin).toHaveBeenCalledWith(
      LINK_ID,
      NOW,
      { maxAttempts: 5, lockMs: 3_600_000 },
      expect.any(Function),
    );
    // The comparator the transaction uses is the typed PIN, constant time.
    const matches = repo.decidePin.mock.calls[0][3] as (p: string) => boolean;
    expect(matches("4821")).toBe(true);
    expect(matches("4822")).toBe(false);
  });

  it("reports tries left on a wrong PIN", async () => {
    const { service, repo } = setup(link({ pin: "4821" }));
    repo.decidePin.mockResolvedValue({ kind: "wrong", attempts: 2 });
    await expect(service.submitPin(TOKEN, "1111")).resolves.toMatchObject({
      kind: "retry",
      model: { state: { kind: "wrong", triesLeft: 3 } },
    });
  });

  it("shows the lock the transaction decided", async () => {
    const until = new Date(NOW.getTime() + 3_600_000);
    const { service, repo } = setup(link({ pin: "4821" }));
    repo.decidePin.mockResolvedValue({ kind: "locked", until });
    await expect(service.submitPin(TOKEN, "4821")).resolves.toMatchObject({
      model: { state: { kind: "locked", until } },
    });
  });

  it("does not count a malformed entry", async () => {
    const { service, repo } = setup(link({ pin: "4821" }));
    await service.submitPin(TOKEN, "12a");
    expect(repo.decidePin).not.toHaveBeenCalled();
  });
});

describe("submitPicks", () => {
  it("stores the visible picks and notifies the owner with the favourite count", async () => {
    const { service, repo, notifications } = setup();
    const out = await service.submitPicks(
      TOKEN,
      noCookie,
      {
        reviewerName: " Hany ",
        picks: [
          { entryId: "e1", favourite: true, comment: " yes " },
          { entryId: "e2", favourite: true },
        ],
      },
      true,
    );
    expect(out).toEqual({ kind: "sent", submittedAt: NOW });
    const [, reviewer, picks, , limits] =
      repo.createSubmissionCapped.mock.calls[0];
    expect(reviewer).toBe("Hany");
    // e2 blocked the producer: dropped, not an error.
    expect(picks).toEqual([{ entryId: "e1", favourite: true, comment: "yes" }]);
    expect(limits).toEqual({
      perWindow: 10,
      windowMs: 3_600_000,
      total: 50,
      notifyGapMs: 600_000,
    });
    expect(notifications.send).toHaveBeenCalledWith({
      type: "CLIENT_PICKS_RECEIVED",
      recipientUserId: "owner1",
      tokens: { role: "Lead", count: "1" },
      subjectType: "client_link",
      subjectId: LINK_ID,
      actionRoute: `/client-links/${LINK_ID}`,
    });
  });

  it("accepts the no-script form shape", async () => {
    const { service, repo } = setup();
    await service.submitPicks(
      TOKEN,
      noCookie,
      { reviewerName: "", "fav-e1": "1", "comment-e1": "nice" },
      false,
    );
    expect(repo.createSubmissionCapped.mock.calls[0][2]).toEqual([
      { entryId: "e1", favourite: true, comment: "nice" },
    ]);
  });

  it("refuses unknown or repeated entries and bad shapes", async () => {
    const { service } = setup();
    for (const body of [
      { picks: [{ entryId: "nope", favourite: true }] },
      {
        picks: [
          { entryId: "e1", favourite: true },
          { entryId: "e1", favourite: false },
        ],
      },
      { picks: [] },
      { picks: [{ entryId: "e1", favourite: true, comment: "x".repeat(501) }] },
      {
        reviewerName: "x".repeat(61),
        picks: [{ entryId: "e1", favourite: true }],
      },
    ]) {
      await expect(
        service.submitPicks(TOKEN, noCookie, body, true),
      ).rejects.toBeInstanceOf(ValidationError);
    }
  });

  it("needs the PIN cookie on a PIN link", async () => {
    const { service, repo } = setup(link({ pin: "4821" }));
    await expect(
      service.submitPicks(
        TOKEN,
        noCookie,
        { picks: [{ entryId: "e1", favourite: true }] },
        true,
      ),
    ).resolves.toEqual({ kind: "needsPin" });
    expect(repo.createSubmissionCapped).not.toHaveBeenCalled();
  });

  it("429s past the hourly cap and does not notify", async () => {
    const { service, repo, notifications } = setup();
    repo.createSubmissionCapped.mockResolvedValue({ kind: "limit" });
    await expect(
      service.submitPicks(
        TOKEN,
        noCookie,
        { picks: [{ entryId: "e1", favourite: false }] },
        true,
      ),
    ).rejects.toBeInstanceOf(ClientLinkPicksLimitError);
    expect(notifications.send).not.toHaveBeenCalled();
  });
});

describe("submitPicks — UX phase B6: a link a team member made", () => {
  const body = {
    picks: [
      { entryId: "e1", favourite: true },
      { entryId: "e3", favourite: true },
    ],
  };
  const entries = [entry("e1"), entry("e3", { blockedProducers: ["prod-m"] })];

  it("drops a talent who blocked the member and notifies the member", async () => {
    const { service, repo, notifications } = setup(memberLink(entries));
    await service.submitPicks(TOKEN, noCookie, body, true);
    expect(repo.createSubmissionCapped.mock.calls[0][2]).toEqual([
      { entryId: "e1", favourite: true, comment: null },
    ]);
    expect(notifications.send).toHaveBeenCalledWith(
      expect.objectContaining({ recipientUserId: "member1" }),
    );
  });

  it.each([
    ["removed from the team", {}],
    ["lowered to a reviewer", { "p1:member1": "REVIEWER" as const }],
  ])(
    "stores the picks but tells nobody once the member was %s",
    async (_label, members) => {
      const { service, repo, notifications } = setup(memberLink(entries), {
        members,
      });
      await expect(
        service.submitPicks(TOKEN, noCookie, body, true),
      ).resolves.toEqual({ kind: "sent", submittedAt: NOW });
      expect(repo.createSubmissionCapped).toHaveBeenCalled();
      expect(notifications.send).not.toHaveBeenCalled();
    },
  );
});

describe("submitPicks — caps and notification window", () => {
  const body = { picks: [{ entryId: "e1", favourite: true }] };

  it("stores silently inside the 10-minute notification window", async () => {
    const { service, repo, notifications } = setup();
    repo.createSubmissionCapped.mockResolvedValue({
      kind: "ok",
      value: { id: "s2", createdAt: NOW, notify: false },
    });
    await expect(
      service.submitPicks(TOKEN, noCookie, body, true),
    ).resolves.toEqual({ kind: "sent", submittedAt: NOW });
    expect(notifications.send).not.toHaveBeenCalled();
  });

  it("refuses with CLIENT_LINK_PICKS_FULL once the link took 50", async () => {
    const { service, repo, notifications } = setup();
    repo.createSubmissionCapped.mockResolvedValue({ kind: "full" });
    await expect(
      service.submitPicks(TOKEN, noCookie, body, true),
    ).rejects.toBeInstanceOf(ClientLinkPicksFullError);
    expect(notifications.send).not.toHaveBeenCalled();
  });

  it("renders a full link without the send bar", async () => {
    const { service, repo } = setup();
    repo.countSubmissions.mockResolvedValue(50);
    const out = await service.page(TOKEN, noCookie, false);
    if (out.kind !== "share") throw new Error(out.kind);
    expect(out.model.acceptsPicks).toBe(false);
  });
});

describe("formToPicks", () => {
  it("maps checkboxes and comments for the listed entries only", () => {
    expect(
      formToPicks(
        {
          reviewerName: "A",
          "fav-x": "1",
          "comment-y": "hi",
          "fav-z": "1",
          "comment-x": ["a", "b"],
        },
        ["x", "y"],
      ),
    ).toEqual({
      reviewerName: "A",
      picks: [
        { entryId: "x", favourite: true, comment: undefined },
        { entryId: "y", favourite: false, comment: "hi" },
      ],
    });
  });
});
