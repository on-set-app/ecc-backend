import { RoleNotOpenError } from "../../common/errors/domain-errors";

/**
 * Producer-side work on an application (shortlist, tape request) needs a
 * live call: PUBLISHED and not deleted. Shared with TapeService, which
 * cannot import ApplicationModule.
 */
export function assertProjectOpen(project: {
  readonly status: string;
  readonly deletedAt: Date | null;
}): void {
  if (project.status !== "PUBLISHED" || project.deletedAt !== null) {
    throw new RoleNotOpenError(
      "This project is not open",
      "Applicants can only be moved forward while the call is live.",
      { projectStatus: project.status },
    );
  }
}
