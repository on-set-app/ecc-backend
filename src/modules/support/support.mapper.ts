import type { SupportRequest } from "@prisma/client";

import type {
  AdminSupportRequestView,
  SupportRequestView,
  UserRole,
} from "@shared";

import type { SupportRequestForAdmin } from "./support.repository";

/** The requester's receipt: the stored (redacted) text. */
export function toSupportRequestView(row: SupportRequest): SupportRequestView {
  return {
    id: row.id,
    subject: row.subject,
    message: row.message,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toAdminSupportRequestView(
  row: SupportRequestForAdmin,
): AdminSupportRequestView {
  const user = row.user;
  return {
    id: row.id,
    subject: row.subject,
    message: row.message,
    flagged: row.flagged,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
    resolvedBy: row.resolver
      ? { userId: row.resolver.id, email: row.resolver.email ?? null }
      : null,
    resolutionNote: row.resolutionNote ?? null,
    requester: {
      userId: user.id,
      role: user.role as UserRole,
      name:
        user.talentProfile?.displayName ??
        user.producerProfile?.companyName ??
        user.fullName ??
        null,
      email: user.email ?? null,
    },
  };
}
