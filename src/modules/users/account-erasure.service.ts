import { Injectable, Logger } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { Prisma } from "@prisma/client";

import {
  ACCOUNT_RESTORE_WINDOW_DAYS,
  Events,
  NotificationSubjectTypes,
  NotificationTypes,
} from "@shared";

import { emitSettled } from "../../common/events/emit-settled";
import { AppConfigService } from "../../config/config.service";
import { R2Service } from "../../infra/media/r2.service";
import { PrismaService } from "../../infra/prisma/prisma.service";

import { closeAccountActivity, type ClosureEvents } from "./account-closure";
import { clearAccountHold, type AccountParties } from "./account-hold";

// =============================================================================
// Update 5 — the erase, once an account's 30-day restore window has passed.
// -----------------------------------------------------------------------------
// Behind ACCOUNT_ERASURE_ENABLED (off by default: every call is a no-op).
// Runs in the hourly verification-retention job (verification-retention
// .cron.ts), which needs no new schedule: up to ACCOUNT_ERASURE_BATCH
// accounts per run, oldest deletion first, each on its own, so one failure
// is logged and retried next hour without holding up the rest.
//
// Per account, in ONE transaction that starts by stamping User.erasedAt
// (keyed on the deletion's own instant, so a restore that wins the race
// leaves the account alone, and one that loses finds it erased):
//
//   1. The wind-down that deletion used to do at once (account-closure.ts):
//      open offers cancelled, open applications withdrawn, confirmed days
//      flagged for an admin, conversations closed, team places left, team
//      invites revoked, client links on other people's projects disabled.
//      Its events go out after the commit, so the other side is told as
//      before. The day-7 release (account-release.service.ts) has normally
//      ended the offers and applications already, so this finds none of
//      them and tells nobody twice.
//   2. The erase: everything personal goes, except what the privacy policy
//      keeps for legal, accounting and dispute reasons (the kept list is in
//      the pull request and in KEPT below). The User row and the profiles
//      stay as anonymised tombstones, because kept records point at them.
//
// Stored files (photos, videos, the producer logo, a guardian consent form,
// identity documents still held, covers of never-published projects) are
// deleted after the commit; a file that fails is logged, its row is
// already gone.
// =============================================================================

export const ACCOUNT_ERASURE_BATCH = 25;
const DAY_MS = 24 * 60 * 60 * 1000;
const TX_TIMEOUT_MS = 120_000;

/** A booking that was agreed: kept, with its application, thread and rating. */
const KEPT_BOOKING: Prisma.BookingWhereInput = {
  OR: [
    { status: { in: ["ACCEPTED", "COMPLETED"] } },
    { status: "CANCELLED", acceptedAt: { not: null } },
  ],
};
const OPEN_REPORT_STATUSES = ["OPEN", "REVIEWING"] as const;

/** Columns each tombstone keeps; every other column is cleared. */
const KEPT_COLUMNS: Record<
  "User" | "TalentProfile" | "ProducerProfile",
  readonly string[]
> = {
  // Who the account was for the kept records, and its moderation and
  // accounting state.
  User: [
    "id",
    "role",
    "roleConfirmedAt",
    "accountType",
    "sessionVersion",
    "suspendedAt",
    "suspendedBy",
    "suspensionReason",
    "referredByUserId",
    "referralCodeId",
    "plan",
    "planChangedAt",
    "createdAt",
    "updatedAt",
    "deletedAt",
    "erasedAt",
    "holdReleasedAt",
  ],
  // Moderation state, blocks, the verification verdict and the aggregates
  // of the kept ratings.
  TalentProfile: [
    "id",
    "userId",
    "blockedProducers",
    "idVerifiedAt",
    "foundingTalentAt",
    "ratingAvg",
    "ratingCount",
    "ratingRecommendPct",
    "lastActiveAt",
    "hiddenAt",
    "hiddenReason",
    "hiddenBy",
    "createdAt",
    "updatedAt",
    "deletedAt",
  ],
  ProducerProfile: [
    "id",
    "userId",
    "verified",
    "verifiedAt",
    "verificationExpiresAt",
    "verifiedEntityType",
    "firstProjectApprovedAt",
    "ratingAvg",
    "ratingCount",
    "paidOnTimeCount",
    "paidAttestationCount",
    "hiddenAt",
    "hiddenReason",
    "hiddenBy",
    "createdAt",
    "updatedAt",
    "deletedAt",
  ],
};

