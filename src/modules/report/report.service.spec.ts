import type { Report } from "@prisma/client";

import { NotFoundError } from "../../common/errors/app-error";
import {
  ReportAlreadyResolvedError,
  ReportSubjectInvalidError,
} from "../../common/errors/domain-errors";

import { ReportService } from "./report.service";
import type { ReportRepository } from "./report.repository";

type RepoMock = {
  findById: jest.Mock;
  findOpenByReporterAndSubject: jest.Mock;
  countOpenForSubject: jest.Mock;
  create: jest.Mock;
  bumpPriorityForSubject: jest.Mock;
  listForAdmin: jest.Mock;
  update: jest.Mock;
  hideSubject: jest.Mock;
  findSubjectOwner: jest.Mock;
};

function makeRepo(): RepoMock {
  return {
    findById: jest.fn(),
    findOpenByReporterAndSubject: jest.fn().mockResolvedValue(null),
    countOpenForSubject: jest.fn().mockResolvedValue(0),
    create: jest.fn(),
    bumpPriorityForSubject: jest.fn().mockResolvedValue({ count: 0 }),
    listForAdmin: jest.fn(),
    update: jest.fn(),
    hideSubject: jest.fn().mockResolvedValue(undefined),
    findSubjectOwner: jest.fn().mockResolvedValue({ ownerUserId: "u-subject" }),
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
    createdAt: now,
    ...overrides,
  };
}

describe("ReportService.submit", () => {
  it("creates a NORMAL-priority report when this is the first against the subject", async () => {
    const repo = makeRepo();
    repo.create.mockResolvedValue(row());
    const svc = new ReportService(repo as unknown as ReportRepository);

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
    );
    expect(result.priority).toBe("NORMAL");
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
    const svc = new ReportService(repo as unknown as ReportRepository);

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
    const svc = new ReportService(repo as unknown as ReportRepository);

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
    const svc = new ReportService(repo as unknown as ReportRepository);

    await svc.submit("u-rep", {
      subjectType: "TALENT_PROFILE",
      subjectId: "t1",
      reason: "MINOR_SAFETY",
    });

    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({ priority: "URGENT" }),
    );
    // Should not bump priorities when MINOR_SAFETY (already URGENT).
    expect(repo.bumpPriorityForSubject).not.toHaveBeenCalled();
  });

  it("escalates to HIGH and bumps existing rows when threshold reached", async () => {
    const repo = makeRepo();
    repo.countOpenForSubject.mockResolvedValue(2); // this submission will be the 3rd
    repo.create.mockResolvedValue(row({ priority: "HIGH" }));
    const svc = new ReportService(repo as unknown as ReportRepository);

    await svc.submit("u-rep", {
      subjectType: "TALENT_PROFILE",
      subjectId: "t1",
      reason: "SPAM",
    });

    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({ priority: "HIGH" }),
    );
    expect(repo.bumpPriorityForSubject).toHaveBeenCalledWith(
      "TALENT_PROFILE",
      "t1",
    );
  });

  it("flags the report when notes contain a phone number", async () => {
    const repo = makeRepo();
    repo.create.mockResolvedValue(
      row({ flagged: true, notes: "call me [hidden]" }),
    );
    const svc = new ReportService(repo as unknown as ReportRepository);

    await svc.submit("u-rep", {
      subjectType: "TALENT_PROFILE",
      subjectId: "t1",
      reason: "OFF_PLATFORM_CONTACT",
      notes: "call me +201001234567",
    });

    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({ flagged: true }),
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
    const svc = new ReportService(repo as unknown as ReportRepository);
    await expect(svc.markReviewing("r1")).rejects.toBeInstanceOf(NotFoundError);
  });

  it("flips OPEN → REVIEWING", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(row({ status: "OPEN" }));
    repo.update.mockResolvedValue(row({ status: "REVIEWING" }));
    const svc = new ReportService(repo as unknown as ReportRepository);

    const result = await svc.markReviewing("r1");

    expect(repo.update).toHaveBeenCalledWith("r1", { status: "REVIEWING" });
    expect(result.status).toBe("REVIEWING");
  });

  it("is idempotent — re-marking a non-OPEN report is a no-op", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(row({ status: "REVIEWING" }));
    const svc = new ReportService(repo as unknown as ReportRepository);

    await svc.markReviewing("r1");

    expect(repo.update).not.toHaveBeenCalled();
  });
});

describe("ReportService.resolve", () => {
  it("hides the subject when action is RESOLVE_HIDE_SUBJECT", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(row({ status: "REVIEWING" }));
    repo.update.mockResolvedValue(row({ status: "RESOLVED" }));
    const svc = new ReportService(repo as unknown as ReportRepository);

    await svc.resolve("r1", "admin1", { action: "RESOLVE_HIDE_SUBJECT" });

    expect(repo.hideSubject).toHaveBeenCalledWith("TALENT_PROFILE", "t1");
    expect(repo.update).toHaveBeenCalledWith(
      "r1",
      expect.objectContaining({ status: "RESOLVED" }),
    );
  });

  it("marks DISMISSED when action is DISMISS, no subject mutation", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(row({ status: "REVIEWING" }));
    repo.update.mockResolvedValue(row({ status: "DISMISSED" }));
    const svc = new ReportService(repo as unknown as ReportRepository);

    await svc.resolve("r1", "admin1", { action: "DISMISS" });

    expect(repo.hideSubject).not.toHaveBeenCalled();
    expect(repo.update).toHaveBeenCalledWith(
      "r1",
      expect.objectContaining({ status: "DISMISSED" }),
    );
  });

  it("throws NotFound when the report does not exist", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(null);
    const svc = new ReportService(repo as unknown as ReportRepository);
    await expect(
      svc.resolve("r1", "admin1", { action: "DISMISS" }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});

// =============================================================================
// Q1.8 (QA F-20 / A-01 / A-02)
// =============================================================================

describe("ReportService.submit — subject checks", () => {
  it("404s when the subject does not exist", async () => {
    const repo = makeRepo();
    repo.findSubjectOwner.mockResolvedValue(null);
    const svc = new ReportService(repo as unknown as ReportRepository);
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
    const svc = new ReportService(repo as unknown as ReportRepository);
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
    const svc = new ReportService(repo as unknown as ReportRepository);
    await expect(
      svc.resolve("r1", "adm", { action: "DISMISS" }),
    ).rejects.toBeInstanceOf(ReportAlreadyResolvedError);
    expect(repo.update).not.toHaveBeenCalled();
    expect(repo.hideSubject).not.toHaveBeenCalled();
  });
});
