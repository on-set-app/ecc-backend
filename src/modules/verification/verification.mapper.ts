import type { Verification } from '@prisma/client';
import type { VerificationKind, VerificationStatus, VerificationView } from '@shared';

export function toVerificationView(v: Verification): VerificationView {
  return {
    id: v.id,
    kind: v.kind as VerificationKind,
    documentUrl: v.documentUrl,
    note: v.note ?? null,
    status: v.status as VerificationStatus,
    reviewedAt: v.reviewedAt ? v.reviewedAt.toISOString() : null,
    reviewedBy: v.reviewedBy ?? null,
    expiresAt: v.expiresAt ? v.expiresAt.toISOString() : null,
    createdAt: v.createdAt.toISOString(),
    rejectionReason: v.rejectionReason ?? null,
  };
}
