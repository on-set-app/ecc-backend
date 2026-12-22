import type { Report } from "@prisma/client";

import { NotFoundError, ValidationError } from "../../common/errors/app-error";
import {
  ReportAlreadyResolvedError,
  ReportSubjectInvalidError,
} from "../../common/errors/domain-errors";

import type { ContentVisibilityService } from "../moderation/content-visibility.service";
import type { ModerationNotifier } from "../moderation/moderation-notifier.service";

import { GENERAL_REPORT_LIMITS, ReportService } from "./report.service";
import type { ReportRepository } from "./report.repository";

// The moderation services inject PushService for DI, which imports the
// ESM-only expo-server-sdk; jest's CommonJS transform cannot load it.
jest.mock("expo-server-sdk", () => ({ Expo: class {} }));

type RepoMock = {
  findById: jest.Mock;
  findOpenByReporterAndSubject: jest.Mock;
  countOpenForSubject: jest.Mock;
  create: jest.Mock;
  createGeneral: jest.Mock;
  update: jest.Mock;
  findSubjectOwner: jest.Mock;
  claimResolution: jest.Mock;
  redactMessage: jest.Mock;
  listForAdminWithReporter: jest.Mock;
  findForAdminWithReporter: jest.Mock;
  describeSubjects: jest.Mock;
};

const visibility = { hide: jest.fn().mockResolvedValue({}) };
const notifier = {
  warning: jest.fn().mockResolvedValue(undefined),
  reportResolved: jest.fn().mockResolvedValue(undefined),
  contentHidden: jest.fn().mockResolvedValue(undefined),
};

function makeService(repo: RepoMock): ReportService {
  return new ReportService(
    repo as unknown as ReportRepository,
    visibility as unknown as ContentVisibilityService,
    notifier as unknown as ModerationNotifier,
  );
}

beforeEach(() => jest.clearAllMocks());

function makeRepo(): RepoMock {
  return {
    findById: jest.fn(),
    findOpenByReporterAndSubject: jest.fn().mockResolvedValue(null),
    countOpenForSubject: jest.fn().mockResolvedValue(0),
    create: jest.fn(),
    createGeneral: jest.fn(),
    update: jest.fn(),
    findSubjectOwner: jest.fn().mockResolvedValue({ ownerUserId: "u-subject" }),
    claimResolution: jest.fn().mockResolvedValue(true),
    redactMessage: jest
      .fn()
      .mockResolvedValue({ fromId: "u-author", threadId: "th1" }),
    listForAdminWithReporter: jest.fn().mockResolvedValue([]),
    findForAdminWithReporter: jest.fn().mockResolvedValue(null),
    describeSubjects: jest.fn().mockResolvedValue(new Map()),
  };
}

function row(overrides: Partial<Report> = {}): Report {
  const now = new Date("2026-05-09T00:00:00Z");
  return {
    id: "r1",
    reporterId: "u-rep",
    subjectType: "TALENT_PROFILE",
    subjectId: "t1",
    reason: "SPAM",
    notes: null,
    flagged: false,
    status: "OPEN",
    priority: "NORMAL",
    resolvedAt: null,
    resolvedBy: null,
    resolutionNote: null,
    source: "DIRECT",
    blockReason: null,
    createdAt: now,
    ...overrides,
  };
}

