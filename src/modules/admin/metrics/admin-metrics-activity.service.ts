import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";

import {
  ActivityKinds,
  ActivitySubjectTypeValues,
  Roles,
  type ActivityFeed,
  type ActivityItem,
  type ActivityKind,
  type ActivityQuery,
  type ActivitySubjectType,
} from "@shared";

import { PrismaService } from "../../../infra/prisma/prisma.service";

import { mergeActivity } from "./activity-merge";
import { applicantName, humanizeEnum, reportLabel } from "./metrics-format";
import { REVIEW_PROJECT_STATUS, SIGNUP_ROLES } from "./metrics.constants";
import {
  APPLICANT_SELECT,
  DECISION_ACTIONS,
  PROJECT_SINCE,
  utcInstant,
} from "./metrics-sql";

type Page = { take: number; lt: Date | undefined };

const ROLE_WITH_PROJECT = {
  select: { title: true, project: { select: { title: true } } },
} as const satisfies Prisma.RoleDefaultArgs;

const SUBJECT_TYPES: ReadonlySet<string> = new Set(ActivitySubjectTypeValues);

function at(lt: Date | undefined): { lt: Date } | undefined {
  return lt ? { lt } : undefined;
}

function entry(
  kind: ActivityKind,
  rowId: string,
  when: Date,
  fields: Partial<Omit<ActivityItem, "id" | "kind" | "at">>,
): ActivityItem {
  return {
    id: `${kind}:${rowId}`,
    kind,
    at: when.toISOString(),
    actor: fields.actor ?? null,
    target: fields.target ?? null,
    action: fields.action ?? null,
    tag: fields.tag ?? null,
    typeKey: fields.typeKey ?? null,
    subject: fields.subject ?? null,
  };
}

/** "Lead · Cairo Nights". */
function roleTarget(role: {
  title: string;
  project: { title: string };
}): string {
  return `${role.title} · ${role.project.title}`;
}

/**
 * The live feed: newest events from every source, merged. Each source reads
 * at most `limit` rows older than `before`, then the merge keeps `limit`.
 *
 * Text choices (beyond the plan):
 * - actor: talent display name, producer company, applicant name, or the
 *   admin's email; reports carry no actor (the reporter is shown only in the
 *   report queue itself).
 * - target: project title, "role · project", report "reason · subject",
 *   humanised verification kind; admin actions resolve project titles and
 *   user names, other subjects stay null.
 * - projectSubmitted is a project currently PENDING_REVIEW at submittedAt
 *   (updatedAt for rows stamped before the column); projectPublished is
 *   firstPublishedAt.
 * - adminAction covers only ADMIN_DECISION_ACTIONS (no login/view noise).
 */
@Injectable()
export class AdminMetricsActivityService {
  constructor(private readonly prisma: PrismaService) {}

  async feed(query: ActivityQuery): Promise<ActivityFeed> {
    const page: Page = {
      take: query.limit,
      lt: query.before ? new Date(query.before) : undefined,
    };
    const sources = await Promise.all([
      this.signups(page),
      this.projectsSubmitted(page),
      this.projectsPublished(page),
      this.applications(page),
      this.bookingsAccepted(page),
      this.reports(page),
      this.verifications(page),
      this.adminActions(page),
    ]);
    return mergeActivity(sources, query.limit);
  }

