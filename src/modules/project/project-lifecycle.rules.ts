import type { Prisma, Project } from "@prisma/client";

// =============================================================================
// UX phase B3b: finish (close) and archive. One definition behind the
// service's checks and the repository's guarded writes, so the two cannot
// drift apart (as add-role.rules does for adding roles).
// -----------------------------------------------------------------------------
//   ARCHIVE  PUBLISHED → DRAFT with archivedAt set: off discovery, back on the
//            producer's drafts, re-published through the normal submit.
//   FINISH   PUBLISHED, or an archived draft → CLOSED.
// =============================================================================

type LifecycleFacts = Pick<Project, "status" | "archivedAt">;

/** A published project its producer archived back to drafts. */
export function isArchivedDraft(project: LifecycleFacts): boolean {
  return project.status === "DRAFT" && project.archivedAt !== null;
}

/** May the project be finished (closed) now? */
export function isClosable(project: LifecycleFacts): boolean {
  return project.status === "PUBLISHED" || isArchivedDraft(project);
}

/** isClosable, as the guard on the close write. */
export const CLOSABLE_PROJECT_WHERE = {
  OR: [{ status: "PUBLISHED" }, { status: "DRAFT", archivedAt: { not: null } }],
} satisfies Prisma.ProjectWhereInput;
