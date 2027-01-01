import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";

import { PrismaService } from "../../infra/prisma/prisma.service";

// =============================================================================
// ClientLinkRepository — R-18/R-19 data access.
// -----------------------------------------------------------------------------
// Producer reads are scoped by the owning producer's user id in the WHERE
// clause itself (a link on someone else's project is simply not found).
//
// Public reads SELECT, never include: the talent projection below is the
// complete list of talent columns the client page can ever see. Contact
// details (User.email/phone, socialLinks, guardian*, website) are not in it,
// so no later template change can leak them by accident.
// =============================================================================

/** The talent columns the public page is allowed to read. */
const PUBLIC_TALENT_SELECT = {
  id: true,
  displayName: true,
  stageName: true,
  dob: true,
  hideAge: true,
  city: true,
  governorate: true,
  locationPrecision: true,
  heightCm: true,
  isMinor: true,
  visibility: true,
  hiddenAt: true,
  deletedAt: true,
  blockedProducers: true,
  user: { select: { deletedAt: true, suspendedAt: true } },
} satisfies Prisma.TalentProfileSelect;

const ENTRY_APPLICATION_SELECT = {
  id: true,
  status: true,
  selectedMediaIds: true,
  talent: { select: PUBLIC_TALENT_SELECT },
} satisfies Prisma.ApplicationSelect;

// UX phase B3a: the fields isApprovalLive reads, for the visibility rule.
const PRODUCER_VERIFICATION_SELECT = {
  entityType: true,
  verified: true,
  verifiedAt: true,
  verificationExpiresAt: true,
  verifiedEntityType: true,
} satisfies Prisma.ProducerProfileSelect;

const OWNER_STATE_SELECT = {
  id: true,
  title: true,
  deletedAt: true,
  hiddenAt: true,
  producerId: true,
  producer: {
    select: {
      companyName: true,
      deletedAt: true,
      hiddenAt: true,
      user: { select: { deletedAt: true, suspendedAt: true } },
      // UX phase B3a.
      ...PRODUCER_VERIFICATION_SELECT,
    },
  },
} satisfies Prisma.ProjectSelect;

// UX phase B6: the link creator's own producer profile, whose blocks hide
// talents from the link too (linkProducerIds), with its verification (UX
// phase B3a, entryAudience).
const CREATOR_SELECT = {
  select: {
    producerProfile: {
      select: { id: true, ...PRODUCER_VERIFICATION_SELECT },
    },
  },
} satisfies Prisma.UserDefaultArgs;

const PAGE_SELECT = {
  id: true,
  ownerUserId: true,
  owner: CREATOR_SELECT,
  includePhotos: true,
  includeNotes: true,
  pin: true,
  pinAttempts: true,
  pinLockedUntil: true,
  expiresAt: true,
  disabledAt: true,
  role: { select: { title: true } },
  project: { select: OWNER_STATE_SELECT },
  entries: {
    orderBy: { position: "asc" },
    select: {
      id: true,
      position: true,
      application: { select: ENTRY_APPLICATION_SELECT },
    },
  },
} satisfies Prisma.ClientLinkSelect;
export type ClientLinkPageRow = Prisma.ClientLinkGetPayload<{
  select: typeof PAGE_SELECT;
}>;

/**
 * The list view also needs who the page would show NOW (visibleEntryCount):
 * the entries' eligibility columns ride along in the same findMany, which
 * Prisma loads as one batched query per relation, not one per link.
 */
const VIEW_INCLUDE = {
  role: { select: { title: true } },
  _count: { select: { entries: true } },
  // UX phase B3a: with the producer's verification (entryAudience).
  project: {
    select: {
      producerId: true,
      producer: { select: PRODUCER_VERIFICATION_SELECT },
    },
  },
  owner: CREATOR_SELECT,
  entries: {
    orderBy: { position: "asc" },
    select: { application: { select: ENTRY_APPLICATION_SELECT } },
  },
} satisfies Prisma.ClientLinkInclude;
export type ClientLinkViewRow = Prisma.ClientLinkGetPayload<{
  include: typeof VIEW_INCLUDE;
}>;

const PRIMARY_PHOTO_SELECT = {
  where: { isPrimary: true, kind: "IMAGE", deletedAt: null },
  select: { url: true, thumbUrl: true },
  take: 1,
} satisfies Prisma.TalentProfile$mediaAssetsArgs;

