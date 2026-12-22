import type { Prisma, PrismaClient } from "@prisma/client";

import {
  ADULT_MIN_AGE,
  BookingAttentionReasons,
  LIVE_APPLICATION_STATUSES,
} from "@shared";

import { GuardianMinorsSwitch } from "../../config/env.schema";
import { roleAudienceWhere } from "../guardian/minor-reach";

// =============================================================================
// Close minor roles (decision 2026-11-02: ON-SET has no minor roles).
// -----------------------------------------------------------------------------
// The write paths now refuse an under-18 range, but rows written before the
// decision are still live. This winds them down, once, from
// scripts/close-minor-roles.ts:
//
//   roles      → a live role (closedAt NULL, project PUBLISHED or
//                PENDING_REVIEW) whose ageMin/ageMax is under 18, or whose
//                legacy ageGroup is KID, gets closedAt.
//   apps       → SUBMITTED / SHORTLISTED applications by talents under 18
//                (isMinor, or dob less than 18 years ago) become WITHDRAWN.
//   offers     → ISSUED bookings on those roles, or to a talent under 18,
//                become CANCELLED.
//   bookings   → ACCEPTED bookings in the same scope are queued for an admin
//                (BookingAttention, reason MINOR_ROLE), never cancelled: the
//                other side cleared that day and must hear it from a person.
//
// Idempotent: every step selects only rows still in the state it changes, and
// the attention insert skips bookings that already carry a flag. No events
// are emitted (the script runs outside the Nest app); the report lists every
// row touched so the lead can follow up by hand.
//
// UX phase B7: with GUARDIAN_MINORS on, roles for minors exist again as KID
// roles. The run then leaves KID roles open, and leaves alone a
// guardian-managed child's applications, offers and bookings on KID roles.
// Everything else (an under-18 range on a role for adults, any other minor's
// activity) winds down as before. A KID role is one whose ages meet the KID
// rule (minor-reach.ts, B7 review); a legacy KID role (no ages, an adult or a
// mixed range) is closed as the switch-off run closes it, and a child's
// activity on it winds down.
// =============================================================================

/** The script's GUARDIAN_MINORS is unset, empty or not "on"/"off". */
export class GuardianMinorsNotSetError extends Error {}

/**
 * B7 review: the switch as scripts/close-minor-roles.ts reads it. Unlike the
 * app, where unset means off, the script needs it set explicitly to "on" or
 * "off": the two runs close different roles, and a run on a host whose
 * environment lacks the variable must not silently take the off run.
 */
export function scriptGuardianMinors(raw: string | undefined): boolean {
  if (raw === undefined || raw.trim() === "") {
    throw new GuardianMinorsNotSetError(
      'GUARDIAN_MINORS is not set. Set it to "on" or "off", as the app ' +
        "runs, before running this script (the two close different roles), " +
        "e.g. GUARDIAN_MINORS=off pnpm data:close-minor-roles --dry-run. " +
        "It is read from the shell environment only, not from .env. " +
        "Nothing was read or written.",
    );
  }
  const parsed = GuardianMinorsSwitch.safeParse(raw);
  if (!parsed.success) {
    throw new GuardianMinorsNotSetError(
      `GUARDIAN_MINORS must be "on" or "off" (got ${JSON.stringify(raw)}). ` +
        "Nothing was read or written.",
    );
  }
  return parsed.data === "on";
}

export interface MinorRolesReport {
  readonly dryRun: boolean;
  readonly rolesClosed: readonly string[];
  readonly applicationsWithdrawn: readonly string[];
  readonly offersCancelled: readonly string[];
  readonly bookingsFlagged: readonly string[];
}

const LIVE_PROJECT_STATUSES = ["PUBLISHED", "PENDING_REVIEW"] as const;

/** The birth date after which a talent is still under 18 at `now`. */
export function adultCutoff(now: Date): Date {
  const cutoff = new Date(now);
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - ADULT_MIN_AGE);
  return cutoff;
}

export function minorRoleWhere(guardianMinors = false): Prisma.RoleWhereInput {
  const underAdult: Prisma.RoleWhereInput[] = [
    { ageMin: { lt: ADULT_MIN_AGE } },
    { ageMax: { lt: ADULT_MIN_AGE } },
  ];
  const switchOff: Prisma.RoleWhereInput = {
    OR: [...underAdult, { ageGroup: "KID" }],
  };
  // UX phase B7: switch on — the switch-off scope less the KID roles: a
  // legacy KID role and an under-18 range on any other role are still out.
  if (guardianMinors) {
    return { AND: [switchOff, roleAudienceWhere("NO_KID")] };
  }
  return switchOff;
}