describe("ReportService.submit", () => {
  it("creates a NORMAL-priority report when this is the first against the subject", async () => {
    const repo = makeRepo();
    repo.create.mockResolvedValue(row());
    const svc = makeService(repo);

    const result = await svc.submit("u-rep", {
      subjectType: "TALENT_PROFILE",
      subjectId: "t1",
      reason: "SPAM",
    });

    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        priority: "NORMAL",
        flagged: false,
        notes: null,
      }),
      { userId: "u-rep", items: [] },
      false,
    );
    expect(result.priority).toBe("NORMAL");
  });

  // UX phase B5: the report screen's tick goes to the same write as the row.
  it("hands the report tick to the report write", async () => {
    const repo = makeRepo();
    repo.create.mockResolvedValue(row());
    const svc = makeService(repo);
    const consents = [{ kind: "REPORT_GOOD_FAITH", version: "2026-12-21" }];

    await svc.submit("u-rep", {
      subjectType: "TALENT_PROFILE",
      subjectId: "t1",
      reason: "SPAM",
      consents: [{ kind: "REPORT_GOOD_FAITH", version: "2026-12-21" }],
    });

    expect(repo.create).toHaveBeenCalledWith(
      expect.anything(),
      { userId: "u-rep", items: consents },
      false,
    );
  });

  it("returns the winner when a parallel submit loses the unique race (QA 2026-11-02)", async () => {
    const repo = makeRepo();
    const { Prisma } = jest.requireActual("@prisma/client");
    repo.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("dup", {
        code: "P2002",
        clientVersion: "5",
      }),
    );
    repo.findOpenByReporterAndSubject
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(row({ id: "winner" }));
    const svc = makeService(repo);

    const result = await svc.submit("u-rep", {
      subjectType: "TALENT_PROFILE",
      subjectId: "t1",
      reason: "SPAM",
    });

    expect(result.id).toBe("winner");
  });

  it("returns existing report (idempotent) when same reporter has an OPEN report on same subject", async () => {
    const repo = makeRepo();
    const existing = row({ id: "r-existing", priority: "HIGH" });
    repo.findOpenByReporterAndSubject.mockResolvedValue(existing);
    const svc = makeService(repo);

    const result = await svc.submit("u-rep", {
      subjectType: "TALENT_PROFILE",
      subjectId: "t1",
      reason: "SPAM",
    });

    expect(result.id).toBe("r-existing");
    expect(repo.create).not.toHaveBeenCalled();
  });

  it("escalates MINOR_SAFETY to URGENT regardless of subject report count", async () => {
    const repo = makeRepo();
    repo.create.mockResolvedValue(row({ priority: "URGENT" }));
    const svc = makeService(repo);

    await svc.submit("u-rep", {
      subjectType: "TALENT_PROFILE",
      subjectId: "t1",
      reason: "MINOR_SAFETY",
    });

    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({ priority: "URGENT" }),
      { userId: "u-rep", items: [] },
      // Should not bump priorities when MINOR_SAFETY (already URGENT).
      false,
    );
  });

  it("escalates to HIGH and bumps existing rows when threshold reached", async () => {
    const repo = makeRepo();
    repo.countOpenForSubject.mockResolvedValue(2); // this submission will be the 3rd
    repo.create.mockResolvedValue(row({ priority: "HIGH" }));
    const svc = makeService(repo);

    await svc.submit("u-rep", {
      subjectType: "TALENT_PROFILE",
      subjectId: "t1",
      reason: "SPAM",
    });

    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({ priority: "HIGH" }),
      { userId: "u-rep", items: [] },
      // The write bumps the subject's other open reports.
      true,
    );
  });

  it("flags the report when notes contain a phone number", async () => {
    const repo = makeRepo();
    repo.create.mockResolvedValue(
      row({ flagged: true, notes: "call me [hidden]" }),
    );
    const svc = makeService(repo);

    await svc.submit("u-rep", {
      subjectType: "TALENT_PROFILE",
      subjectId: "t1",
      reason: "OFF_PLATFORM_CONTACT",
      notes: "call me +201001234567",
    });

    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({ flagged: true }),
      { userId: "u-rep", items: [] },
      false,
    );
    // The body sent to create should be the redacted version, not the raw input.
    const call = repo.create.mock.calls[0][0];
    expect(call.notes).not.toContain("+201001234567");
  });
});

describe("ReportService.markReviewing", () => {
  it("throws NotFound when the report does not exist", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(null);
    const svc = makeService(repo);
    await expect(svc.markReviewing("r1")).rejects.toBeInstanceOf(NotFoundError);
  });

  it("flips OPEN → REVIEWING", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(row({ status: "OPEN" }));
    repo.update.mockResolvedValue(row({ status: "REVIEWING" }));
    const svc = makeService(repo);

    const result = await svc.markReviewing("r1");

    expect(repo.update).toHaveBeenCalledWith("r1", { status: "REVIEWING" });
    expect(result.status).toBe("REVIEWING");
  });

  it("is idempotent — re-marking a non-OPEN report is a no-op", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(row({ status: "REVIEWING" }));
    const svc = makeService(repo);

    await svc.markReviewing("r1");

    expect(repo.update).not.toHaveBeenCalled();
  });
});