  private async signups({ take, lt }: Page): Promise<ActivityItem[]> {
    const rows = await this.prisma.user.findMany({
      where: {
        role: { in: [...SIGNUP_ROLES] },
        deletedAt: null,
        createdAt: at(lt),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take,
      select: {
        id: true,
        role: true,
        createdAt: true,
        ...APPLICANT_SELECT,
      },
    });
    return rows.map((u) =>
      entry(
        u.role === Roles.TALENT
          ? ActivityKinds.TALENT_JOINED
          : ActivityKinds.PRODUCER_JOINED,
        u.id,
        u.createdAt,
        { actor: applicantName(u), subject: { type: "user", id: u.id } },
      ),
    );
  }

  /**
   * At COALESCE(submittedAt, updatedAt): when it last entered review, else
   * its last touch for rows stamped before the column. The same expression
   * orders the page and bounds `before`, so paging stays consistent.
   */
  private async projectsSubmitted({ take, lt }: Page): Promise<ActivityItem[]> {
    const rows = await this.prisma.$queryRaw<
      {
        id: string;
        title: string;
        type: string;
        typeKey: string;
        at: Date;
        company: string;
      }[]
    >`
      SELECT p."id", p."title", p."type", p."typeKey", ${PROJECT_SINCE} AS "at",
        pp."companyName" AS "company"
      FROM "Project" p JOIN "ProducerProfile" pp ON pp."id" = p."producerId"
      WHERE p."status" = ${REVIEW_PROJECT_STATUS}::"ProjectStatus" AND p."deletedAt" IS NULL
        ${lt ? Prisma.sql`AND ${PROJECT_SINCE} < ${utcInstant(lt)}` : Prisma.empty}
      ORDER BY 4 DESC, p."id" DESC
      LIMIT ${take}`;
    return rows.map((p) =>
      entry(ActivityKinds.PROJECT_SUBMITTED, p.id, p.at, {
        actor: p.company,
        target: p.title,
        tag: p.type,
        typeKey: p.typeKey,
        subject: { type: "project", id: p.id },
      }),
    );
  }

  private async projectsPublished({ take, lt }: Page): Promise<ActivityItem[]> {
    const rows = await this.prisma.project.findMany({
      where: { deletedAt: null, firstPublishedAt: lt ? { lt } : { not: null } },
      orderBy: [{ firstPublishedAt: "desc" }, { id: "desc" }],
      take,
      select: {
        id: true,
        title: true,
        type: true,
        typeKey: true,
        firstPublishedAt: true,
        producer: { select: { companyName: true } },
      },
    });
    return rows.flatMap((p) =>
      p.firstPublishedAt
        ? [
            entry(ActivityKinds.PROJECT_PUBLISHED, p.id, p.firstPublishedAt, {
              actor: p.producer.companyName,
              target: p.title,
              tag: p.type,
              typeKey: p.typeKey,
              subject: { type: "project", id: p.id },
            }),
          ]
        : [],
    );
  }

  private async applications({ take, lt }: Page): Promise<ActivityItem[]> {
    const rows = await this.prisma.application.findMany({
      where: {
        createdAt: at(lt),
        talent: { deletedAt: null },
        role: { project: { deletedAt: null } },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take,
      select: {
        id: true,
        createdAt: true,
        talent: { select: { displayName: true } },
        role: ROLE_WITH_PROJECT,
      },
    });
    return rows.map((a) =>
      entry(ActivityKinds.APPLICATION, a.id, a.createdAt, {
        actor: a.talent.displayName,
        target: roleTarget(a.role),
        subject: { type: "application", id: a.id },
      }),
    );
  }

  private async bookingsAccepted({ take, lt }: Page): Promise<ActivityItem[]> {
    const rows = await this.prisma.booking.findMany({
      where: {
        acceptedAt: lt ? { lt } : { not: null },
        role: { project: { deletedAt: null } },
      },
      orderBy: [{ acceptedAt: "desc" }, { id: "desc" }],
      take,
      select: {
        id: true,
        acceptedAt: true,
        talent: { select: { displayName: true } },
        role: ROLE_WITH_PROJECT,
      },
    });
    return rows.flatMap((b) =>
      b.acceptedAt
        ? [
            entry(ActivityKinds.BOOKING_ACCEPTED, b.id, b.acceptedAt, {
              actor: b.talent.displayName,
              target: roleTarget(b.role),
              subject: { type: "booking", id: b.id },
            }),
          ]
        : [],
    );
  }

  private async reports({ take, lt }: Page): Promise<ActivityItem[]> {
    const rows = await this.prisma.report.findMany({
      where: { createdAt: at(lt) },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take,
      select: {
        id: true,
        reason: true,
        subjectType: true,
        priority: true,
        createdAt: true,
      },
    });
    return rows.map((r) =>
      entry(ActivityKinds.REPORT_FILED, r.id, r.createdAt, {
        target: reportLabel(r),
        tag: r.priority,
        subject: { type: "report", id: r.id },
      }),
    );
  }

  private async verifications({ take, lt }: Page): Promise<ActivityItem[]> {
    const rows = await this.prisma.verification.findMany({
      where: { createdAt: at(lt) },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take,
      select: {
        id: true,
        kind: true,
        createdAt: true,
        user: { select: APPLICANT_SELECT },
      },
    });
    return rows.map((v) =>
      entry(ActivityKinds.VERIFICATION_SUBMITTED, v.id, v.createdAt, {
        actor: applicantName(v.user),
        target: humanizeEnum(v.kind),
        subject: { type: "verification", id: v.id },
      }),
    );
  }

  private async adminActions({ take, lt }: Page): Promise<ActivityItem[]> {
    const rows = await this.prisma.auditLog.findMany({
      where: { action: { in: DECISION_ACTIONS }, createdAt: at(lt) },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take,
      select: {
        id: true,
        action: true,
        subjectType: true,
        subjectId: true,
        createdAt: true,
        actor: { select: { email: true } },
      },
    });
    const targets = await this.auditTargets(rows);
    return rows.map((row) => {
      const subject = toSubject(row.subjectType, row.subjectId);
      return entry(ActivityKinds.ADMIN_ACTION, row.id, row.createdAt, {
        actor: row.actor?.email ?? null,
        action: row.action,
        target: subject
          ? (targets.get(`${subject.type}:${subject.id}`) ?? null)
          : null,
        subject,
      });
    });
  }

  /** Project titles and user names for audit subjects, two reads at most. */
  private async auditTargets(
    rows: readonly { subjectType: string | null; subjectId: string | null }[],
  ): Promise<Map<string, string>> {
    const idsOf = (type: string) => [
      ...new Set(
        rows.flatMap((r) =>
          r.subjectType === type && r.subjectId ? [r.subjectId] : [],
        ),
      ),
    ];
    const projectIds = idsOf("project");
    const userIds = idsOf("user");
    // Skip the reads entirely when no row points at that kind of subject.
    const [projects, users] = await Promise.all([
      projectIds.length === 0
        ? []
        : this.prisma.project.findMany({
            where: { id: { in: projectIds } },
            select: { id: true, title: true },
          }),
      userIds.length === 0
        ? []
        : this.prisma.user.findMany({
            where: { id: { in: userIds } },
            select: { id: true, email: true, ...APPLICANT_SELECT },
          }),
    ]);
    return new Map([
      ...projects.map((p) => [`project:${p.id}`, p.title] as const),
      ...users.flatMap((u) => {
        const name = applicantName(u) ?? u.email;
        return name ? [[`user:${u.id}`, name] as const] : [];
      }),
    ]);
  }
}

/** Audit subjects the feed can link to; profile ids and the like stay null. */
function toSubject(
  type: string | null,
  id: string | null,
): { type: ActivitySubjectType; id: string } | null {
  if (!type || !id || !SUBJECT_TYPES.has(type)) return null;
  return { type: type as ActivitySubjectType, id };
}
