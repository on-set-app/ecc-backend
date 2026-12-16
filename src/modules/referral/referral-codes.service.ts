import { randomInt } from "node:crypto";

import { Injectable } from "@nestjs/common";
import type { Prisma, PrismaClient, ReferralCode } from "@prisma/client";

import {
  generateReferralCode,
  isWellFormedReferralCode,
  normaliseReferralCode,
  REFERRAL_PERSONAL_SEATS_DEFAULT,
  type ReferralInvalidReason,
  type SignupConfig,
} from "@shared";

import { isUniqueViolation } from "../../common/errors/prisma-errors";
import { PrismaService } from "../../infra/prisma/prisma.service";

import {
  REFERRAL_CODE_CREATE_ATTEMPTS,
  REFERRAL_CODE_LOOKUP_MAX_LENGTH,
  REFERRAL_OWNER_DEVICE_IDS_MAX,
} from "./referral.constants";
import {
  firstNameOf,
  inviterIsPublic,
  mayHoldPersonalCode,
  unavailableReason,
} from "./referral-rules";

type Db = PrismaService | Prisma.TransactionClient;

/**
 * Users who may hold a personal code (mayHoldPersonalCode as a filter): a
 * TALENT with a live, adult talent profile. Every new account is a TALENT
 * row with no profile, so the role alone never qualifies.
 */
export const PERSONAL_CODE_HOLDER_WHERE = {
  role: "TALENT",
  deletedAt: null,
  talentProfile: { is: { deletedAt: null, isMinor: false } },
} as const satisfies Prisma.UserWhereInput;

/** What mayHoldPersonalCode reads. */
const HOLDER_SELECT = {
  role: true,
  deletedAt: true,
  suspendedAt: true,
  talentProfile: { select: { deletedAt: true, isMinor: true } },
} as const satisfies Prisma.UserSelect;

/** What a check needs about the owner of a personal code. */
const OWNER_SELECT = {
  id: true,
  role: true,
  deletedAt: true,
  suspendedAt: true,
  fullName: true,
  talentProfile: {
    select: {
      displayName: true,
      deletedAt: true,
      isMinor: true,
      visibility: true,
      hiddenAt: true,
      mediaAssets: {
        where: { isPrimary: true, kind: "IMAGE", deletedAt: null },
        select: { url: true },
        take: 1,
      },
    },
  },
} as const satisfies Prisma.UserSelect;

export type CodeWithOwner = Prisma.ReferralCodeGetPayload<{
  include: { owner: { select: typeof OWNER_SELECT } };
}>;

export interface CodeLookup {
  readonly normalised: string;
  readonly code: CodeWithOwner | null;
  /** null = usable. */
  readonly reason: ReferralInvalidReason | null;
}

/** Lookup by normalised code, and the personal code's lazy creation. */
@Injectable()
export class ReferralCodesService {
  constructor(private readonly prisma: PrismaService) {}

  async lookup(
    raw: string,
    settings: SignupConfig,
    now: Date,
    db: Db = this.prisma,
  ): Promise<CodeLookup> {
    const normalised = normaliseReferralCode(raw);
    if (
      !isWellFormedReferralCode(normalised) ||
      normalised.length > REFERRAL_CODE_LOOKUP_MAX_LENGTH
    ) {
      return { normalised, code: null, reason: "NOT_FOUND" };
    }
    const code = await db.referralCode.findUnique({
      where: { code: normalised },
      include: { owner: { select: OWNER_SELECT } },
    });
    return {
      normalised,
      code,
      reason: unavailableReason(code, settings.referralsPaused, now),
    };
  }

  /**
   * Remember an install id the owner opened Invite friends from: moved to
   * the front, de-duplicated, the newest REFERRAL_OWNER_DEVICE_IDS_MAX kept.
   * One statement, and no write when it is already the newest.
   */
  async recordOwnerDevice(codeId: string, deviceId: string): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE "ReferralCode"
      SET "ownerDeviceIds" =
        (array_prepend(${deviceId}::text, array_remove("ownerDeviceIds", ${deviceId}::text)))[1:${REFERRAL_OWNER_DEVICE_IDS_MAX}]
      WHERE "id" = ${codeId}
        AND "ownerDeviceIds"[1] IS DISTINCT FROM ${deviceId}::text`;
  }

  /** Why the code `id` cannot be used now (null = usable), read through `db`. */
  async reasonById(
    id: string,
    settings: SignupConfig,
    now: Date,
    db: Db = this.prisma,
  ): Promise<ReferralInvalidReason | null> {
    const code = await db.referralCode.findUnique({
      where: { id },
      include: { owner: { select: OWNER_SELECT } },
    });
    return unavailableReason(code, settings.referralsPaused, now);
  }

  /** The talent's PERSONAL code, created on first need; null if they may not hold one. */
  async ensurePersonalCode(userId: string): Promise<ReferralCode | null> {
    return ensurePersonalReferralCode(this.prisma, userId);
  }
}

async function userMayHoldPersonalCode(
  db: Pick<PrismaClient, "user">,
  userId: string,
): Promise<boolean> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: HOLDER_SELECT,
  });
  return mayHoldPersonalCode(user);
}

/**
 * The talent's PERSONAL code, created on first need (5 seats), or null when
 * the user may not hold one (mayHoldPersonalCode: no live adult talent
 * profile). Safe under races: the owner is unique, so a parallel creator's
 * row is read back; a random-code collision just tries another code. Never
 * inside a transaction: a caught unique violation would abort it. A free
 * function so the backfill script can run it on its own PrismaClient.
 */
export async function ensurePersonalReferralCode(
  db: Pick<PrismaClient, "referralCode" | "user">,
  userId: string,
): Promise<ReferralCode | null> {
  if (!(await userMayHoldPersonalCode(db, userId))) return null;
  for (let attempt = 0; attempt < REFERRAL_CODE_CREATE_ATTEMPTS; attempt += 1) {
    const existing = await db.referralCode.findUnique({
      where: { ownerUserId: userId },
    });
    if (existing) return existing;
    try {
      return await db.referralCode.create({
        data: {
          code: generateReferralCode(randomInt),
          kind: "PERSONAL",
          ownerUserId: userId,
          maxUses: REFERRAL_PERSONAL_SEATS_DEFAULT,
        },
      });
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
    }
  }
  throw new Error(`Could not create a personal referral code for ${userId}`);
}

/**
 * The owner's first name and photo for the check screen — only when their
 * talent profile is public anyway (inviterIsPublic): an anonymous caller
 * must not learn who is behind a private, hidden or minor's profile.
 */
export function inviterOf(code: CodeWithOwner): {
  firstName: string | null;
  photoUrl: string | null;
} {
  const owner = code.owner;
  const profile = owner?.talentProfile ?? null;
  if (code.kind !== "PERSONAL" || !owner || !inviterIsPublic(profile)) {
    return { firstName: null, photoUrl: null };
  }
  return {
    firstName: firstNameOf(profile?.displayName, owner.fullName),
    photoUrl: profile?.mediaAssets[0]?.url ?? null,
  };
}