describe("ReportService.resolve", () => {
  it("hides the subject reversibly when action is RESOLVE_HIDE_SUBJECT", async () => {
    const repo = makeRepo();
    repo.findById
      .mockResolvedValueOnce(row({ status: "REVIEWING" }))
      .mockResolvedValueOnce(row({ status: "RESOLVED" }));
    const svc = makeService(repo);

    await svc.resolve("r1", "admin1", {
      action: "RESOLVE_HIDE_SUBJECT",
      reason: "Fake profile",
    });

    expect(repo.claimResolution).toHaveBeenCalledWith(
      "r1",
      expect.objectContaining({ status: "RESOLVED", resolvedBy: "admin1" }),
    );
    expect(visibility.hide).toHaveBeenCalledWith(
      "TALENT_PROFILE",
      "t1",
      "admin1",
      "Fake profile",
      { tolerateAlreadyHidden: true },
    );
    expect(notifier.reportResolved).toHaveBeenCalledWith("u-rep", "r1");
  });

  it("redacts a MESSAGE subject (messages have no hide state)", async () => {
    const repo = makeRepo();
    repo.findById
      .mockResolvedValueOnce(row({ subjectType: "MESSAGE", subjectId: "m1" }))
      .mockResolvedValueOnce(row({ status: "RESOLVED" }));
    await makeService(repo).resolve("r1", "admin1", {
      action: "RESOLVE_HIDE_SUBJECT",
      reason: "Abuse",
    });
    expect(repo.redactMessage).toHaveBeenCalledWith("m1");
    expect(visibility.hide).not.toHaveBeenCalled();
    expect(notifier.contentHidden).toHaveBeenCalledWith(
      "u-author",
      { kind: "MESSAGE", messageId: "m1", threadId: "th1" },
      "Abuse",
    );
  });

  it("RESOLVE_WARN warns the person behind the subject", async () => {
    const repo = makeRepo();
    repo.findById
      .mockResolvedValueOnce(row())
      .mockResolvedValueOnce(row({ status: "RESOLVED" }));
    await makeService(repo).resolve("r1", "admin1", {
      action: "RESOLVE_WARN",
      reason: "Be respectful",
    });
    expect(notifier.warning).toHaveBeenCalledWith(
      "u-subject",
      "r1",
      "Be respectful",
    );
    expect(visibility.hide).not.toHaveBeenCalled();
  });

  it("marks DISMISSED when action is DISMISS, no subject mutation", async () => {
    const repo = makeRepo();
    repo.findById
      .mockResolvedValueOnce(row({ status: "REVIEWING" }))
      .mockResolvedValueOnce(row({ status: "DISMISSED" }));
    const svc = makeService(repo);

    await svc.resolve("r1", "admin1", { action: "DISMISS" });

    expect(visibility.hide).not.toHaveBeenCalled();
    expect(notifier.warning).not.toHaveBeenCalled();
    expect(repo.claimResolution).toHaveBeenCalledWith(
      "r1",
      expect.objectContaining({ status: "DISMISSED" }),
    );
  });

  it("the loser of a parallel resolve gets 409 and runs no side effects", async () => {
    const repo = makeRepo();
    repo.findById
      .mockResolvedValueOnce(row())
      .mockResolvedValueOnce(
        row({ status: "RESOLVED", resolvedAt: new Date() }),
      );
    repo.claimResolution.mockResolvedValue(false);
    await expect(
      makeService(repo).resolve("r1", "admin1", {
        action: "RESOLVE_WARN",
        reason: "Be respectful",
      }),
    ).rejects.toBeInstanceOf(ReportAlreadyResolvedError);
    expect(notifier.warning).not.toHaveBeenCalled();
    expect(notifier.reportResolved).not.toHaveBeenCalled();
  });

  it("throws NotFound when the report does not exist", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(null);
    const svc = makeService(repo);
    await expect(
      svc.resolve("r1", "admin1", { action: "DISMISS" }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("404s before claiming when the subject is gone", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(row());
    repo.findSubjectOwner.mockResolvedValue(null);
    await expect(
      makeService(repo).resolve("r1", "admin1", {
        action: "RESOLVE_HIDE_SUBJECT",
        reason: "Gone",
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(repo.claimResolution).not.toHaveBeenCalled();
  });
});

// =============================================================================
// Q1.8 (QA F-20 / A-01 / A-02)
// =============================================================================

describe("ReportService.submit — subject checks", () => {
  it("404s when the subject does not exist", async () => {
    const repo = makeRepo();
    repo.findSubjectOwner.mockResolvedValue(null);
    const svc = makeService(repo);
    await expect(
      svc.submit("u-rep", {
        subjectType: "TALENT_PROFILE",
        subjectId: "ghost",
        reason: "SPAM",
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(repo.create).not.toHaveBeenCalled();
  });

  it("refuses a self-report", async () => {
    const repo = makeRepo();
    repo.findSubjectOwner.mockResolvedValue({ ownerUserId: "u-rep" });
    const svc = makeService(repo);
    await expect(
      svc.submit("u-rep", {
        subjectType: "TALENT_PROFILE",
        subjectId: "t-me",
        reason: "SPAM",
      }),
    ).rejects.toBeInstanceOf(ReportSubjectInvalidError);
    expect(repo.create).not.toHaveBeenCalled();
  });
});

describe("ReportService.resolve — once", () => {
  it("409s on a report that is already resolved or dismissed", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(
      row({ status: "RESOLVED", resolvedAt: new Date() }),
    );
    const svc = makeService(repo);
    await expect(
      svc.resolve("r1", "adm", { action: "DISMISS" }),
    ).rejects.toBeInstanceOf(ReportAlreadyResolvedError);
    expect(repo.claimResolution).not.toHaveBeenCalled();
    expect(visibility.hide).not.toHaveBeenCalled();
  });
});

// Round 4 set 3: a report filed by a block says so, with the block reason.
describe("ReportService.listForAdmin — source", () => {
  function withReporter(overrides: Partial<Report>) {
    return {
      ...row(overrides),
      reporter: {
        id: "u-rep",
        role: "TALENT",
        phone: null,
        fullName: null,
        talentProfile: { displayName: "Sara" },
        producerProfile: null,
      },
    };
  }

  it("shows source and blockReason on every queue row", async () => {
    const repo = makeRepo();
    repo.listForAdminWithReporter.mockResolvedValue([
      withReporter({ id: "r1" }),
      withReporter({
        id: "r2",
        subjectType: "PRODUCER_PROFILE",
        subjectId: "p1",
        source: "BLOCK",
        blockReason: "UNSAFE",
      }),
    ]);
    const result = await makeService(repo).listForAdmin({ limit: 20 });
    expect(result.items.map((i) => [i.id, i.source, i.blockReason])).toEqual([
      ["r1", "DIRECT", null],
      ["r2", "BLOCK", "UNSAFE"],
    ]);
  });

  it("reads one report in the queue's row shape, whatever its status", async () => {
    const repo = makeRepo();
    repo.findForAdminWithReporter.mockResolvedValue(
      withReporter({
        id: "r9",
        status: "RESOLVED",
        subjectType: "PRODUCER_PROFILE",
        subjectId: "p1",
        source: "BLOCK",
        blockReason: "SCAM",
      }),
    );
    const subject = { type: "PRODUCER_PROFILE", id: "p1", label: "Nile" };
    repo.describeSubjects.mockResolvedValue(
      new Map([["PRODUCER_PROFILE:p1", subject]]),
    );
    const view = await makeService(repo).getForAdmin("r9");
    expect(repo.findForAdminWithReporter).toHaveBeenCalledWith("r9");
    expect(view).toMatchObject({
      id: "r9",
      status: "RESOLVED",
      source: "BLOCK",
      blockReason: "SCAM",
      reporter: { userId: "u-rep", displayName: "Sara" },
    });
    expect(view.subject).toBe(subject);
  });

  it("is a 404 for an unknown report", async () => {
    const repo = makeRepo();
    await expect(makeService(repo).getForAdmin("nope")).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(repo.describeSubjects).not.toHaveBeenCalled();
  });

  it("hands ?source= to the queue read", async () => {
    const repo = makeRepo();
    await makeService(repo).listForAdmin({ source: "BLOCK", limit: 20 });
    expect(repo.listForAdminWithReporter).toHaveBeenCalledWith(
      expect.objectContaining({ source: "BLOCK", limit: 20 }),
    );
  });
});

// =============================================================================
// UX phase B8 — GENERAL reports (no subject).
// =============================================================================
describe("ReportService — GENERAL", () => {
  const TICK = [{ kind: "REPORT_GOOD_FAITH" as const, version: "2026-12-21" }];
  const general = (overrides: Partial<Report> = {}) =>
    row({ subjectType: "GENERAL", subjectId: null, ...overrides });
  const withReporter = (overrides: Partial<Report>) => ({
    ...row(overrides),
    reporter: {
      id: "u-rep",
      role: "TALENT",
      phone: null,
      fullName: null,
      talentProfile: { displayName: "Sara" },
      producerProfile: null,
    },
  });

  it("files through createGeneral: no subject checks, priority from the reason, the tick and the limit", async () => {
    const repo = makeRepo();
    repo.createGeneral.mockResolvedValue(
      general({ reason: "SUSPICIOUS_CASTING", priority: "HIGH" }),
    );
    const view = await makeService(repo).submit("u-rep", {
      subjectType: "GENERAL",
      reason: "SUSPICIOUS_CASTING",
      notes: "A casting call asked for money upfront.",
      consents: TICK,
    });
    expect(repo.findSubjectOwner).not.toHaveBeenCalled();
    expect(repo.findOpenByReporterAndSubject).not.toHaveBeenCalled();
    expect(repo.countOpenForSubject).not.toHaveBeenCalled();
    expect(repo.create).not.toHaveBeenCalled();
    expect(repo.createGeneral).toHaveBeenCalledWith(
      {
        reporterId: "u-rep",
        reason: "SUSPICIOUS_CASTING",
        notes: "A casting call asked for money upfront.",
        flagged: false,
        priority: "HIGH",
      },
      { userId: "u-rep", items: TICK },
      GENERAL_REPORT_LIMITS,
    );
    expect(view).toMatchObject({ subjectType: "GENERAL", subjectId: null });
  });

  it("redacts contact details in the notes and flags the report", async () => {
    const repo = makeRepo();
    repo.createGeneral.mockResolvedValue(general());
    await makeService(repo).submit("u-rep", {
      subjectType: "GENERAL",
      reason: "OTHER",
      notes: "He told me to call 01012345678 instead.",
      consents: TICK,
    });
    const data = repo.createGeneral.mock.calls[0][0];
    expect(data.flagged).toBe(true);
    expect(data.notes).not.toContain("01012345678");
  });

  it.each(["RESOLVE_HIDE_SUBJECT", "RESOLVE_WARN"] as const)(
    "refuses %s on a GENERAL report with a 400, before claiming",
    async (action) => {
      const repo = makeRepo();
      repo.findById.mockResolvedValue(general());
      await expect(
        makeService(repo).resolve("r1", "admin", { action }),
      ).rejects.toBeInstanceOf(ValidationError);
      expect(repo.claimResolution).not.toHaveBeenCalled();
      expect(repo.findSubjectOwner).not.toHaveBeenCalled();
      expect(visibility.hide).not.toHaveBeenCalled();
      expect(notifier.warning).not.toHaveBeenCalled();
    },
  );

  it("dismisses a GENERAL report and tells the reporter", async () => {
    const repo = makeRepo();
    repo.findById
      .mockResolvedValueOnce(general())
      .mockResolvedValueOnce(general({ status: "DISMISSED" }));
    const view = await makeService(repo).resolve("r1", "admin", {
      action: "DISMISS",
    });
    expect(repo.findSubjectOwner).not.toHaveBeenCalled();
    expect(visibility.hide).not.toHaveBeenCalled();
    expect(view.status).toBe("DISMISSED");
  });

  it("shows a GENERAL report in the admin shape with subject null", async () => {
    const repo = makeRepo();
    repo.findForAdminWithReporter.mockResolvedValue(
      withReporter({ id: "g1", subjectType: "GENERAL", subjectId: null }),
    );
    const view = await makeService(repo).getForAdmin("g1");
    expect(view).toMatchObject({
      id: "g1",
      subjectType: "GENERAL",
      subjectId: null,
      subject: null,
    });
  });
});
