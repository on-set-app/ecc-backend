import { Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";

import type {
  AdminAuditActor,
  AdminAuditFacets,
  AdminAuditList,
  AdminAuditListQuery,
  AdminAuditRow,
} from "@shared";

import { PrismaService } from "../../../infra/prisma/prisma.service";

const ACTOR_SELECT = {
  id: true,
  email: true,
  fullName: true,
  role: true,
} satisfies Prisma.UserSelect;

type ActorRow = Prisma.UserGetPayload<{ select: typeof ACTOR_SELECT }>;

/**
 * Read-only audit trail for the back office. Newest first, offset-paged like
 * the user list, filtered by exact actor / action / subject. Nothing here
 * writes — the viewer must never be able to edit the record it shows.
 */
@Injectable()
export class AdminAuditService {
  constructor(private readonly prisma: PrismaService) {}

  async list(query: AdminAuditListQuery): Promise<AdminAuditList> {
    const where: Prisma.AuditLogWhereInput = {
      ...(query.actorId ? { actorId: query.actorId } : {}),
      ...(query.action ? { action: query.action } : {}),
      ...(query.subjectType ? { subjectType: query.subjectType } : {}),
      ...(query.subjectId ? { subjectId: query.subjectId } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.auditLog.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        include: { actor: { select: ACTOR_SELECT } },
      }),
      this.prisma.auditLog.count({ where }),
    ]);
    return {
      items: rows.map(
        (row): AdminAuditRow => ({
          id: row.id,
          actor: row.actor ? toActor(row.actor) : null,
          action: row.action,
          subjectType: row.subjectType,
          subjectId: row.subjectId,
          params: isRecord(row.params) ? row.params : null,
          ip: row.ip,
          createdAt: row.createdAt.toISOString(),
        }),
      ),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  /** Filter options: every action ever logged, and every admin who acted. */
  async facets(): Promise<AdminAuditFacets> {
    const [actions, actors] = await Promise.all([
      this.prisma.auditLog.findMany({
        distinct: ["action"],
        select: { action: true },
        orderBy: { action: "asc" },
      }),
      this.prisma.user.findMany({
        where: { role: "ADMIN" },
        select: ACTOR_SELECT,
        orderBy: { email: "asc" },
      }),
    ]);
    return {
      actions: actions.map((a) => a.action),
      actors: actors.map(toActor),
    };
  }
}

function toActor(row: ActorRow): AdminAuditActor {
  return {
    userId: row.id,
    email: row.email,
    fullName: row.fullName,
    role: row.role,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
