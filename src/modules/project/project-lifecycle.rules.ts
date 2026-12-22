import type { Prisma, Project } from "@prisma/client";

// =============================================================================
// UX phase B3b: finish (close) and archive. One definition behind the
// service's checks and the repository's guarded writes, so the two cannot
// drift apart (as add-role.rules does for adding roles).
// -----------------------------------------------------------------------------
//   ARCHIVE  PUBLISHED → DRAFT with archivedAt set: off discovery, back on the
//            producer's drafts, re-published through the normal submit.
//   FINISH   → CLOSED from PUBLISHED, or from a DRAFT or REJECTED project
//            that was live once (firstPublishedAt): an archived draft, or a
//            live edit that review rejected. Neither can be archived or
//            deleted, and their applications are still open.
// =============================================================================

/** A published project its producer archived back to drafts. */
export function isArchivedDraft(
  project: Pick<Project, "status" | "archivedAt">,
): boolean {
  return project.status === "DRAFT" && project.archivedAt !== null;
}

/** May the project be finished (closed) now? */
export function isClosable(
  project: Pick<Project, "status" | "firstPublishedAt">,
): boolean {
  if (project.status === "PUBLISHED") return true;
  return (
    (project.status === "DRAFT" || project.status === "REJECTED") &&
    project.firstPublishedAt !== null
  );
}

/** isClosable, as the guard on the close write. */
export const CLOSABLE_PROJECT_WHERE = {
  OR: [
    { status: "PUBLISHED" },
    { status: { in: ["DRAFT", "REJECTED"] }, firstPublishedAt: { not: null } },
  ],
} satisfies Prisma.ProjectWhereInput;
