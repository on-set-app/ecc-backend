import { randomInt } from "node:crypto";

import { Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";

import {
  displayReferralCode,
  generateReferralCode,
  isWellFormedReferralCode,
  normaliseReferralCode,
  REFERRAL_CAMPAIGN_CODE_MAX_LENGTH,
  REFERRAL_CAMPAIGN_CODE_MIN_LENGTH,
  REFERRAL_INVITEES_MAX,
  type AdminCreateReferralCodeInput,
  type AdminReferralCode,
  type AdminReferralCodeList,
  type AdminReferralCodeListQuery,
  type AdminReferralRedemptionList,
  type AdminReferralRedemptionListQuery,
  type AdminReferralUserView,
  type AdminUpdateReferralCodeInput,
} from "@shared";

import {
  NotFoundError,
  ValidationError,
} from "../../../common/errors/app-error";
import {
  ReferralCodeRevokedError,
  ReferralCodeTakenError,
} from "../../../common/errors/domain-errors";
import { isUniqueViolation } from "../../../common/errors/prisma-errors";
import { decodeCursor, encodeCursor } from "../../../common/pagination/cursor";
import { PrismaService } from "../../../infra/prisma/prisma.service";
import { REFERRAL_CODE_CREATE_ATTEMPTS } from "../../referral/referral.constants";

import {
  ADMIN_CODE_INCLUDE,
  ADMIN_REDEMPTION_INCLUDE,
  NO_COUNTS,
  toAdminReferralCode,
  toAdminReferralRedemption,
  type AdminCodeRow,
  type CodeCounts,
} from "./admin-referrals.mapper";

const NEWEST_FIRST = [{ createdAt: "desc" }, { id: "desc" }] as const satisfies
  | Prisma.ReferralCodeOrderByWithRelationInput[]
  | Prisma.ReferralRedemptionOrderByWithRelationInput[];

/**
 * Keyset page after the cursor's (createdAt, id), newest first. Not Prisma's
 * cursor/skip: that skips the first row on the assumption the cursor row
 * still matches the filter, which a status change between pages breaks.
 */
function after(cursor: string | undefined) {
  const c = decodeCursor(cursor);
  if (!c || typeof c.sortValue !== "string") return {};
  const at = new Date(c.sortValue);
  if (Number.isNaN(at.getTime())) {
    throw new ValidationError("Invalid pagination cursor");
  }
  return {
    OR: [{ createdAt: { lt: at } }, { createdAt: at, id: { lt: c.id } }],
  };
}

function nextCursorOf<T extends { id: string; createdAt: Date }>(
  rows: T[],
  limit: number,
): string | null {
  const last = rows.length > limit ? rows[limit - 1] : undefined;
  return last
    ? encodeCursor({ id: last.id, sortValue: last.createdAt.toISOString() })
    : null;
}

function revokedError(): ReferralCodeRevokedError {
  return new ReferralCodeRevokedError(
    "Referral code revoked",
    "A revoked code stays revoked, and codes are revoked with POST …/revoke.",
  );
}

/** Codes, redemptions and the per-user view of the referral back office. */
@Injectable()
export class AdminReferralCodesService {
  constructor(private readonly prisma: PrismaService) {}

  async list(
    query: AdminReferralCodeListQuery,
  ): Promise<AdminReferralCodeList> {
    const where: Prisma.ReferralCodeWhereInput = {
      AND: [
        query.kind ? { kind: query.kind } : {},
        query.status ? { status: query.status } : {},
        query.q ? { OR: this.searchClauses(query.q) } : {},
        after(query.cursor),
      ],
    };
    const rows = await this.prisma.referralCode.findMany({
      where,
      include: ADMIN_CODE_INCLUDE,
      orderBy: [...NEWEST_FIRST],
      take: query.limit + 1,
    });
    const page = rows.slice(0, query.limit);
    const counts = await this.countsFor(page.map((r) => r.id));
    return {
      items: page.map((r) => toAdminReferralCode(r, counts.get(r.id))),
      nextCursor: nextCursorOf(rows, query.limit),
    };
  }

  async get(id: string): Promise<AdminReferralCode> {
    const row = await this.findOrThrow(id);
    return this.view(row);
  }

  /** POST /codes — a CAMPAIGN code; generated when `code` is left out. */
  async create(
    input: AdminCreateReferralCodeInput,
    adminUserId: string,
  ): Promise<AdminReferralCode> {
    const data = {
      kind: "CAMPAIGN" as const,
      label: input.label,
      partnerName: input.partnerName || null,
      maxUses: input.maxUses,
      expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
      createdBy: adminUserId,
    };
    if (input.code !== undefined) {
      const code = this.campaignCode(input.code);
      try {
        const row = await this.prisma.referralCode.create({
          data: { ...data, code },
          include: ADMIN_CODE_INCLUDE,
        });
        return toAdminReferralCode(row);
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        throw new ReferralCodeTakenError(
          "Referral code taken",
          `${displayReferralCode(code)} already exists. Choose another code.`,
        );
      }
    }
    for (let i = 0; i < REFERRAL_CODE_CREATE_ATTEMPTS; i += 1) {
      try {
        const row = await this.prisma.referralCode.create({
          data: { ...data, code: generateReferralCode(randomInt) },
          include: ADMIN_CODE_INCLUDE,
        });
        return toAdminReferralCode(row);
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
      }
    }
    throw new Error("Could not generate a free campaign code");
  }

  /** PATCH /codes/:id — personal codes take only status and maxUses. */
  async update(
    id: string,
    input: AdminUpdateReferralCodeInput,
  ): Promise<AdminReferralCode> {
    const row = await this.findOrThrow(id);
    if (
      row.kind === "PERSONAL" &&
      (input.label !== undefined ||
        input.partnerName !== undefined ||
        input.expiresAt !== undefined)
    ) {
      throw new ValidationError(
        "Validation failed",
        "A personal code takes only status and maxUses.",
      );
    }
    // REVOKED is final, and revoking is POST …/revoke (with its audit and
    // optional suspension), never a PATCH.
    if (
      input.status === "REVOKED" ||
      (row.status === "REVOKED" && input.status !== undefined)
    ) {
      throw revokedError();
    }
    const data: Prisma.ReferralCodeUpdateManyMutationInput = {
      ...(input.label !== undefined ? { label: input.label } : {}),
      ...(input.partnerName !== undefined
        ? { partnerName: input.partnerName || null }
        : {}),
      ...(input.maxUses !== undefined ? { maxUses: input.maxUses } : {}),
      ...(input.expiresAt !== undefined
        ? { expiresAt: input.expiresAt ? new Date(input.expiresAt) : null }
        : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
    };
    if (Object.keys(data).length === 0) return this.view(row);
    // Conditional on the status: a revoke that lands between the read and
    // this write is never undone by it.
    const { count } = await this.prisma.referralCode.updateMany({
      where: {
        id,
        ...(input.status !== undefined ? { status: { not: "REVOKED" } } : {}),
      },
      data,
    });
    if (count === 0) throw revokedError();
    return this.view(await this.findOrThrow(id));
  }

  async redemptions(
    codeId: string,
    query: AdminReferralRedemptionListQuery,
  ): Promise<AdminReferralRedemptionList> {
    await this.findOrThrow(codeId);
    const rows = await this.prisma.referralRedemption.findMany({
      where: { AND: [{ codeId }, after(query.cursor)] },
      include: ADMIN_REDEMPTION_INCLUDE,
      orderBy: [...NEWEST_FIRST],
      take: query.limit + 1,
    });
    return {
      items: rows.slice(0, query.limit).map(toAdminReferralRedemption),
      nextCursor: nextCursorOf(rows, query.limit),
    };
  }

  /** GET /users/:userId — their code, who brought them, whom they brought. */
  async userView(userId: string): Promise<AdminReferralUserView> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        personalReferralCode: { include: ADMIN_CODE_INCLUDE },
        referralRedemption: {
          include: { code: { include: ADMIN_CODE_INCLUDE } },
        },
      },
    });
    if (!user) throw new NotFoundError("User not found");

    const own = user.personalReferralCode;
    const invitees = own
      ? await this.prisma.referralRedemption.findMany({
          where: { codeId: own.id },
          include: ADMIN_REDEMPTION_INCLUDE,
          orderBy: [...NEWEST_FIRST],
          take: REFERRAL_INVITEES_MAX,
        })
      : [];
    const redemption = user.referralRedemption;
    const via = redemption?.code;
    return {
      code: own ? await this.view(own) : null,
      referredBy:
        redemption && via
          ? {
              userId: redemption.inviterUserId,
              name:
                via.kind === "PERSONAL"
                  ? toAdminReferralCode(via).ownerName
                  : (via.partnerName ?? via.label),
              codeId: via.id,
              kind: via.kind,
            }
          : null,
      invitees: invitees.map(toAdminReferralRedemption),
    };
  }

  private async view(row: AdminCodeRow): Promise<AdminReferralCode> {
    const counts = await this.countsFor([row.id]);
    return toAdminReferralCode(row, counts.get(row.id));
  }

  private async findOrThrow(id: string): Promise<AdminCodeRow> {
    const row = await this.prisma.referralCode.findUnique({
      where: { id },
      include: ADMIN_CODE_INCLUDE,
    });
    if (!row) throw new NotFoundError("Referral code not found");
    return row;
  }

  /** The stored form of an admin-typed campaign code, or a 400. */
  private campaignCode(raw: string): string {
    const code = normaliseReferralCode(raw);
    if (
      !isWellFormedReferralCode(code) ||
      code.length < REFERRAL_CAMPAIGN_CODE_MIN_LENGTH ||
      code.length > REFERRAL_CAMPAIGN_CODE_MAX_LENGTH
    ) {
      throw new ValidationError(
        "Validation failed",
        `A campaign code is ${REFERRAL_CAMPAIGN_CODE_MIN_LENGTH}–${REFERRAL_CAMPAIGN_CODE_MAX_LENGTH} letters and digits after the ONSET prefix, spaces and dashes are removed.`,
      );
    }
    return code;
  }

  private searchClauses(q: string): Prisma.ReferralCodeWhereInput[] {
    const contains = { contains: q, mode: "insensitive" as const };
    const code = normaliseReferralCode(q);
    return [
      ...(code ? [{ code: { contains: code } }] : []),
      { label: contains },
      { partnerName: contains },
      { ownerUserId: q },
      {
        owner: {
          is: {
            OR: [
              { fullName: contains },
              { email: contains },
              { talentProfile: { is: { displayName: contains } } },
            ],
          },
        },
      },
    ];
  }

  private async countsFor(ids: string[]): Promise<Map<string, CodeCounts>> {
    const out = new Map<string, CodeCounts>();
    if (ids.length === 0) return out;
    const [qualified, flagged] = await Promise.all([
      this.prisma.referralRedemption.groupBy({
        by: ["codeId"],
        where: { codeId: { in: ids }, qualifiedAt: { not: null } },
        _count: { _all: true },
      }),
      this.prisma.referralRedemption.groupBy({
        by: ["codeId"],
        where: { codeId: { in: ids }, flagged: true },
        _count: { _all: true },
      }),
    ]);
    for (const id of ids) out.set(id, { ...NO_COUNTS });
    for (const g of qualified) {
      out.set(g.codeId, { ...out.get(g.codeId)!, qualified: g._count._all });
    }
    for (const g of flagged) {
      out.set(g.codeId, { ...out.get(g.codeId)!, flagged: g._count._all });
    }
    return out;
  }
}
