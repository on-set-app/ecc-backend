import { CLIENT_LINK_MAX_ENTRIES, CreateClientLinkInput } from "@shared";

import { fakeProjectAccess } from "../../../test/helpers/project-access";
import { NotFoundError } from "../../common/errors/app-error";

import {
  ClientLinkApplicationsInvalidError,
  ClientLinkEntryLimitError,
  ClientLinkLimitError,
  ClientLinkProjectNotLiveError,
} from "./client-link.errors";
import { DAY_MS } from "./client-link.constants";
import type { ClientLinkViewRow } from "./client-link.repository";
import {
  ClientLinkService,
  extendedExpiry,
  generatePin,
} from "./client-link.service";
import { ClientLinkSigner } from "./client-link.signer";

// =============================================================================
// ClientLinkService (R-18): ownership 404s, create rules and caps, PATCH
// semantics (off / on / extend from max(now, expiry), cap on reactivation).
// =============================================================================

const NOW = new Date("2026-11-10T12:00:00.000Z");

function testSigner(): ClientLinkSigner {
  return new ClientLinkSigner({
    auth: { accessSecret: "unit_test_access_secret_value_min_32_chars" },
    clientLinks: { baseUrl: "https://api.on-set.app" },
  } as never);
}

function visibleEntry(
  over: { status?: string } = {},
): ClientLinkViewRow["entries"][number] {
  return {
    application: {
      id: "a1",
      status: (over.status ?? "SHORTLISTED") as never,
      selectedMediaIds: [],
      talent: {
        id: "t1",
        displayName: "Sara",
        stageName: null,
        dob: new Date("1995-01-01T00:00:00.000Z"),
        hideAge: false,
        city: "Cairo",
        governorate: "Cairo",
        locationPrecision: "CITY",
        heightCm: null,
        isMinor: false,
        visibility: "PUBLIC",
        hiddenAt: null,
        deletedAt: null,
        blockedProducers: [],
        user: { deletedAt: null, suspendedAt: null },
      },
    },
  };
}

/** UX phase B3a: an unverified producer's verification columns. */
const PRODUCER_POLICY = {
  entityType: "INDIVIDUAL",
  verified: false,
  verifiedAt: null,
  verificationExpiresAt: null,
  verifiedEntityType: null,
} as const;

function viewRow(
  overrides: Partial<ClientLinkViewRow> = {},
): ClientLinkViewRow {
  return {
    id: "clxlinkid000000000000000001",
    projectId: "p1",
    roleId: "r1",
    ownerUserId: "u1",
    name: "Director cut",
    includePhotos: true,
    includeNotes: false,
    pin: null,
    pinAttempts: 0,
    pinLockedUntil: null,
    expiresAt: new Date(NOW.getTime() + 7 * DAY_MS),
    disabledAt: null,
    viewCount: 0,
    lastViewedAt: null,
    latestSubmissionAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    picksNotifiedAt: null,
    role: { title: "Lead" },
    _count: { entries: 2 },
    // UX phase B3a: the producer's verification decides who is listed.
    project: { producerId: "prod1", producer: PRODUCER_POLICY },
    // UX phase B6: the link's creator, here the owner.
    owner: { producerProfile: { id: "prod1", ...PRODUCER_POLICY } },
    entries: [visibleEntry(), visibleEntry({ status: "WITHDRAWN" })],
    ...overrides,
  };
}

/** A findApplicationsOnRole row. */
function onRole(id: string, status: string, blockedProducers: string[] = []) {
  return { id, status, talent: { blockedProducers } };
}

function setup() {
  const repo = {
    findProject: jest.fn().mockResolvedValue({
      id: "p1",
      producerId: "prod1",
      firstPublishedAt: NOW,
      hiddenAt: null,
    }),
    findRoleInProject: jest.fn().mockResolvedValue({ id: "r1" }),
    findApplicationsOnRole: jest
      .fn()
      .mockResolvedValue([
        onRole("a1", "SHORTLISTED"),
        onRole("a2", "SUBMITTED"),
      ]),
    findProducerIdOf: jest.fn(async (userId: string) =>
      userId === "u1" ? "prod1" : `prod-${userId}`,
    ),
    createCapped: jest.fn().mockResolvedValue({ kind: "ok", value: viewRow() }),
    listForProject: jest.fn().mockResolvedValue([viewRow()]),
    findLink: jest.fn().mockResolvedValue(viewRow()),
    update: jest.fn().mockResolvedValue(viewRow()),
    updateCapped: jest.fn().mockResolvedValue({ kind: "ok", value: viewRow() }),
    findDetail: jest.fn(),
  };
  // UX phase B6: p1 is u1's; no team members unless a test adds one.
  const { access, team } = fakeProjectAccess({
    projects: { p1: { producerId: "prod1", userId: "u1" } },
  });
  const service = new ClientLinkService(repo as never, testSigner(), access);
  return { service, repo, team };
}

