import type { SupportRequest } from "@prisma/client";

import { NotFoundError } from "../../common/errors/app-error";
import { encodeCursor } from "../../common/pagination/cursor";

import { SUPPORT_REQUEST_LIMITS } from "./support.constants";
import type {
  SupportRepository,
  SupportRequestForAdmin,
} from "./support.repository";
import { SupportService } from "./support.service";

// =============================================================================
// UX phase B8 — support requests: redaction and flag on submit, the limits
// handed to the write, keyset paging, and an idempotent resolve.
// =============================================================================

const NOW = new Date("2026-12-22T10:00:00.000Z");

function stored(overrides: Partial<SupportRequest> = {}): SupportRequest {
  return {
    id: "s1",
    userId: "u1",
    subject: "Login",
    message: "The app logs me out.",
    flagged: false,
    status: "OPEN",
    createdAt: NOW,
    resolvedAt: null,
    resolvedBy: null,
    resolutionNote: null,
    ...overrides,
  };
}

function forAdmin(
  overrides: Partial<SupportRequest> = {},
): SupportRequestForAdmin {
  return {
    ...stored(overrides),
    user: {
      id: "u1",
      role: "TALENT",
      email: "sara@example.com",
      fullName: null,
      talentProfile: { displayName: "Sara" },
      producerProfile: null,
    },
    resolver: null,
  } as SupportRequestForAdmin;
}

function makeRepo() {
  return {
    createWithinLimits: jest.fn(),
    findForAdmin: jest.fn(),
    listForAdmin: jest.fn().mockResolvedValue([]),
    claimResolution: jest.fn().mockResolvedValue(true),
  };
}

const makeService = (repo: ReturnType<typeof makeRepo>) =>
  new SupportService(repo as unknown as SupportRepository);

describe("SupportService.submit", () => {
  it("stores clean text unflagged, under the account limits", async () => {
    const repo = makeRepo();
    repo.createWithinLimits.mockResolvedValue(stored());
    const view = await makeService(repo).submit("u1", {
      subject: "Login",
      message: "The app logs me out.",
    });
    expect(repo.createWithinLimits).toHaveBeenCalledWith(
      {
        userId: "u1",
        subject: "Login",
        message: "The app logs me out.",
        flagged: false,
      },
      SUPPORT_REQUEST_LIMITS,
    );
    expect(view).toEqual({
      id: "s1",
      subject: "Login",
      message: "The app logs me out.",
      status: "OPEN",
      createdAt: NOW.toISOString(),
    });
    expect(view).not.toHaveProperty("flagged");
  });

  it("redacts contact details in subject or message and flags the row", async () => {
    const repo = makeRepo();
    repo.createWithinLimits.mockImplementation(async (data) =>
      stored({ ...data, id: "s2" }),
    );
    const view = await makeService(repo).submit("u1", {
      subject: "Call 01012345678",
      message: "Or write to me at sara@example.com please.",
    });
    const data = repo.createWithinLimits.mock.calls[0][0];
    expect(data.flagged).toBe(true);
    expect(data.subject).not.toContain("01012345678");
    expect(data.message).not.toContain("sara@example.com");
    // The receipt carries the stored text.
    expect(view.subject).toBe(data.subject);
    expect(view.message).toBe(data.message);
  });
});

describe("SupportService admin reads", () => {
  it("pages oldest first with a cursor on the last row", async () => {
    const repo = makeRepo();
    repo.listForAdmin.mockResolvedValue([
      forAdmin({ id: "a" }),
      forAdmin({ id: "b" }),
      forAdmin({ id: "c" }),
    ]);
    const page = await makeService(repo).listForAdmin({
      status: "OPEN",
      limit: 2,
    });
    expect(repo.listForAdmin).toHaveBeenCalledWith({
      status: "OPEN",
      cursorId: undefined,
      limit: 2,
    });
    expect(page.items.map((i) => i.id)).toEqual(["a", "b"]);
    expect(page.nextCursor).toBe(encodeCursor({ id: "b" }));
    expect(page.items[0].requester).toEqual({
      userId: "u1",
      role: "TALENT",
      name: "Sara",
      email: "sara@example.com",
    });
  });

  it("decodes the cursor and ends with a null one", async () => {
    const repo = makeRepo();
    repo.listForAdmin.mockResolvedValue([forAdmin({ id: "c" })]);
    const page = await makeService(repo).listForAdmin({
      cursor: encodeCursor({ id: "b" }),
      limit: 2,
    });
    expect(repo.listForAdmin).toHaveBeenCalledWith(
      expect.objectContaining({ cursorId: "b" }),
    );
    expect(page.nextCursor).toBeNull();
  });

  it("404s an unknown request", async () => {
    const repo = makeRepo();
    repo.findForAdmin.mockResolvedValue(null);
    await expect(makeService(repo).getForAdmin("nope")).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});

describe("SupportService.resolve", () => {
  it("resolves an OPEN request once and says it changed", async () => {
    const repo = makeRepo();
    repo.findForAdmin
      .mockResolvedValueOnce(forAdmin())
      .mockResolvedValueOnce(
        forAdmin({ status: "RESOLVED", resolvedBy: "admin" }),
      );
    const result = await makeService(repo).resolve("s1", "admin", {
      note: "Fixed",
    });
    expect(repo.claimResolution).toHaveBeenCalledWith("s1", {
      resolvedBy: "admin",
      resolutionNote: "Fixed",
    });
    expect(result.changed).toBe(true);
    expect(result.view.status).toBe("RESOLVED");
  });

  it("answers a resolved request as it is, writing nothing", async () => {
    const repo = makeRepo();
    repo.findForAdmin.mockResolvedValue(
      forAdmin({ status: "RESOLVED", resolutionNote: "First" }),
    );
    const result = await makeService(repo).resolve("s1", "admin2", {
      note: "Second",
    });
    expect(repo.claimResolution).not.toHaveBeenCalled();
    expect(result.changed).toBe(false);
    expect(result.view.resolutionNote).toBe("First");
  });

  it("loses a parallel race quietly", async () => {
    const repo = makeRepo();
    repo.findForAdmin.mockResolvedValue(forAdmin());
    repo.claimResolution.mockResolvedValue(false);
    const result = await makeService(repo).resolve("s1", "admin", {});
    expect(result.changed).toBe(false);
  });

  it("404s an unknown request", async () => {
    const repo = makeRepo();
    repo.findForAdmin.mockResolvedValue(null);
    await expect(
      makeService(repo).resolve("nope", "admin", {}),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});
