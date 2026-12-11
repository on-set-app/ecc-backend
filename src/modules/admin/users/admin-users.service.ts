import { Injectable } from "@nestjs/common";
import type { Prisma, User } from "@prisma/client";

import {
  ADMIN_USER_RECENT_LIMIT,
  hiddenFilterValue,
  type HiddenState,
  type AdminResolveSubjectQuery,
  type AdminUserApplicationRow,
  type AdminUserBookingRow,
  type AdminUserDetail,
  type AdminUserList,
  type AdminUserListQuery,
  type AdminUserSummary,
  type ApplicationStatus,
  type SuspendUserInput,
  type BookingStatus,
  type UserRole,
  type VerificationStatus,
} from "@shared";

import { ConflictError, NotFoundError } from "../../../common/errors/app-error";
import { SuspensionInvalidTransitionError } from "../../../common/errors/domain-errors";
import { PrincipalStatusService } from "../../../infra/principal/principal-status.service";
import { PrismaService } from "../../../infra/prisma/prisma.service";
import { normalizeEgyptPhone } from "../../auth/otp/phone";
import { toMediaAssetView } from "../../media/media.mapper";
import { toProjectView } from "../../project/project.mapper";
import { toReportView } from "../../report/report.mapper";
import { toReviewerVerificationView } from "../../verification/verification.mapper";

// One page per person. Read-only: interventions (suspend etc.) are separate
// endpoints so this surface can never accidentally mutate.
const USER_WITH_PROFILES = {
  talentProfile: true,
  producerProfile: true,
} satisfies Prisma.UserInclude;

type UserWithProfiles = Prisma.UserGetPayload<{
  include: typeof USER_WITH_PROFILES;
}>;

const LOCAL_EGYPT_PHONE = /^(\+20|0)?1[0125]\d{8}$/;

