import type { ApplicationNote } from "@prisma/client";

import { APPLICATION_NOTES_MAX_PER_APPLICATION, ErrorCodes } from "@shared";

import { NotFoundError } from "../../common/errors/app-error";
import { ApplicationClosedError } from "../../common/errors/domain-errors";

import type { ApplicationNoteRepository } from "./application-note.repository";
import {
  ApplicationNoteLimitError,
  ApplicationNoteService,
} from "./application-note.service";
import type { ApplicationService } from "./application.service";

// =============================================================================
// ApplicationNoteService (R-16) — ownership first, author-scoped queries,
// the per-application cap, and 404 for a note that is not on this
// application.
// =============================================================================

function note(over: Partial<ApplicationNote> = {}): ApplicationNote {
  return {
    id: "n1",
    applicationId: "a1",
    authorUserId: "u-prod",
    body: "Great timing in the audition",
    createdAt: new Date("2026-11-10T10:00:00.000Z"),
    updatedAt: new Date("2026-11-10T10:00:00.000Z"),
    ...over,
  };
}

function makeService() {
  const repo = {
    listForAuthor: jest.fn().mockResolvedValue([]),
    createCapped: jest.fn(),
    deleteForAuthor: jest.fn().mockResolvedValue(true),
    countByApplication: jest.fn(),
  };
  const applications = {
    assertProducerOwnsApplication: jest.fn().mockResolvedValue(undefined),
    // Ownership, then 403 APPLICATION_CLOSED under a block (simplification 02).
    assertProducerMayChangeApplication: jest.fn().mockResolvedValue(undefined),
  };
  const svc = new ApplicationNoteService(
    repo as unknown as ApplicationNoteRepository,
    applications as unknown as ApplicationService,
  );
  return { svc, repo, applications };
}

describe("ApplicationNoteService.list", () => {
  it("checks ownership, then returns the author's notes as views", async () => {
    const { svc, repo, applications } = makeService();
    repo.listForAuthor.mockResolvedValue([note()]);

    const result = await svc.list("u-prod", "a1");

    expect(applications.assertProducerOwnsApplication).toHaveBeenCalledWith(
      "u-prod",
      "a1",
    );
    expect(repo.listForAuthor).toHaveBeenCalledWith("a1", "u-prod");
    expect(result.items).toEqual([
      {
        id: "n1",
        applicationId: "a1",
        body: "Great timing in the audition",
        createdAt: "2026-11-10T10:00:00.000Z",
        updatedAt: "2026-11-10T10:00:00.000Z",
      },
    ]);
    // The author id is the producer's own; it never travels on the wire.
    expect(result.items[0]).not.toHaveProperty("authorUserId");
  });

  it("propagates the ownership 404 without reading notes", async () => {
    const { svc, repo, applications } = makeService();
    applications.assertProducerOwnsApplication.mockRejectedValue(
      new NotFoundError("Application not found"),
    );

    await expect(svc.list("u-other", "a1")).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(repo.listForAuthor).not.toHaveBeenCalled();
  });
});

describe("ApplicationNoteService.create", () => {
  it("inserts under the cap and returns the view", async () => {
    const { svc, repo } = makeService();
    repo.createCapped.mockResolvedValue({ kind: "created", note: note() });

    const view = await svc.create("u-prod", "a1", { body: "Great timing" });

    expect(repo.createCapped).toHaveBeenCalledWith(
      "a1",
      "u-prod",
      "Great timing",
      APPLICATION_NOTES_MAX_PER_APPLICATION,
    );
    expect(view.id).toBe("n1");
  });

  it("throws 409 APPLICATION_NOTE_LIMIT at the cap", async () => {
    const { svc, repo } = makeService();
    repo.createCapped.mockResolvedValue({ kind: "limit" });

    const err = await svc
      .create("u-prod", "a1", { body: "One more" })
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ApplicationNoteLimitError);
    expect((err as ApplicationNoteLimitError).status).toBe(409);
    expect((err as ApplicationNoteLimitError).code).toBe(
      ErrorCodes.APPLICATION_NOTE_LIMIT,
    );
  });

  it("does not write for a stranger's application", async () => {
    const { svc, repo, applications } = makeService();
    applications.assertProducerMayChangeApplication.mockRejectedValue(
      new NotFoundError("Application not found"),
    );

    await expect(
      svc.create("u-other", "a1", { body: "x" }),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(repo.createCapped).not.toHaveBeenCalled();
  });
});

describe("ApplicationNoteService — the applicant blocked the producer", () => {
  it("refuses a new note with APPLICATION_CLOSED and writes nothing", async () => {
    const { svc, repo, applications } = makeService();
    applications.assertProducerMayChangeApplication.mockRejectedValue(
      new ApplicationClosedError(),
    );
    await expect(
      svc.create("u-prod", "a1", { body: "x" }),
    ).rejects.toBeInstanceOf(ApplicationClosedError);
    expect(repo.createCapped).not.toHaveBeenCalled();
  });

  it("still lists and deletes the producer's own notes (ownership check only)", async () => {
    const { svc, repo, applications } = makeService();
    await svc.list("u-prod", "a1");
    await svc.remove("u-prod", "a1", "n1");
    expect(
      applications.assertProducerMayChangeApplication,
    ).not.toHaveBeenCalled();
    expect(applications.assertProducerOwnsApplication).toHaveBeenCalledTimes(2);
    expect(repo.deleteForAuthor).toHaveBeenCalledWith("n1", "a1", "u-prod");
  });
});

describe("ApplicationNoteService.remove", () => {
  it("deletes the author's note on this application", async () => {
    const { svc, repo } = makeService();

    await svc.remove("u-prod", "a1", "n1");

    expect(repo.deleteForAuthor).toHaveBeenCalledWith("n1", "a1", "u-prod");
  });

  it("404s when the note is not this application's", async () => {
    const { svc, repo } = makeService();
    repo.deleteForAuthor.mockResolvedValue(false);

    await expect(
      svc.remove("u-prod", "a1", "n-elsewhere"),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});
