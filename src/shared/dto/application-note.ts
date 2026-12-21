import { z } from "zod";

// =============================================================================
// Application notes — ON-SET 2 (R-16), the producer's private notes.
// -----------------------------------------------------------------------------
// One producer's own writing about one applicant ("why I liked them").
// PRODUCER-ONLY: never part of a talent-facing payload, an event, a
// notification or an audit-log row. Not to be confused with
// ApplicationView.note, which is the talent's cover note.
//
//   GET    /v1/applications/:applicationId/notes            newest first
//   POST   /v1/applications/:applicationId/notes            { body }
//   DELETE /v1/applications/:applicationId/notes/:noteId    204
// =============================================================================

/** Longest note body, after trimming. */
export const APPLICATION_NOTE_MAX_LENGTH = 2000;

/** Notes one producer may keep on one application (409 APPLICATION_NOTE_LIMIT). */
export const APPLICATION_NOTES_MAX_PER_APPLICATION = 100;

export const CreateApplicationNoteInput = z.object({
  body: z.string().trim().min(1).max(APPLICATION_NOTE_MAX_LENGTH),
});
export type CreateApplicationNoteInput = z.infer<
  typeof CreateApplicationNoteInput
>;

export const ApplicationNoteView = z.object({
  id: z.string(),
  applicationId: z.string(),
  body: z.string(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  // UX phase B6: team notes. Who wrote it (their producer company name; null
  // once that profile is gone) and whether it is the reader's own. Set on
  // every producer read; absent on nothing else, as notes have no other read.
  authorUserId: z.string().optional(),
  authorName: z.string().nullable().optional(),
  mine: z.boolean().optional(),
  // UX phase B6: false on a note written before teams existed, which only
  // its author sees (so only ever with `mine` true); true on team notes.
  teamVisible: z.boolean().optional(),
});
export type ApplicationNoteView = z.infer<typeof ApplicationNoteView>;

export const ApplicationNoteListResult = z.object({
  // Newest first. Since UX phase B6 the team's notes (every author on the
  // project); each author is capped at APPLICATION_NOTES_MAX_PER_APPLICATION
  // and a team at PROJECT_TEAM_MAX + 1 people, so the list is returned whole.
  items: z.array(ApplicationNoteView),
});
export type ApplicationNoteListResult = z.infer<
  typeof ApplicationNoteListResult
>;
