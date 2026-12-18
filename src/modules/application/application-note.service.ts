import { Injectable } from "@nestjs/common";
import type { ApplicationNote } from "@prisma/client";

import {
  APPLICATION_NOTES_MAX_PER_APPLICATION,
  ErrorCodes,
  type ApplicationNoteListResult,
  type ApplicationNoteView,
  type CreateApplicationNoteInput,
} from "@shared";

import { AppError, NotFoundError } from "../../common/errors/app-error";

import { ApplicationNoteRepository } from "./application-note.repository";
import { ApplicationService } from "./application.service";

/** 409: this producer already keeps the maximum notes on this applicant. */
export class ApplicationNoteLimitError extends AppError {
  readonly code = ErrorCodes.APPLICATION_NOTE_LIMIT;
  readonly status = 409;
}

export function toApplicationNoteView(
  note: ApplicationNote,
): ApplicationNoteView {
  return {
    id: note.id,
    applicationId: note.applicationId,
    body: note.body,
    createdAt: note.createdAt.toISOString(),
    updatedAt: note.updatedAt.toISOString(),
  };
}

// =============================================================================
// ApplicationNoteService — R-16, the producer's private notes on an applicant.
// -----------------------------------------------------------------------------
// Private writing, so deliberately quiet:
//   - no domain event, no notification, no push: the talent is never told;
//   - no audit-log row and no log line carrying the body.
// Ownership is the producer application endpoints' own check (404 for an
// application on someone else's project), then every query is also scoped
// to the author. While the applicant has blocked the producer, a new note is
// refused like every other change to the application (403
// APPLICATION_CLOSED, round 4 simplification 02); reading and deleting the
// producer's own notes still work, as they touch nothing of the talent's.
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
    await this.applications.assertProducerOwnsApplication(
      userId,
      applicationId,
    );
    const rows = await this.notes.listForAuthor(applicationId, userId);
    return { items: rows.map(toApplicationNoteView) };
  }

  async create(
    userId: string,
    applicationId: string,
    input: CreateApplicationNoteInput,
  ): Promise<ApplicationNoteView> {
    await this.applications.assertProducerMayChangeApplication(
      userId,
      applicationId,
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
    return toApplicationNoteView(result.note);
  }

  async remove(
    userId: string,
    applicationId: string,
    noteId: string,
  ): Promise<void> {
    await this.applications.assertProducerOwnsApplication(
      userId,
      applicationId,
    );
    const deleted = await this.notes.deleteForAuthor(
      noteId,
      applicationId,
      userId,
    );
    if (!deleted) throw new NotFoundError("Note not found");
  }
}
