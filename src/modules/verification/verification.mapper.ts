import type { Prisma, Verification } from "@prisma/client";
import type {
  AdminVerificationView,
  UserRole,
  VerificationKind,
  VerificationStatus,
  VerificationView,
} from "@shared";

export type VerificationWithApplicant = Prisma.VerificationGetPayload<{
  include: {
    user: { select: { id: true; role: true; fullName: true; phone: true } };
  };
}>;

/** Admin queue row: the owner view plus who filed it. Still no document key. */
export function toAdminVerificationView(
  v: VerificationWithApplicant,
): AdminVerificationView {
  return {
    ...toVerificationView(v),
    applicant: {
      userId: v.user.id,
      role: v.user.role as UserRole,
      fullName: v.user.fullName ?? null,
      phone: v.user.phone ?? null,
    },
  };
}

/**
 * ⚠️ `documentKey` and `backKey` are absent from VerificationView on purpose
 * and must stay absent. The owner has no use for an object key, and handing
 * one to a client is the first half of building a URL to an identity
 * document. Reviewers read the document through the dedicated admin endpoint,
 * which mints a signed URL that expires.
 */
export function toVerificationView(v: Verification): VerificationView {
  return {
    id: v.id,
    kind: v.kind as VerificationKind,
    // Null for every row written through the Phase 6 document path. Rows
    // predating it keep their pasted URL — see the schema comment.
    documentUrl: v.documentUrl ?? null,
    hasDocument: Boolean(v.documentKey) && !v.documentDeletedAt,
    documentDeletedAt: v.documentDeletedAt
      ? v.documentDeletedAt.toISOString()
      : null,
    note: v.note ?? null,
    status: v.status as VerificationStatus,
    reviewedAt: v.reviewedAt ? v.reviewedAt.toISOString() : null,
    reviewedBy: v.reviewedBy ?? null,
    expiresAt: v.expiresAt ? v.expiresAt.toISOString() : null,
    createdAt: v.createdAt.toISOString(),
    rejectionReason: v.rejectionReason ?? null,
    referenceNumber: v.referenceNumber ?? null,
  };
}
