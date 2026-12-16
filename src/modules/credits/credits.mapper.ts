import type { CreditView, ProductionView } from "@shared";

import { ProjectTypeValues, type ProjectType } from "../../shared/enums";

import type { CreditRow, ProductionRow } from "./credits.repository";

// =============================================================================
// CreditsMapper — Prisma rows → DTO.
// =============================================================================

export function toCreditView(row: CreditRow): CreditView {
  // Defensive guard: CreditRow's type encodes completedAt as non-null
  // (the repo's WHERE clause guarantees it), but if a future code path
  // bypasses the repo and constructs a CreditRow directly, this catches
  // the bug at the boundary instead of letting `.toISOString()` blow up.
  if (!row.completedAt) {
    throw new Error(
      "Credit row has null completedAt — repository invariant broken",
    );
  }
  return {
    bookingId: row.id,
    projectId: row.role.project.id,
    projectTitle: row.role.project.title,
    projectType: row.role.project.type,
    projectTypeKey: row.role.project.typeKey,
    roleTitle: row.role.title,
    producerId: row.producer.id,
    producerCompanyName: row.producer.companyName,
    producerVerified: row.producer.verified,
    completedAt: row.completedAt.toISOString(),
  };
}

export function toProductionView(row: ProductionRow): ProductionView {
  // Raw query returns projectType as text; widen back to the enum after
  // verifying the value. Unknown variants signal a schema/code drift —
  // we throw rather than swallow because a productions panel showing
  // some-but-not-all projects would be silently wrong; better to fail
  // loud and surface the drift than ship partial data.
  const projectType = isProjectType(row.projectType) ? row.projectType : null;
  if (!projectType) {
    throw new Error(
      `Unknown ProjectType in production row: ${row.projectType}`,
    );
  }
  return {
    projectId: row.projectId,
    projectTitle: row.projectTitle,
    projectType,
    projectTypeKey: row.projectTypeKey,
    city: row.city,
    talentCount: row.talentCount,
    lastCompletedAt: row.lastCompletedAt.toISOString(),
  };
}

function isProjectType(value: string): value is ProjectType {
  return (ProjectTypeValues as readonly string[]).includes(value);
}