@Injectable()
export class AdminUsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly principals: PrincipalStatusService,
  ) {}

  /** Everyone newest-first; `q` narrows, `role`/`hidden` filter. Offset-paged. */
  async list(query: AdminUserListQuery): Promise<AdminUserList> {
    const hidden = hiddenFilterValue(query.hidden);
    // AND, not spread: both the search and the hidden filter are ORs.
    const and: Prisma.UserWhereInput[] = [
      ...(query.q ? [{ OR: this.searchClauses(query.q) }] : []),
      ...(hidden === undefined ? [] : [hiddenProfileWhere(hidden)]),
    ];
    const where: Prisma.UserWhereInput = {
      ...(query.role ? { role: query.role } : {}),
      ...(and.length ? { AND: and } : {}),
    };
    const skip = (query.page - 1) * query.pageSize;

    const [rows, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        include: USER_WITH_PROFILES,
        orderBy: { createdAt: "desc" },
        skip,
        take: query.pageSize,
      }),
      this.prisma.user.count({ where }),
    ]);

    // One batched read for the page. Resolving each row on its own would fan
    // out to a verification query per talent — up to a full page of sequential
    // round-trips on every list load.
    const latestStatuses = await this.latestVerificationStatuses(rows);
    const items = await Promise.all(
      rows.map((row) =>
        this.toSummary(row, latestStatuses.get(row.id) ?? null),
      ),
    );
    return { items, total, page: query.page, pageSize: query.pageSize };
  }

  /**
   * Newest verification status per user, for the rows that need one (producers
   * read `verified` off their profile instead). Ordered oldest-first so the
   * last write into the map is the newest row.
   */
  private async latestVerificationStatuses(
    rows: readonly UserWithProfiles[],
  ): Promise<Map<string, VerificationStatus>> {
    const userIds = rows
      .filter((row) => !row.producerProfile)
      .map((row) => row.id);
    if (userIds.length === 0) return new Map();

    const verifications = await this.prisma.verification.findMany({
      where: { userId: { in: userIds } },
      orderBy: { createdAt: "asc" },
      select: { userId: true, status: true },
    });

    const latest = new Map<string, VerificationStatus>();
    for (const verification of verifications) {
      latest.set(
        verification.userId,
        verification.status as VerificationStatus,
      );
    }
    return latest;
  }

  private searchClauses(q: string): Prisma.UserWhereInput[] {
    const phone = LOCAL_EGYPT_PHONE.test(q) ? normalizeEgyptPhone(q) : null;
    // QA 2026-11-02: Prisma's `contains` becomes ILIKE '%q%' without
    // escaping, so "%" matched everyone and "_" any character.
    const contains = {
      contains: escapeLikePattern(q),
      mode: "insensitive" as const,
    };
    return [
      { id: q },
      ...(phone ? [{ phone }] : []),
      { phone: { contains: escapeLikePattern(q) } },
      { email: contains },
      { fullName: contains },
      {
        talentProfile: {
          OR: [{ displayName: contains }, { stageName: contains }],
        },
      },
      { producerProfile: { companyName: contains } },
    ];
  }

  async getDetail(userId: string): Promise<AdminUserDetail> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: USER_WITH_PROFILES,
    });
    if (!user) throw new NotFoundError("User not found");

    const talentId = user.talentProfile?.id ?? null;
    const producerId = user.producerProfile?.id ?? null;
    const receivedWhere = await this.reportsReceivedWhere(talentId, producerId);

    const [
      latestVerification,
      projects,
      applications,
      bookings,
      ratingsReceived,
      reportsFiled,
      reportsReceived,
      recentReportsReceived,
      recentReportsFiled,
      recentVerifications,
      recentProjects,
      recentApplications,
      recentBookings,
      mediaAssets,
    ] = await Promise.all([
      this.prisma.verification.findFirst({
        where: { userId },
        orderBy: { createdAt: "desc" },
        select: { status: true },
      }),
      producerId
        ? this.prisma.project.count({ where: { producerId, deletedAt: null } })
        : 0,
      talentId ? this.prisma.application.count({ where: { talentId } }) : 0,
      this.prisma.booking.count({
        where: this.bookingWhere(talentId, producerId),
      }),
      this.prisma.rating.count({
        where: this.ratingsReceivedWhere(talentId, producerId),
      }),
      this.prisma.report.count({ where: { reporterId: userId } }),
      this.prisma.report.count({ where: receivedWhere }),
      this.prisma.report.findMany({
        where: receivedWhere,
        orderBy: { createdAt: "desc" },
        take: ADMIN_USER_RECENT_LIMIT,
      }),
      this.prisma.report.findMany({
        where: { reporterId: userId },
        orderBy: { createdAt: "desc" },
        take: ADMIN_USER_RECENT_LIMIT,
      }),
      this.prisma.verification.findMany({
        where: { userId },
        orderBy: { createdAt: "desc" },
        take: ADMIN_USER_RECENT_LIMIT,
      }),
      producerId
        ? this.prisma.project.findMany({
            where: { producerId, deletedAt: null },
            orderBy: { createdAt: "desc" },
            take: ADMIN_USER_RECENT_LIMIT,
            include: { roles: { orderBy: { createdAt: "asc" } } },
          })
        : [],
      talentId
        ? this.prisma.application.findMany({
            where: { talentId },
            orderBy: { createdAt: "desc" },
            take: ADMIN_USER_RECENT_LIMIT,
            include: {
              role: {
                select: {
                  title: true,
                  project: { select: { id: true, title: true } },
                },
              },
            },
          })
        : [],
      this.prisma.booking.findMany({
        where: this.bookingWhere(talentId, producerId),
        orderBy: { issuedAt: "desc" },
        take: ADMIN_USER_RECENT_LIMIT,
        include: {
          role: {
            select: {
              title: true,
              project: { select: { id: true, title: true } },
            },
          },
          producer: { select: { companyName: true } },
          talent: { select: { displayName: true } },
        },
      }),
      // The published gallery, in the order the app renders it. Soft-deleted
      // assets stay hidden: a moderator judges what the profile shows today.
      talentId
        ? this.prisma.mediaAsset.findMany({
            where: { talentId, deletedAt: null },
            orderBy: [{ position: "asc" }, { createdAt: "asc" }],
          })
        : [],
    ]);

    return {
      user: await this.toSummary(user, latestVerification?.status ?? null),
      talentProfile: user.talentProfile
        ? {
            id: user.talentProfile.id,
            displayName: user.talentProfile.displayName,
            stageName: user.talentProfile.stageName ?? null,
            slug: user.talentProfile.slug ?? null,
            city: user.talentProfile.city,
            governorate: user.talentProfile.governorate,
            categories: [...user.talentProfile.categories],
            dob: user.talentProfile.dob.toISOString(),
            visibility: user.talentProfile.visibility,
            ...hiddenStateOf(user.talentProfile),
          }
        : null,
      producerProfile: user.producerProfile
        ? {
            id: user.producerProfile.id,
            companyName: user.producerProfile.companyName,
            companyType: user.producerProfile.companyType,
            city: user.producerProfile.city,
            governorate: user.producerProfile.governorate,
            verified: user.producerProfile.verified,
            canSearchTalent: user.producerProfile.canSearchTalent,
            firstProjectApprovedAt:
              user.producerProfile.firstProjectApprovedAt?.toISOString() ??
              null,
            ratingAvg: user.producerProfile.ratingAvg ?? null,
            ratingCount: user.producerProfile.ratingCount,
            ...hiddenStateOf(user.producerProfile),
          }
        : null,
      media: mediaAssets.map(toMediaAssetView),
      latestVerificationStatus:
        (latestVerification?.status as VerificationStatus | undefined) ?? null,
      counts: {
        projects,
        applications,
        bookings,
        ratingsReceived,
        reportsFiled,
        reportsReceived,
      },
      recent: {
        reportsReceived: recentReportsReceived.map(toReportView),
        reportsFiled: recentReportsFiled.map(toReportView),
        verifications: recentVerifications.map(toReviewerVerificationView),
        projects: recentProjects.map((p) => toProjectView(p, "ADMIN")),
        applications: recentApplications.map(
          (a): AdminUserApplicationRow => ({
            id: a.id,
            status: a.status as ApplicationStatus,
            roleTitle: a.role.title,
            projectId: a.role.project.id,
            projectTitle: a.role.project.title,
            createdAt: a.createdAt.toISOString(),
          }),
        ),
        bookings: recentBookings.map(
          (b): AdminUserBookingRow => ({
            id: b.id,
            status: b.status as BookingStatus,
            roleTitle: b.role.title,
            projectId: b.role.project.id,
            projectTitle: b.role.project.title,
            counterpart: talentId
              ? b.producer.companyName
              : b.talent.displayName,
            issuedAt: b.issuedAt.toISOString(),
          }),
        ),
      },
    };
  }

  /**
   * Suspend a non-admin account. Enforcement lives in SuspensionGuard (writes
   * refused, reads allowed). Admins are suspended through provisioning, never
   * from here — an admin must not be able to lock out another admin by API.
   */
  async suspend(
    userId: string,
    adminUserId: string,
    input: SuspendUserInput,
  ): Promise<AdminUserSummary> {
    const user = await this.findOrThrow(userId);
    if (user.role === "ADMIN") {
      throw new SuspensionInvalidTransitionError(
        "Admin accounts cannot be suspended here",
      );
    }
    if (user.suspendedAt) {
      throw new SuspensionInvalidTransitionError(
        "Account is already suspended",
      );
    }
    // Conditional write: if another admin suspended in between, the count is
    // 0 and the loser gets the same 409 instead of silently overwriting.
    const { count } = await this.prisma.user.updateMany({
      where: { id: userId, suspendedAt: null },
      data: {
        suspendedAt: new Date(),
        suspendedBy: adminUserId,
        suspensionReason: input.reason,
      },
    });
    if (count === 0) {
      throw new SuspensionInvalidTransitionError(
        "Account is already suspended",
      );
    }
    await this.principals.invalidate(userId);
    return this.toSummary(await this.findOrThrow(userId));
  }

  async unsuspend(userId: string): Promise<AdminUserSummary> {
    const user = await this.findOrThrow(userId);
    if (!user.suspendedAt) {
      throw new SuspensionInvalidTransitionError("Account is not suspended");
    }
    const { count } = await this.prisma.user.updateMany({
      where: { id: userId, suspendedAt: { not: null } },
      data: { suspendedAt: null, suspendedBy: null, suspensionReason: null },
    });
    if (count === 0) {
      throw new SuspensionInvalidTransitionError("Account is not suspended");
    }
    await this.principals.invalidate(userId);
    return this.toSummary(await this.findOrThrow(userId));
  }

  /**
   * Undo a self-delete (decision H: locked, restorable, erased later).
   * Only the profiles that went down with the account (same `deletedAt`
   * instant) come back, and old sessions stay revoked — the user signs in
   * again. QA 2026-11-02: self-delete forces the talent profile HIDDEN, so
   * restore puts it back to PUBLIC (the default) — otherwise a "restored"
   * talent stayed invisible with nothing telling them why. A moderation
   * hide (hiddenAt) is separate and survives the restore.
   */
  async restore(userId: string): Promise<AdminUserSummary> {
    const user = await this.findOrThrow(userId);
    if (!user.deletedAt) {
      throw new ConflictError("Account is not deleted");
    }
    const lockedAt = user.deletedAt;
    const [{ count }] = await this.prisma.$transaction([
      this.prisma.user.updateMany({
        where: { id: userId, deletedAt: lockedAt },
        data: { deletedAt: null },
      }),
      this.prisma.talentProfile.updateMany({
        where: { userId, deletedAt: lockedAt },
        data: { deletedAt: null, visibility: "PUBLIC" },
      }),
      this.prisma.producerProfile.updateMany({
        where: { userId, deletedAt: lockedAt },
        data: { deletedAt: null },
      }),
    ]);
    if (count === 0) {
      throw new ConflictError("Account is not deleted");
    }
    await this.principals.invalidate(userId);
    return this.toSummary(await this.findOrThrow(userId));
  }

  private async findOrThrow(userId: string): Promise<UserWithProfiles> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: USER_WITH_PROFILES,
    });
    if (!user) throw new NotFoundError("User not found");
    return user;
  }

  /** A report's subject → the person behind it. */
  async resolveSubject(
    query: AdminResolveSubjectQuery,
  ): Promise<AdminUserSummary> {
    const userId = await this.subjectOwnerUserId(query);
    if (!userId) throw new NotFoundError("Report subject not found");
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: USER_WITH_PROFILES,
    });
    if (!user) throw new NotFoundError("Report subject not found");
    return this.toSummary(user);
  }

  private async subjectOwnerUserId(
    query: AdminResolveSubjectQuery,
  ): Promise<string | null> {
    switch (query.subjectType) {
      case "TALENT_PROFILE": {
        const row = await this.prisma.talentProfile.findUnique({
          where: { id: query.subjectId },
          select: { userId: true },
        });
        return row?.userId ?? null;
      }
      case "PRODUCER_PROFILE": {
        const row = await this.prisma.producerProfile.findUnique({
          where: { id: query.subjectId },
          select: { userId: true },
        });
        return row?.userId ?? null;
      }
      case "PROJECT": {
        const [row] = await this.prisma.project.findMany({
          where: { id: query.subjectId },
          select: { producer: { select: { userId: true } } },
          take: 1,
        });
        return row?.producer.userId ?? null;
      }
      case "MESSAGE": {
        const row = await this.prisma.message.findUnique({
          where: { id: query.subjectId },
          select: { fromId: true },
        });
        return row?.fromId ?? null;
      }
      default:
        return null;
    }
  }

  private async toSummary(
    user: UserWithProfiles,
    latestVerificationStatus?: VerificationStatus | null,
  ): Promise<AdminUserSummary> {
    const verified = await this.isVerified(user, latestVerificationStatus);
    return {
      id: user.id,
      role: user.role as UserRole,
      phone: user.phone ?? null,
      email: user.email ?? null,
      fullName: user.fullName ?? null,
      displayName:
        user.talentProfile?.displayName ??
        user.producerProfile?.companyName ??
        null,
      verified,
      createdAt: user.createdAt.toISOString(),
      deletedAt: user.deletedAt?.toISOString() ?? null,
      suspendedAt: user.suspendedAt?.toISOString() ?? null,
      suspensionReason: user.suspensionReason ?? null,
    };
  }

  private async isVerified(
    user: UserWithProfiles,
    latestVerificationStatus?: VerificationStatus | null,
  ): Promise<boolean> {
    if (user.producerProfile) return user.producerProfile.verified;
    if (latestVerificationStatus !== undefined)
      return latestVerificationStatus === "APPROVED";
    const latest = await this.prisma.verification.findFirst({
      where: { userId: user.id },
      orderBy: { createdAt: "desc" },
      select: { status: true },
    });
    return latest?.status === "APPROVED";
  }

  private bookingWhere(
    talentId: string | null,
    producerId: string | null,
  ): Prisma.BookingWhereInput {
    if (talentId) return { talentId };
    if (producerId) return { producerId };
    return { id: "__none__" };
  }

  private ratingsReceivedWhere(
    talentId: string | null,
    producerId: string | null,
  ): Prisma.RatingWhereInput {
    // direction tells who is being rated; a talent receives PRODUCER_RATES_TALENT
    // ratings and vice versa. Filtering by the profile id alone overcounts.
    if (talentId) return { talentId, direction: "PRODUCER_RATES_TALENT" };
    if (producerId) return { producerId, direction: "TALENT_RATES_PRODUCER" };
    return { id: "__none__" };
  }

  private async reportsReceivedWhere(
    talentId: string | null,
    producerId: string | null,
  ): Promise<Prisma.ReportWhereInput> {
    const or: Prisma.ReportWhereInput[] = [];
    if (talentId)
      or.push({ subjectType: "TALENT_PROFILE", subjectId: talentId });
    if (producerId) {
      or.push({ subjectType: "PRODUCER_PROFILE", subjectId: producerId });
      const projects = await this.prisma.project.findMany({
        where: { producerId },
        select: { id: true },
      });
      if (projects.length) {
        or.push({
          subjectType: "PROJECT",
          subjectId: { in: projects.map((p) => p.id) },
        });
      }
    }
    return or.length ? { OR: or } : { id: "__none__" };
  }
}

/** Escape ILIKE metacharacters so the admin's query is matched literally. */
export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function hiddenProfileWhere(hidden: boolean): Prisma.UserWhereInput {
  if (hidden) {
    return {
      OR: [
        { talentProfile: { hiddenAt: { not: null } } },
        { producerProfile: { hiddenAt: { not: null } } },
      ],
    };
  }
  return {
    AND: [
      { OR: [{ talentProfile: null }, { talentProfile: { hiddenAt: null } }] },
      {
        OR: [
          { producerProfile: null },
          { producerProfile: { hiddenAt: null } },
        ],
      },
    ],
  };
}

function hiddenStateOf(profile: {
  hiddenAt: Date | null;
  hiddenReason: string | null;
  hiddenBy: string | null;
}): HiddenState {
  return {
    hiddenAt: profile.hiddenAt?.toISOString() ?? null,
    hiddenReason: profile.hiddenReason,
    hiddenBy: profile.hiddenBy,
  };
}

export type { User };