const DETAIL_INCLUDE = {
  ...VIEW_INCLUDE,
  entries: {
    orderBy: { position: "asc" },
    select: {
      id: true,
      position: true,
      application: {
        select: {
          ...ENTRY_APPLICATION_SELECT,
          talent: {
            select: {
              ...PUBLIC_TALENT_SELECT,
              mediaAssets: PRIMARY_PHOTO_SELECT,
            },
          },
        },
      },
    },
  },
  submissions: {
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 1,
    include: { picks: true },
  },
} satisfies Prisma.ClientLinkInclude;
export type ClientLinkDetailRow = Prisma.ClientLinkGetPayload<{
  include: typeof DETAIL_INCLUDE;
}>;

export interface OwnedProject {
  readonly id: string;
  readonly producerId: string;
  readonly firstPublishedAt: Date | null;
  readonly hiddenAt: Date | null;
}

export interface NewClientLink {
  readonly projectId: string;
  readonly roleId: string;
  readonly ownerUserId: string;
  readonly name: string;
  readonly includePhotos: boolean;
  readonly includeNotes: boolean;
  readonly pin: string | null;
  readonly expiresAt: Date;
  readonly applicationIds: readonly string[];
}

export type CappedResult<T> =
  | { readonly kind: "ok"; readonly value: T }
  | { readonly kind: "limit" };

export type PinDecision =
  | { readonly kind: "noPin" }
  | { readonly kind: "ok"; readonly pin: string }
  | { readonly kind: "wrong"; readonly attempts: number }
  | { readonly kind: "locked"; readonly until: Date };

export interface SubmissionLimits {
  readonly perWindow: number;
  readonly windowMs: number;
  readonly total: number;
  readonly notifyGapMs: number;
}

export type SubmissionResult =
  | {
      readonly kind: "ok";
      readonly value: { id: string; createdAt: Date; notify: boolean };
    }
  | { readonly kind: "limit" }
  | { readonly kind: "full" };

export interface NewPick {
  readonly entryId: string;
  readonly favourite: boolean;
  readonly comment: string | null;
}

/** Active = on and not yet expired, at `now`. */
function activeWhere(
  projectId: string,
  now: Date,
): Prisma.ClientLinkWhereInput {
  return { projectId, disabledAt: null, expiresAt: { gt: now } };
}

@Injectable()
export class ClientLinkRepository {
  constructor(private readonly prisma: PrismaService) {}

  // --- Producer side --------------------------------------------------------

  // UX phase B6: access (owner or team member) is ProjectAccessService's,
  // checked by the service before or after these reads.
  findProject(projectId: string): Promise<OwnedProject | null> {
    return this.prisma.project.findFirst({
      where: { id: projectId, deletedAt: null },
      select: {
        id: true,
        producerId: true,
        firstPublishedAt: true,
        hiddenAt: true,
      },
    });
  }

  findRoleInProject(
    roleId: string,
    projectId: string,
  ): Promise<{ id: string } | null> {
    return this.prisma.role.findFirst({
      where: { id: roleId, projectId },
      select: { id: true },
    });
  }

  /** UX phase B6: the caller's own producer profile id, if any. */
  async findProducerIdOf(userId: string): Promise<string | null> {
    const producer = await this.prisma.producerProfile.findUnique({
      where: { userId },
      select: { id: true },
    });
    return producer?.id ?? null;
  }

  findApplicationsOnRole(
    roleId: string,
    applicationIds: readonly string[],
  ): Promise<
    { id: string; status: string; talent: { blockedProducers: string[] } }[]
  > {
    return this.prisma.application.findMany({
      // Update 5: an application on hold cannot be put on a client link.
      where: { roleId, id: { in: [...applicationIds] }, heldAt: null },
      select: {
        id: true,
        status: true,
        talent: { select: { blockedProducers: true } },
      },
    });
  }