/**
 * UX phase B7: the minor activity the run may wind down. Switch on, it spares
 * a guardian-managed child's on a KID role — written as the positive form
 * (role not KID, or talent not guardian-managed), because a NOT over the
 * nullable ageGroup would also drop the rows whose ageGroup is NULL.
 */
function windDownWhere(
  guardianMinors: boolean,
): Prisma.ApplicationWhereInput & Prisma.BookingWhereInput {
  return guardianMinors
    ? {
        OR: [
          { role: roleAudienceWhere("NO_KID") },
          { talent: { guardianSetupAt: null } },
        ],
      }
    : {};
}

export function minorTalentWhere(now: Date): Prisma.TalentProfileWhereInput {
  return { OR: [{ isMinor: true }, { dob: { gt: adultCutoff(now) } }] };
}

async function findScope(
  tx: Prisma.TransactionClient,
  now: Date,
  guardianMinors: boolean,
): Promise<Omit<MinorRolesReport, "dryRun">> {
  const windDown = windDownWhere(guardianMinors);
  const roles = await tx.role.findMany({
    where: {
      closedAt: null,
      project: {
        deletedAt: null,
        status: { in: [...LIVE_PROJECT_STATUSES] },
      },
      ...minorRoleWhere(guardianMinors),
    },
    select: { id: true },
    orderBy: { id: "asc" },
  });
  const applications = await tx.application.findMany({
    where: {
      status: { in: [...LIVE_APPLICATION_STATUSES] },
      talent: minorTalentWhere(now),
      AND: [windDown],
    },
    select: { id: true },
    orderBy: { id: "asc" },
  });
  // Offers and confirmed days on ANY role for minors (closed ones too: a
  // role closed by its owner can still carry an open offer).
  const bookingScope: Prisma.BookingWhereInput = {
    OR: [
      { role: minorRoleWhere(guardianMinors) },
      { talent: minorTalentWhere(now) },
    ],
    AND: [windDown],
  };
  const offers = await tx.booking.findMany({
    where: { status: "ISSUED", ...bookingScope },
    select: { id: true },
    orderBy: { id: "asc" },
  });
  const accepted = await tx.booking.findMany({
    where: { status: "ACCEPTED", attention: null, ...bookingScope },
    select: { id: true },
    orderBy: { id: "asc" },
  });
  return {
    rolesClosed: roles.map((r) => r.id),
    applicationsWithdrawn: applications.map((a) => a.id),
    offersCancelled: offers.map((b) => b.id),
    bookingsFlagged: accepted.map((b) => b.id),
  };
}

export async function closeMinorRoles(
  prisma: PrismaClient,
  opts: {
    readonly now: Date;
    readonly dryRun: boolean;
    /** UX phase B7: the GUARDIAN_MINORS switch; off when not given. */
    readonly guardianMinors?: boolean;
  },
): Promise<MinorRolesReport> {
  const { now, dryRun } = opts;
  const guardianMinors = opts.guardianMinors ?? false;
  if (dryRun) {
    return { dryRun, ...(await findScope(prisma, now, guardianMinors)) };
  }
  return prisma.$transaction(async (tx) => {
    const scope = await findScope(tx, now, guardianMinors);
    if (scope.rolesClosed.length > 0) {
      await tx.role.updateMany({
        where: { id: { in: [...scope.rolesClosed] }, closedAt: null },
        data: { closedAt: now },
      });
    }
    if (scope.applicationsWithdrawn.length > 0) {
      await tx.application.updateMany({
        where: {
          id: { in: [...scope.applicationsWithdrawn] },
          status: { in: [...LIVE_APPLICATION_STATUSES] },
        },
        data: { status: "WITHDRAWN" },
      });
    }
    if (scope.offersCancelled.length > 0) {
      await tx.booking.updateMany({
        where: { id: { in: [...scope.offersCancelled] }, status: "ISSUED" },
        data: {
          status: "CANCELLED",
          cancelledAt: now,
          cancelReasonCode: "SYSTEM",
        },
      });
    }
    if (scope.bookingsFlagged.length > 0) {
      await tx.bookingAttention.createMany({
        data: scope.bookingsFlagged.map((bookingId) => ({
          bookingId,
          reason: BookingAttentionReasons.MinorRole,
          createdAt: now,
        })),
        skipDuplicates: true,
      });
    }
    return { dryRun, ...scope };
  });
}