const input = (over: Record<string, unknown> = {}) =>
  CreateClientLinkInput.parse({
    name: "Director cut",
    roleId: "r1",
    applicationIds: ["a1", "a2"],
    ...over,
  });

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
});
afterEach(() => {
  jest.useRealTimers();
});

describe("CreateClientLinkInput", () => {
  it("defaults photos on, notes and PIN off, 7 days", () => {
    const parsed = input();
    expect(parsed).toMatchObject({
      includePhotos: true,
      includeNotes: false,
      requirePin: false,
      expiresInDays: 7,
    });
  });

  it("accepts only 1/3/7/14 days", () => {
    expect(() => input({ expiresInDays: 5 })).toThrow();
    expect(input({ expiresInDays: 14 }).expiresInDays).toBe(14);
  });

  it("still accepts includeTapes from builds that send it (self-tape removed)", () => {
    expect(() => input({ includeTapes: true })).not.toThrow();
    expect(() => input({ includeTapes: false })).not.toThrow();
  });
});

describe("ClientLinkService.create", () => {
  it("creates with entries in order, a signed URL and the expiry", async () => {
    const { service, repo } = setup();
    const view = await service.create("u1", "p1", input({ requirePin: true }));
    const [data, max] = repo.createCapped.mock.calls[0];
    expect(max).toBe(20);
    expect(data.applicationIds).toEqual(["a1", "a2"]);
    expect(data.pin).toMatch(/^\d{4}$/);
    expect(data.ownerUserId).toBe("u1");
    expect(data.expiresAt.getTime()).toBe(NOW.getTime() + 7 * DAY_MS);
    expect(view.url).toMatch(
      /^https:\/\/api\.on-set\.app\/p\/clxlinkid000000000000000001\.[A-Za-z0-9_-]{22}$/,
    );
    expect(view.status).toBe("ACTIVE");
    // Two entries, one withdrawn: the page would show one.
    expect(view.entryCount).toBe(2);
    expect(view.visibleEntryCount).toBe(1);
  });

  it("ignores includeTapes and answers it as the constant false", async () => {
    const { service, repo } = setup();
    const view = await service.create(
      "u1",
      "p1",
      input({ includeTapes: true }),
    );
    const [data] = repo.createCapped.mock.calls[0];
    expect(data).not.toHaveProperty("includeTapes");
    expect(view.includeTapes).toBe(false);
  });

  it("404s a project the caller does not own", async () => {
    const { service, repo } = setup();
    await expect(service.create("u2", "p1", input())).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(repo.findProject).not.toHaveBeenCalled();
  });

  it("lets a team editor make a link under their own name (UX phase B6)", async () => {
    const { service, repo, team } = setup();
    team.members["p1:u2"] = "EDITOR";
    await service.create("u2", "p1", input());
    expect(repo.createCapped.mock.calls[0][0].ownerUserId).toBe("u2");
  });

  it("refuses a team reviewer with 403 PROJECT_PERMISSION_DENIED (UX phase B6)", async () => {
    const { service, repo, team } = setup();
    team.members["p1:u2"] = "REVIEWER";
    await expect(service.create("u2", "p1", input())).rejects.toMatchObject({
      code: "PROJECT_PERMISSION_DENIED",
      params: { permission: "REVIEWER", action: "CLIENT_LINK_MANAGE" },
    });
    await expect(
      service.update("u2", "l1", { name: "x" }),
    ).rejects.toMatchObject({ code: "PROJECT_PERMISSION_DENIED" });
    expect(repo.createCapped).not.toHaveBeenCalled();
    expect(repo.update).not.toHaveBeenCalled();
  });

  it("409s more than 30 people with CLIENT_LINK_ENTRY_LIMIT", async () => {
    const { service } = setup();
    const ids = Array.from(
      { length: CLIENT_LINK_MAX_ENTRIES + 1 },
      (_, i) => `a${i}`,
    );
    await expect(
      service.create("u1", "p1", input({ applicationIds: ids })),
    ).rejects.toBeInstanceOf(ClientLinkEntryLimitError);
  });

  it("409s a project that never went live", async () => {
    const { service, repo } = setup();
    repo.findProject.mockResolvedValue({
      id: "p1",
      producerId: "prod1",
      firstPublishedAt: null,
      hiddenAt: null,
    });
    await expect(service.create("u1", "p1", input())).rejects.toBeInstanceOf(
      ClientLinkProjectNotLiveError,
    );
  });

  it("404s a role from another project", async () => {
    const { service, repo } = setup();
    repo.findRoleInProject.mockResolvedValue(null);
    await expect(service.create("u1", "p1", input())).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it("400s duplicates, foreign and withdrawn applications", async () => {
    const { service, repo } = setup();
    await expect(
      service.create("u1", "p1", input({ applicationIds: ["a1", "a1"] })),
    ).rejects.toBeInstanceOf(ClientLinkApplicationsInvalidError);
    repo.findApplicationsOnRole.mockResolvedValue([
      onRole("a1", "SHORTLISTED"),
    ]);
    await expect(service.create("u1", "p1", input())).rejects.toBeInstanceOf(
      ClientLinkApplicationsInvalidError,
    );
    repo.findApplicationsOnRole.mockResolvedValue([
      onRole("a1", "SHORTLISTED"),
      onRole("a2", "WITHDRAWN"),
    ]);
    await expect(service.create("u1", "p1", input())).rejects.toBeInstanceOf(
      ClientLinkApplicationsInvalidError,
    );
  });

  it("UX phase B6: 400s a talent who blocked the caller's own producer, like any unusable id", async () => {
    const { service, repo, team } = setup();
    team.members["p1:u2"] = "EDITOR";
    repo.findApplicationsOnRole.mockResolvedValue([
      onRole("a1", "SHORTLISTED"),
      onRole("a2", "SUBMITTED", ["prod-u2"]),
    ]);
    await expect(service.create("u2", "p1", input())).rejects.toMatchObject({
      code: "CLIENT_LINK_APPLICATIONS_INVALID",
      title: "Applications not on this role",
    });
    // The same talent did not block the owner: the owner may add them.
    await service.create("u1", "p1", input());
    expect(repo.createCapped).toHaveBeenCalledTimes(1);
  });

  it("400s a talent who blocked the project's producer", async () => {
    const { service, repo } = setup();
    repo.findApplicationsOnRole.mockResolvedValue([
      onRole("a1", "SHORTLISTED"),
      onRole("a2", "BOOKED", ["prod1"]),
    ]);
    await expect(service.create("u1", "p1", input())).rejects.toBeInstanceOf(
      ClientLinkApplicationsInvalidError,
    );
  });

  it("409s at the active-link cap", async () => {
    const { service, repo } = setup();
    repo.createCapped.mockResolvedValue({ kind: "limit" });
    await expect(service.create("u1", "p1", input())).rejects.toBeInstanceOf(
      ClientLinkLimitError,
    );
  });
});

describe("ClientLinkService.update", () => {
  it("turns a link off without the cap check", async () => {
    const { service, repo } = setup();
    await service.update("u1", "l1", { disabled: true });
    expect(repo.update).toHaveBeenCalledWith("l1", { disabledAt: NOW });
    expect(repo.updateCapped).not.toHaveBeenCalled();
  });

  it("turning back on goes through the cap", async () => {
    const { service, repo } = setup();
    repo.findLink.mockResolvedValue(viewRow({ disabledAt: NOW }));
    repo.updateCapped.mockResolvedValue({ kind: "limit" });
    await expect(
      service.update("u1", "l1", { disabled: false }),
    ).rejects.toBeInstanceOf(ClientLinkLimitError);
  });

  it("extending a link that expired 10 days ago counts from now and reactivates it", async () => {
    const { service, repo } = setup();
    repo.findLink.mockResolvedValue(
      viewRow({ expiresAt: new Date(NOW.getTime() - 10 * DAY_MS) }),
    );
    await service.update("u1", "l1", { extendByDays: 7, disabled: false });
    const [, projectId, data] = repo.updateCapped.mock.calls[0];
    expect(projectId).toBe("p1");
    expect(data.expiresAt).toEqual(new Date(NOW.getTime() + 7 * DAY_MS));
    expect(data.disabledAt).toBeNull();
  });

  it("extending an active link adds to its current expiry", async () => {
    const { service, repo } = setup();
    await service.update("u1", "l1", { extendByDays: 3 });
    expect(repo.update.mock.calls[0][1].expiresAt).toEqual(
      new Date(NOW.getTime() + 10 * DAY_MS),
    );
  });

  it("404s a link the caller does not own", async () => {
    const { service, repo } = setup();
    await expect(
      service.update("u2", "l1", { name: "x" }),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(repo.update).not.toHaveBeenCalled();
    repo.findLink.mockResolvedValue(null);
    await expect(
      service.update("u1", "l1", { name: "x" }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("helpers", () => {
  it("generates zero-padded 4-digit PINs", () => {
    for (let i = 0; i < 50; i += 1) expect(generatePin()).toMatch(/^\d{4}$/);
  });

  it("extends from the later of now and the expiry", () => {
    const past = new Date(NOW.getTime() - DAY_MS);
    const future = new Date(NOW.getTime() + DAY_MS);
    expect(extendedExpiry(past, 1, NOW)).toEqual(
      new Date(NOW.getTime() + DAY_MS),
    );
    expect(extendedExpiry(future, 1, NOW)).toEqual(
      new Date(NOW.getTime() + 2 * DAY_MS),
    );
  });
});