  /**
   * Insert unless the project already has `max` active links. The project row
   * is locked first so two concurrent creates cannot both read 19.
   */
  createCapped(
    data: NewClientLink,
    max: number,
    now: Date,
  ): Promise<CappedResult<ClientLinkViewRow>> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(
        Prisma.sql`SELECT "id" FROM "Project" WHERE "id" = ${data.projectId} FOR UPDATE`,
      );
      const active = await tx.clientLink.count({
        where: activeWhere(data.projectId, now),
      });
      if (active >= max) return { kind: "limit" } as const;
      const { applicationIds, ...link } = data;
      const created = await tx.clientLink.create({
        data: {
          ...link,
          entries: {
            create: applicationIds.map((applicationId, position) => ({
              applicationId,
              position,
            })),
          },
        },
        include: VIEW_INCLUDE,
      });
      return { kind: "ok", value: created } as const;
    });
  }

  listForProject(projectId: string): Promise<ClientLinkViewRow[]> {
    return this.prisma.clientLink.findMany({
      where: { projectId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      include: VIEW_INCLUDE,
    });
  }

  findLink(
    linkId: string,
  ): Promise<(ClientLinkViewRow & { projectId: string }) | null> {
    return this.prisma.clientLink.findFirst({
      where: { id: linkId, project: { deletedAt: null } },
      include: VIEW_INCLUDE,
    });
  }

  findDetail(linkId: string): Promise<ClientLinkDetailRow | null> {
    return this.prisma.clientLink.findFirst({
      where: { id: linkId, project: { deletedAt: null } },
      include: DETAIL_INCLUDE,
    });
  }

  update(
    linkId: string,
    data: Prisma.ClientLinkUpdateInput,
  ): Promise<ClientLinkViewRow> {
    return this.prisma.clientLink.update({
      where: { id: linkId },
      data,
      include: VIEW_INCLUDE,
    });
  }

  /**
   * Turn a link back on (and apply any other change) unless that would put
   * the project over `max` active links. Same project lock as createCapped.
   */
  updateCapped(
    linkId: string,
    projectId: string,
    data: Prisma.ClientLinkUpdateInput,
    max: number,
    now: Date,
  ): Promise<CappedResult<ClientLinkViewRow>> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(
        Prisma.sql`SELECT "id" FROM "Project" WHERE "id" = ${projectId} FOR UPDATE`,
      );
      const active = await tx.clientLink.count({
        where: { ...activeWhere(projectId, now), id: { not: linkId } },
      });
      if (active >= max) return { kind: "limit" } as const;
      const updated = await tx.clientLink.update({
        where: { id: linkId },
        data,
        include: VIEW_INCLUDE,
      });
      return { kind: "ok", value: updated } as const;
    });
  }

  // --- Public page ------------------------------------------------------------

  findForPage(linkId: string): Promise<ClientLinkPageRow | null> {
    return this.prisma.clientLink.findUnique({
      where: { id: linkId },
      select: PAGE_SELECT,
    });
  }

  /** Images among `mediaIds` (the applications' own picks), still live. */
  findPhotos(
    mediaIds: readonly string[],
  ): Promise<{ id: string; talentId: string; url: string }[]> {
    if (mediaIds.length === 0) return Promise.resolve([]);
    return this.prisma.mediaAsset.findMany({
      where: { id: { in: [...mediaIds] }, kind: "IMAGE", deletedAt: null },
      select: { id: true, talentId: true, url: true },
    });
  }

  /** The link owner's own notes on these applications, newest first. */
  findOwnerNotes(
    applicationIds: readonly string[],
    ownerUserId: string,
  ): Promise<{ applicationId: string; body: string }[]> {
    if (applicationIds.length === 0) return Promise.resolve([]);
    return this.prisma.applicationNote.findMany({
      where: {
        applicationId: { in: [...applicationIds] },
        authorUserId: ownerUserId,
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { applicationId: true, body: true },
    });
  }

  latestSubmission(linkId: string): Promise<{
    reviewerName: string | null;
    picks: { entryId: string; favourite: boolean; comment: string | null }[];
  } | null> {
    return this.prisma.clientLinkSubmission.findFirst({
      where: { linkId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: {
        reviewerName: true,
        picks: { select: { entryId: true, favourite: true, comment: true } },
      },
    });
  }

  /**
   * One more view, unless the last one was under `dedupMs` ago: a reload or
   * a second tab is not a second look.
   */
  async recordView(linkId: string, now: Date, dedupMs: number): Promise<void> {
    await this.prisma.clientLink.updateMany({
      where: {
        id: linkId,
        OR: [
          { lastViewedAt: null },
          { lastViewedAt: { lt: new Date(now.getTime() - dedupMs) } },
        ],
      },
      data: { viewCount: { increment: 1 }, lastViewedAt: now },
    });
  }

  /**
   * The whole PIN decision in one transaction, on the locked link row: read
   * the lock and the stored PIN, compare, then reset or count (and lock at
   * `policy.maxAttempts`). Parallel tries are serialised by the row lock, so
   * once the fifth wrong one lands every later try, right or wrong, sees the
   * lock. `matches` is the constant-time comparison, injected so this layer
   * holds no crypto.
   */
  decidePin(
    linkId: string,
    now: Date,
    policy: { readonly maxAttempts: number; readonly lockMs: number },
    matches: (storedPin: string) => boolean,
  ): Promise<PinDecision> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(
        Prisma.sql`SELECT "id" FROM "ClientLink" WHERE "id" = ${linkId} FOR UPDATE`,
      );
      const link = await tx.clientLink.findUnique({
        where: { id: linkId },
        select: { pin: true, pinAttempts: true, pinLockedUntil: true },
      });
      if (!link?.pin) return { kind: "noPin" } as const;
      if (link.pinLockedUntil && link.pinLockedUntil > now) {
        return { kind: "locked", until: link.pinLockedUntil } as const;
      }
      if (matches(link.pin)) {
        await tx.clientLink.update({
          where: { id: linkId },
          data: { pinAttempts: 0, pinLockedUntil: null },
        });
        return { kind: "ok", pin: link.pin } as const;
      }
      const attempts = link.pinAttempts + 1;
      if (attempts >= policy.maxAttempts) {
        const until = new Date(now.getTime() + policy.lockMs);
        await tx.clientLink.update({
          where: { id: linkId },
          data: { pinAttempts: 0, pinLockedUntil: until },
        });
        return { kind: "locked", until } as const;
      }
      await tx.clientLink.update({
        where: { id: linkId },
        data: { pinAttempts: attempts, pinLockedUntil: null },
      });
      return { kind: "wrong", attempts } as const;
    });
  }

  /** Submissions a link has taken so far (for the "can't take more" state). */
  countSubmissions(linkId: string): Promise<number> {
    return this.prisma.clientLinkSubmission.count({ where: { linkId } });
  }

  /**
   * Store one submission unless the link is over a cap: `limits.perWindow`
   * in the last `limits.windowMs` (→ limit), or `limits.total` ever
   * (→ full). Also decides, under the same row lock, whether this
   * submission notifies: only when the last notification is at least
   * `limits.notifyGapMs` old, so a burst of resends is one push.
   */
  createSubmissionCapped(
    linkId: string,
    reviewerName: string | null,
    picks: readonly NewPick[],
    now: Date,
    limits: SubmissionLimits,
  ): Promise<SubmissionResult> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(
        Prisma.sql`SELECT "id" FROM "ClientLink" WHERE "id" = ${linkId} FOR UPDATE`,
      );
      const total = await tx.clientLinkSubmission.count({ where: { linkId } });
      if (total >= limits.total) return { kind: "full" } as const;
      const recent = await tx.clientLinkSubmission.count({
        where: {
          linkId,
          createdAt: { gt: new Date(now.getTime() - limits.windowMs) },
        },
      });
      if (recent >= limits.perWindow) return { kind: "limit" } as const;
      const link = await tx.clientLink.findUnique({
        where: { id: linkId },
        select: { picksNotifiedAt: true },
      });
      const notify =
        !link?.picksNotifiedAt ||
        now.getTime() - link.picksNotifiedAt.getTime() >= limits.notifyGapMs;
      const submission = await tx.clientLinkSubmission.create({
        data: {
          linkId,
          reviewerName,
          createdAt: now,
          picks: { create: picks.map((p) => ({ ...p })) },
        },
        select: { id: true, createdAt: true },
      });
      await tx.clientLink.update({
        where: { id: linkId },
        data: {
          latestSubmissionAt: now,
          ...(notify ? { picksNotifiedAt: now } : {}),
        },
      });
      return { kind: "ok", value: { ...submission, notify } } as const;
    });
  }
}
