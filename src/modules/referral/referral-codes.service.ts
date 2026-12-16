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
} from "./referral.constants";
import { firstNameOf, unavailableReason } from "./referral-rules";

type Db = PrismaService | Prisma.TransactionClient;

/** What a check needs about the owner of a personal code. */
const OWNER_SELECT = {
  id: true,
  deletedAt: true,
  suspendedAt: true,
  fullName: true,
  talentProfile: {
    select: {
      displayName: true,
      deletedAt: true,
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

  /** The talent's PERSONAL code, created on first need. */
  async ensurePersonalCode(userId: string): Promise<ReferralCode> {
    return ensurePersonalReferralCode(this.prisma, userId);
  }
}

/**
 * The talent's PERSONAL code, created on first need (5 seats). Safe under
 * races: the owner is unique, so a parallel creator's row is read back; a
 * random-code collision just tries another code. Never inside a
 * transaction: a caught unique violation would abort it. A free function
 * so the backfill script can run it on its own PrismaClient.
 */
export async function ensurePersonalReferralCode(
  db: Pick<PrismaClient, "referralCode">,
  userId: string,
): Promise<ReferralCode> {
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

/** The owner's first name and photo for the check screen. */
export function inviterOf(code: CodeWithOwner): {
  firstName: string | null;
  photoUrl: string | null;
} {
  const owner = code.owner;
  if (code.kind !== "PERSONAL" || !owner) {
    return { firstName: null, photoUrl: null };
  }
  const profile =
    owner.talentProfile && owner.talentProfile.deletedAt === null
      ? owner.talentProfile
      : null;
  return {
    firstName: firstNameOf(profile?.displayName, owner.fullName),
    photoUrl: profile?.mediaAssets[0]?.url ?? null,
  };
}
