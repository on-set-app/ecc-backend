import { APPLICATION_NOTES_MAX_PER_APPLICATION, ErrorCodes } from "@shared";

import { NotFoundError } from "../../common/errors/app-error";
import { ApplicationClosedError } from "../../common/errors/domain-errors";
import { ProjectPermissionDeniedError } from "../project-team/project-team.errors";

import type {
  ApplicationNoteRepository,
  ApplicationNoteWithAuthor,
} from "./application-note.repository";
import {
  ApplicationNoteLimitError,
  ApplicationNoteService,
} from "./application-note.service";
import type { ApplicationService } from "./application.service";

// =============================================================================
// ApplicationNoteService (R-16, team notes since UX phase B6) — access first,
// the team permission per action, the per-author cap, and 404 for a note that
// is not on this application or not visible to the caller.
// =============================================================================

function note(
  over: Partial<ApplicationNoteWithAuthor> = {},
): ApplicationNoteWithAuthor {
  return {
    id: "n1",
    applicationId: "a1",
    authorUserId: "u-prod",
    body: "Great timing in the audition",
    teamVisible: true,
    createdAt: new Date("2026-11-10T10:00:00.000Z"),
    updatedAt: new Date("2026-11-10T10:00:00.000Z"),
    author: { producerProfile: { companyName: "Studio One" } },
    ...over,
  };
}

function makeService(permission = "OWNER") {
  const repo = {
    listForApplication: jest.fn().mockResolvedValue([]),
    findOne: jest.fn().mockResolvedValue(note()),
    createCapped: jest.fn(),
    delete: jest.fn().mockResolvedValue(true),
    countByApplication: jest.fn(),
  };
  const applications = {
    // Access (404 for a stranger) and the team permission; returns it.
    assertProducerMay: jest.fn().mockResolvedValue(permission),
    // The same, then 403 APPLICATION_CLOSED under a block (simplification 02).
    assertProducerMayChangeApplication: jest.fn().mockResolvedValue(undefined),
  };
  const svc = new ApplicationNoteService(
    repo as unknown as ApplicationNoteRepository,
    applications as unknown as ApplicationService,
  );
  return { svc, repo, applications };
}

describe("ApplicationNoteService.list", () => {
  it("checks access, then returns the notes the reader may see with who wrote them", async () => {
    const { svc, repo, applications } = makeService();
    repo.listForApplication.mockResolvedValue([
      note(),
      note({
        id: "n2",
        authorUserId: "u-teammate",
        author: { producerProfile: null },
      }),
      note({ id: "n0", teamVisible: false }),
    ]);

    const result = await svc.list("u-prod", "a1");

    expect(applications.assertProducerMay).toHaveBeenCalledWith(
      "u-prod",
      "a1",
      "NOTE_VIEW",
    );
    // The repository scopes the read to the reader (private notes).
    expect(repo.listForApplication).toHaveBeenCalledWith("a1", "u-prod");
    expect(result.items).toEqual([
      {
        id: "n1",
        applicationId: "a1",
        body: "Great timing in the audition",
        createdAt: "2026-11-10T10:00:00.000Z",
        updatedAt: "2026-11-10T10:00:00.000Z",
        authorUserId: "u-prod",
        authorName: "Studio One",
        mine: true,
        teamVisible: true,
      },
      expect.objectContaining({
        id: "n2",
        authorUserId: "u-teammate",
        authorName: null,
        mine: false,
      }),
      expect.objectContaining({ id: "n0", mine: true, teamVisible: false }),
    ]);
  });

  it("propagates the access 404 without reading notes", async () => {
    const { svc, repo, applications } = makeService();
    applications.assertProducerMay.mockRejectedValue(
      new NotFoundError("Application not found"),
    );

    await expect(svc.list("u-other", "a1")).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(repo.listForApplication).not.toHaveBeenCalled();
  });
});

describe("ApplicationNoteService.create", () => {
  it("inserts under the cap and returns the view", async () => {
    const { svc, repo, applications } = makeService();
    repo.createCapped.mockResolvedValue({ kind: "created", note: note() });

    const view = await svc.create("u-prod", "a1", { body: "Great timing" });

    expect(
      applications.assertProducerMayChangeApplication,
    ).toHaveBeenCalledWith("u-prod", "a1", "NOTE_WRITE");
    expect(repo.createCapped).toHaveBeenCalledWith(
      "a1",
      "u-prod",
      "Great timing",
      APPLICATION_NOTES_MAX_PER_APPLICATION,
    );
    expect(view).toMatchObject({ id: "n1", mine: true });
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

  it("still lists and deletes notes (access check only, no block check)", async () => {
    const { svc, repo, applications } = makeService();
    await svc.list("u-prod", "a1");
    await svc.remove("u-prod", "a1", "n1");
    expect(
      applications.assertProducerMayChangeApplication,
    ).not.toHaveBeenCalled();
    expect(applications.assertProducerMay).toHaveBeenCalledTimes(2);
    expect(repo.delete).toHaveBeenCalledWith("n1", "a1");
  });
});

describe("ApplicationNoteService.remove", () => {
  it("deletes the caller's own note on this application", async () => {
    const { svc, repo, applications } = makeService("REVIEWER");

    await svc.remove("u-prod", "a1", "n1");

    expect(applications.assertProducerMay).toHaveBeenCalledWith(
      "u-prod",
      "a1",
      "NOTE_WRITE",
    );
    expect(repo.findOne).toHaveBeenCalledWith("n1", "a1", "u-prod");
    expect(repo.delete).toHaveBeenCalledWith("n1", "a1");
  });

  it("404s a note the caller may not see (a teammate's pre-team note)", async () => {
    const { svc, repo } = makeService("EDITOR");
    // findOne is scoped to the reader, so a hidden note reads as missing.
    repo.findOne.mockResolvedValue(null);

    const err = await svc
      .remove("u-editor", "a1", "n-private")
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(NotFoundError);
    expect(repo.findOne).toHaveBeenCalledWith("n-private", "a1", "u-editor");
    expect(repo.delete).not.toHaveBeenCalled();
  });

  it("404s when the note is not this application's", async () => {
    const { svc, repo } = makeService();
    repo.findOne.mockResolvedValue(null);

    await expect(
      svc.remove("u-prod", "a1", "n-elsewhere"),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(repo.delete).not.toHaveBeenCalled();
  });

  it("404s when the note went between the read and the delete", async () => {
    const { svc, repo } = makeService();
    repo.delete.mockResolvedValue(false);

    await expect(svc.remove("u-prod", "a1", "n1")).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it("lets the owner delete a teammate's note (UX phase B6)", async () => {
    const { svc, repo } = makeService("OWNER");
    repo.findOne.mockResolvedValue(note({ authorUserId: "u-teammate" }));

    await svc.remove("u-prod", "a1", "n1");

    expect(repo.delete).toHaveBeenCalledWith("n1", "a1");
  });

  it.each(["EDITOR", "REVIEWER"])(
    "refuses an %s deleting a teammate's note with 403",
    async (permission) => {
      const { svc, repo } = makeService(permission);
      repo.findOne.mockResolvedValue(note({ authorUserId: "u-teammate" }));

      const err = await svc
        .remove("u-prod", "a1", "n1")
        .catch((e: unknown) => e);

      expect(err).toBeInstanceOf(ProjectPermissionDeniedError);
      expect(err).toMatchObject({
        params: { permission, action: "NOTE_DELETE_ANY" },
      });
      expect(repo.delete).not.toHaveBeenCalled();
    },
  );
});