export interface DueAccount {
  readonly id: string;
  readonly email: string | null;
  readonly deletedAt: Date;
  readonly talentProfile: {
    readonly id: string;
    readonly guardianConsentUrl: string | null;
  } | null;
  readonly producerProfile: {
    readonly id: string;
    readonly logoUrl: string | null;
  } | null;
}

@Injectable()
export class AccountErasureService {
  private readonly logger = new Logger(AccountErasureService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly events: EventEmitter2,
    private readonly r2: R2Service,
  ) {}

  /**
   * Erase up to `limit` accounts deleted more than the restore window (30
   * days) before `now`. 0 (and nothing read) while the switch is off.
   */
  async eraseDueAccounts(
    now: Date = new Date(),
    limit: number = ACCOUNT_ERASURE_BATCH,
  ): Promise<number> {
    if (!this.config.accountDeletion.erasureEnabled) return 0;
    const cutoff = new Date(
      now.getTime() - ACCOUNT_RESTORE_WINDOW_DAYS * DAY_MS,
    );
    const due = await this.prisma.user.findMany({
      where: {
        deletedAt: { not: null, lte: cutoff },
        erasedAt: null,
        role: { not: "ADMIN" },
      },
      orderBy: { deletedAt: "asc" },
      take: limit,
      select: {
        id: true,
        email: true,
        deletedAt: true,
        talentProfile: { select: { id: true, guardianConsentUrl: true } },
        producerProfile: { select: { id: true, logoUrl: true } },
      },
    });
    let erased = 0;
    for (const account of due) {
      try {
        if (await this.erase(account as DueAccount, now)) erased += 1;
      } catch (err) {
        this.logger.error(
          `Erasing account ${account.id} failed; retried next run: ${err instanceof Error ? err.message : String(err)}`,
          err instanceof Error ? err.stack : undefined,
        );
      }
    }
    return erased;
  }

  private async erase(account: DueAccount, now: Date): Promise<boolean> {
    const parties: AccountParties = {
      userId: account.id,
      talentId: account.talentProfile?.id ?? null,
      producerId: account.producerProfile?.id ?? null,
    };
    const files: string[] = [];
    const events = await this.prisma.$transaction(
      async (tx): Promise<ClosureEvents | null> => {
        const { count } = await tx.user.updateMany({
          where: {
            id: account.id,
            deletedAt: account.deletedAt,
            erasedAt: null,
          },
          data: { erasedAt: now },
        });
        if (count === 0) return null;

        // 1. The wind-down, on the rows the hold kept as they were.
        await clearAccountHold(tx, parties);
        const closure = await closeAccountActivity(tx, { ...parties, now });

        // 2. The erase. The applications step 1 just withdrew are kept
        // (anonymised) like those the release withdrew: their notice is
        // about to go out and must open.
        await eraseAccountData(
          tx,
          account,
          parties,
          now,
          files,
          closure.applicationsWithdrawn.map((a) => a.applicationId),
        );
        return closure;
      },
      { timeout: TX_TIMEOUT_MS, maxWait: 10_000 },
    );
    if (!events) return false;

    // After commit, through the ordinary paths: the notification listener
    // tells the other side, and the messaging listener narrates.
    for (const payload of events.bookingsCancelled) {
      await emitSettled(this.events, Events.BookingCancelled, payload);
    }
    for (const payload of events.applicationsWithdrawn) {
      await emitSettled(this.events, Events.ApplicationWithdrawn, payload);
    }
    await this.deleteFiles(account.id, files);
    this.logger.log(`Erased account ${account.id}`);
    return true;
  }

