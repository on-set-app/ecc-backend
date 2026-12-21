import { Injectable } from "@nestjs/common";

import {
  APPLICATION_NOTES_MAX_PER_APPLICATION,
  ErrorCodes,
  ProjectActions,
  projectPermissionAllows,
  type ApplicationNoteListResult,
  type ApplicationNoteView,
  type CreateApplicationNoteInput,
} from "@shared";

import { AppError, NotFoundError } from "../../common/errors/app-error";
import { ProjectPermissionDeniedError } from "../project-team/project-team.errors";

import {
  ApplicationNoteRepository,
  type ApplicationNoteWithAuthor,
} from "./application-note.repository";
import { ApplicationService } from "./application.service";

/** 409: this producer already keeps the maximum notes on this applicant. */
export class ApplicationNoteLimitError extends AppError {
  readonly code = ErrorCodes.APPLICATION_NOTE_LIMIT;
  readonly status = 409;
}

export function toApplicationNoteView(
  note: ApplicationNoteWithAuthor,
  readerUserId: string,
): ApplicationNoteView {
  return {
    id: note.id,
    applicationId: note.applicationId,
    body: note.body,
    createdAt: note.createdAt.toISOString(),
    updatedAt: note.updatedAt.toISOString(),
    authorUserId: note.authorUserId,
    authorName: note.author.producerProfile?.companyName ?? null,
    mine: note.authorUserId === readerUserId,
    teamVisible: note.teamVisible,
  };
}

// =============================================================================
// ApplicationNoteService — R-16, the producer's notes on an applicant; since
// UX phase B6 the project team's (every member reads every author's notes).
// Notes written before teams existed stay private to their author: nobody
// else lists, counts or deletes them (404, as for a missing note).
// -----------------------------------------------------------------------------
// Private to the team, so deliberately quiet:
//   - no domain event, no notification, no push: the talent is never told;
//   - no audit-log row and no log line carrying the body.
// Access is the producer application endpoints' own check (404 for an
// application on a project the caller cannot open), then the team
// permission: NOTE_VIEW to read, NOTE_WRITE to add or delete one's own,
// NOTE_DELETE_ANY for a teammate's. While the applicant has blocked the
// project's producer, a new note is refused like every other change to the
// application (403 APPLICATION_CLOSED, round 4 simplification 02); reading
// and deleting still work, as they touch nothing of the talent's. A member
// whose own producer profile the applicant blocked gets the 404 of an
// application they cannot open.
// =============================================================================
@Injectable()
export class ApplicationNoteService {
  constructor(
    private readonly notes: ApplicationNoteRepository,
    private readonly applications: ApplicationService,
  ) {}

  async list(
    userId: string,
    applicationId: string,
  ): Promise<ApplicationNoteListResult> {
    await this.applications.assertProducerMay(
      userId,
      applicationId,
      ProjectActions.NOTE_VIEW,
    );
    const rows = await this.notes.listForApplication(applicationId, userId);
    return { items: rows.map((row) => toApplicationNoteView(row, userId)) };
  }

  async create(
    userId: string,
    applicationId: string,
    input: CreateApplicationNoteInput,
  ): Promise<ApplicationNoteView> {
    await this.applications.assertProducerMayChangeApplication(
      userId,
      applicationId,
      ProjectActions.NOTE_WRITE,
    );
    const result = await this.notes.createCapped(
      applicationId,
      userId,
      input.body,
      APPLICATION_NOTES_MAX_PER_APPLICATION,
    );
    if (result.kind === "limit") {
      throw new ApplicationNoteLimitError(
        "Too many notes on this applicant",
        `You can keep up to ${APPLICATION_NOTES_MAX_PER_APPLICATION} notes on one applicant. Delete one to add another.`,
        { max: APPLICATION_NOTES_MAX_PER_APPLICATION },
      );
    }
    return toApplicationNoteView(result.note, userId);
  }

  async remove(
    userId: string,
    applicationId: string,
    noteId: string,
  ): Promise<void> {
    const permission = await this.applications.assertProducerMay(
      userId,
      applicationId,
      ProjectActions.NOTE_WRITE,
    );
    const note = await this.notes.findOne(noteId, applicationId, userId);
    if (!note) throw new NotFoundError("Note not found");
    if (
      note.authorUserId !== userId &&
      !projectPermissionAllows(permission, ProjectActions.NOTE_DELETE_ANY)
    ) {
      throw new ProjectPermissionDeniedError(
        permission,
        ProjectActions.NOTE_DELETE_ANY,
      );
    }
    const deleted = await this.notes.delete(noteId, applicationId);
    if (!deleted) throw new NotFoundError("Note not found");
  }
}