  private async deleteFiles(
    userId: string,
    urlsOrKeys: string[],
  ): Promise<void> {
    const base = this.r2.publicUrlFor("");
    for (const value of new Set(urlsOrKeys)) {
      // Only our own bucket's objects: a URL elsewhere is not ours to delete.
      const key = value.startsWith(base)
        ? decodeURIComponent(value.slice(base.length))
        : /^https?:\/\//.test(value)
          ? null
          : value;
      if (!key) continue;
      try {
        await this.r2.deleteObject(key);
      } catch (err) {
        this.logger.warn(
          `Erasing account ${userId}: file ${key} not deleted: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }
}

/**
 * Everything personal of the account, inside the erase's transaction.
 * `files` collects the stored objects to delete after the commit.
 */
export async function eraseAccountData(
  tx: Prisma.TransactionClient,
  account: DueAccount,
  parties: AccountParties,
  now: Date,
  files: string[],
  withdrawnNow: readonly string[] = [],
): Promise<void> {
  const { userId, talentId, producerId } = parties;

  // --- What is kept for dispute reasons ------------------------------------
  // A conversation stays whole when it is tied to an agreed booking or holds
  // a message under an open report.
  const reportedMessageIds = (
    await tx.report.findMany({
      where: {
        subjectType: "MESSAGE",
        subjectId: { not: null },
        status: { in: [...OPEN_REPORT_STATUSES] },
      },
      select: { subjectId: true },
    })
  )
    .map((r) => r.subjectId)
    .filter((id): id is string => id !== null);
  const keptThreadWhere: Prisma.ThreadWhereInput = {
    OR: [
      { application: { bookings: { some: KEPT_BOOKING } } },
      ...(reportedMessageIds.length > 0
        ? [{ messages: { some: { id: { in: reportedMessageIds } } } }]
        : []),
    ],
  };

  // --- Talent: applications nothing keeps ----------------------------------
  // With their conversation, offers that were never agreed, notes and
  // client-link places (all cascade from the application).
  //
  // Except a withdrawn application the producer was told about (the day-7
  // release's withdrawals, an earlier withdrawal of the talent's own, and
  // this erase's `withdrawnNow`): the "withdrew" notice opens it, so it
  // stays as an anonymised row — id, role, the talent's tombstone, status
  // and dates. Its cover note, attached media and skill counts are cleared,
  // and what would have cascaded with it (conversation, offers, notes,
  // client-link places) goes as it would have.
  if (talentId) {
    const unkept: Prisma.ApplicationWhereInput = {
      talentId,
      bookings: { none: KEPT_BOOKING },
      NOT: { thread: keptThreadWhere },
    };
    const withdrawn = await tx.application.findMany({
      where: { ...unkept, status: "WITHDRAWN" },
      select: { id: true },
    });
    const noticed = new Set(withdrawnNow);
    if (withdrawn.length > 0) {
      const notices = await tx.notification.findMany({
        where: {
          type: NotificationTypes.ApplicationWithdrawn,
          subjectType: NotificationSubjectTypes.Application,
          subjectId: { in: withdrawn.map((a) => a.id) },
        },
        select: { subjectId: true },
      });
      for (const n of notices) noticed.add(n.subjectId);
    }
    const keptWithdrawn = withdrawn
      .map((a) => a.id)
      .filter((id) => noticed.has(id));
    await tx.application.deleteMany({
      where: { ...unkept, id: { notIn: keptWithdrawn } },
    });
    if (keptWithdrawn.length > 0) {
      const ofKept = { applicationId: { in: keptWithdrawn } };
      await tx.thread.deleteMany({ where: ofKept });
      await tx.booking.deleteMany({ where: ofKept });
      await tx.applicationNote.deleteMany({ where: ofKept });
      await tx.clientLinkEntry.deleteMany({ where: ofKept });
      await tx.application.updateMany({
        where: { id: { in: keptWithdrawn } },
        data: {
          note: null,
          selectedMediaIds: [],
          requiredSkillHits: 0,
          preferredSkillHits: 0,
          cancelledBookingCount: 0,
          declinedBookingCount: 0,
          heldAt: null,
        },
      });
    }
  }

  // --- Their words elsewhere: blanked, except where kept ------------------
  const keptThreadIds = (
    await tx.thread.findMany({
      where: { messages: { some: { fromId: userId } }, ...keptThreadWhere },
      select: { id: true },
    })
  ).map((t) => t.id);
  // A blanked message reads as deleted to the other person (the chat's
  // "This message was deleted" line, #84), and the copies #84 keeps for
  // reports go with it: the deleted text and every earlier version. In a
  // kept conversation all of that stays as evidence.
  const blanked: Prisma.MessageWhereInput = {
    fromId: userId,
    kind: "USER",
    threadId: { notIn: keptThreadIds },
  };
  await tx.messageEdit.deleteMany({ where: { message: blanked } });
  await tx.message.updateMany({
    where: { ...blanked, deletedAt: null },
    data: { deletedAt: now },
  });
  await tx.message.updateMany({
    where: blanked,
    data: { body: "", deletedBody: null },
  });

  // --- Sign-in, devices, the bell ------------------------------------------
  await tx.deviceToken.deleteMany({ where: { userId } });
  await tx.refreshToken.deleteMany({ where: { userId } });
  await tx.authIdentity.deleteMany({ where: { userId } });
  await tx.passwordResetToken.deleteMany({ where: { userId } });
  await tx.accountCode.deleteMany({ where: { userId } });
  if (account.email) {
    await tx.emailOtp.deleteMany({ where: { email: account.email } });
  }
  await tx.notification.deleteMany({ where: { userId } });
  await tx.supportRequest.deleteMany({ where: { userId } });

  // --- Talent's own lists and media ----------------------------------------
  if (talentId) {
    await tx.savedSearch.deleteMany({ where: { talentId } });
    await tx.savedRole.deleteMany({ where: { talentId } });
    await tx.roleMatchAlert.deleteMany({ where: { talentId } });
    await tx.externalCredit.deleteMany({ where: { talentId } });
    const media = await tx.mediaAsset.findMany({
      where: { talentId },
      select: { url: true, thumbUrl: true },
    });
    for (const m of media) {
      files.push(m.url);
      if (m.thumbUrl) files.push(m.thumbUrl);
    }
    await tx.mediaAsset.deleteMany({ where: { talentId } });
  }
  await tx.savedTalent.deleteMany({
    where: {
      OR: [
        ...(talentId ? [{ talentId }] : []),
        ...(producerId ? [{ producerId }] : []),
      ],
    },
  });
  await tx.invitation.deleteMany({
    where: {
      OR: [
        ...(talentId ? [{ talentId }] : []),
        ...(producerId ? [{ producerId }] : []),
      ],
    },
  });

  // --- Producer's working notes, links, teams, drafts ----------------------
  await tx.applicationNote.deleteMany({ where: { authorUserId: userId } });
  await tx.clientLink.deleteMany({ where: { ownerUserId: userId } });
  await tx.projectMember.deleteMany({ where: { userId } });
  await tx.projectInvite.deleteMany({
    where: {
      OR: [
        ...(account.email ? [{ email: account.email }] : []),
        ...(producerId ? [{ project: { producerId } }] : []),
      ],
    },
  });
  if (producerId) {
    // A project never published holds nobody else's application or
    // booking: it goes. The rest stay (closed): other people's records
    // hang on them.
    const drafts = await tx.project.findMany({
      where: {
        producerId,
        firstPublishedAt: null,
        roles: {
          none: {
            OR: [
              { applications: { some: {} } },
              { bookings: { some: {} } },
              { invitations: { some: {} } },
            ],
          },
        },
      },
      select: { id: true, coverUrl: true },
    });
    for (const d of drafts) if (d.coverUrl) files.push(d.coverUrl);
    if (drafts.length > 0) {
      await tx.project.deleteMany({
        where: { id: { in: drafts.map((d) => d.id) } },
      });
    }
  }

  // --- Verification: the verdict stays, the documents and numbers go -------
  const verifications = await tx.verification.findMany({
    where: { userId },
    select: { id: true, documentKey: true, backKey: true },
  });
  for (const v of verifications) {
    if (v.documentKey) files.push(v.documentKey);
    if (v.backKey) files.push(v.backKey);
  }
  await tx.verification.updateMany({
    where: {
      userId,
      OR: [{ documentKey: { not: null } }, { backKey: { not: null } }],
    },
    data: { documentDeletedAt: now },
  });
  // The numbers too: the tax registration number a producer typed and the
  // licence / registry number a reviewer entered. The kind, status, reviewer
  // and dates stay.
  await tx.verification.updateMany({
    where: { userId },
    data: {
      documentUrl: null,
      documentKey: null,
      backKey: null,
      note: null,
      referenceNumber: null,
      taxIdNumber: null,
    },
  });
  await tx.diditVerification.updateMany({
    where: { verification: { userId } },
    data: { sessionUrl: null },
  });

  // --- Referral ledger: kept, detached from devices ------------------------
  await tx.referralCode.updateMany({
    where: { ownerUserId: userId },
    data: { status: "REVOKED", ownerDeviceIds: [] },
  });
  await tx.referralRedemption.updateMany({
    where: { userId },
    data: { deviceId: null },
  });

  // --- The tombstones ------------------------------------------------------
  if (account.talentProfile) {
    if (account.talentProfile.guardianConsentUrl) {
      files.push(account.talentProfile.guardianConsentUrl);
    }
    await tx.talentProfile.update({
      where: { id: account.talentProfile.id },
      data: {
        ...(scrubbed("TalentProfile") as Prisma.TalentProfileUpdateInput),
        visibility: "HIDDEN",
        heldFromVisibility: null,
      },
    });
  }
  if (account.producerProfile) {
    if (account.producerProfile.logoUrl) {
      files.push(account.producerProfile.logoUrl);
    }
    await tx.producerProfile.update({
      where: { id: account.producerProfile.id },
      data: scrubbed("ProducerProfile") as Prisma.ProducerProfileUpdateInput,
    });
  }
  await tx.user.update({
    where: { id: userId },
    data: {
      ...(scrubbed("User") as Prisma.UserUpdateInput),
      // No session minted before the erase lives on.
      sessionVersion: { increment: 1 },
    },
  });
}

/**
 * The update that clears a tombstone: every scalar column not in
 * KEPT_COLUMNS back to its emptiest valid value — NULL when optional, the
 * column's default when it has a fixed one, else an empty list, "", 0,
 * false, the epoch or the enum's first value (a placeholder: the column is
 * required).
 */
export function scrubbed(
  model: keyof typeof KEPT_COLUMNS,
): Record<string, unknown> {
  const keep = new Set(KEPT_COLUMNS[model]);
  const meta = Prisma.dmmf.datamodel.models.find((m) => m.name === model);
  if (!meta) throw new Error(`No model ${model}`);
  const data: Record<string, unknown> = {};
  for (const field of meta.fields) {
    if (field.kind === "object" || keep.has(field.name)) continue;
    if (field.isId || field.isUpdatedAt) continue;
    data[field.name] = emptyValue(field);
  }
  return data;
}

type DmmfField =
  (typeof Prisma.dmmf.datamodel.models)[number]["fields"][number];

function emptyValue(field: DmmfField): unknown {
  if (field.isList) {
    return field.hasDefaultValue && Array.isArray(field.default)
      ? field.default
      : [];
  }
  if (!field.isRequired) return field.type === "Json" ? Prisma.DbNull : null;
  if (field.hasDefaultValue && !isFunctionDefault(field.default)) {
    return field.type === "Json" && typeof field.default === "string"
      ? JSON.parse(field.default)
      : field.default;
  }
  switch (field.type) {
    case "String":
      return "";
    case "Int":
    case "Float":
    case "Decimal":
    case "BigInt":
      return 0;
    case "Boolean":
      return false;
    case "DateTime":
      return new Date(0);
    case "Json":
      return {};
    default: {
      const values = Prisma.dmmf.datamodel.enums.find(
        (e) => e.name === field.type,
      )?.values;
      if (!values || values.length === 0) {
        throw new Error(`No empty value for ${field.name}: ${field.type}`);
      }
      return values[0].name;
    }
  }
}

function isFunctionDefault(value: unknown): boolean {
  return typeof value === "object" && value !== null && "name" in value;
}
