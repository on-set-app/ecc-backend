import { Prisma, type PrismaClient } from "@prisma/client";

import {
  SYSTEM_PARAMS_NEUTRAL,
  isSystemEventKey,
  type SystemTokens,
} from "./messaging.system-templates";

// =============================================================================
// Backfill Message.systemParams for legacy SYSTEM rows (QA 2026-11-02, N-9).
// -----------------------------------------------------------------------------
// SYSTEM lines written before systemParams existed (158 of 204 on dev) carry
// only a body rendered for the recipient, so the other side read the wrong
// actor. The renderer now shows a neutral line for them; this restores the
// per-side line wherever the tokens can be recovered from the thread:
//
//   role / project  → the thread's application → role → project
//   producer        → the thread's producer company name
//   talent          → the thread's talent display name
//   reason          → booking.declined / booking.cancelled: the referenced
//                     booking's decline / cancellation reason;
//                     tape_request.declined: the decline reason when the
//                     application has exactly one declined tape request
//
// Values are today's (a title edited since reads as edited). A row whose
// event has no template is stamped with SYSTEM_PARAMS_NEUTRAL instead, so it
// is processed and renders the neutral line. Idempotent: only rows whose
// systemParams is NULL are read, and every row read is written.
// =============================================================================

export interface SystemParamsBackfillReport {
  readonly dryRun: boolean;
  readonly inferred: number;
  readonly neutral: number;
  /** Per systemEventType: [inferred, neutral]. */
  readonly byEvent: Readonly<Record<string, readonly [number, number]>>;
}

const BATCH_SIZE = 200;

const MESSAGE_CONTEXT = {
  booking: { select: { declineReason: true, cancellationReason: true } },
  thread: {
    select: {
      applicationId: true,
      producer: { select: { companyName: true } },
      talent: { select: { displayName: true } },
      application: {
        select: {
          role: {
            select: { title: true, project: { select: { title: true } } },
          },
          tapeRequests: {
            where: { status: "DECLINED" as const },
            select: { declineReason: true },
          },
        },
      },
    },
  },
} satisfies Prisma.MessageInclude;

type LegacyRow = Prisma.MessageGetPayload<{ include: typeof MESSAGE_CONTEXT }>;

/** The tokens the listener would have stored, or null when unrecoverable. */
export function inferSystemTokens(row: LegacyRow): SystemTokens | null {
  const event = row.systemEventType;
  if (!event || !isSystemEventKey(event)) return null;
  const { thread } = row;
  const tokens: SystemTokens = {
    role: thread.application.role.title,
    project: thread.application.role.project.title,
    producer: thread.producer.companyName,
    talent: thread.talent.displayName,
  };
  const reason = reasonFor(event, row);
  return reason ? { ...tokens, reason } : tokens;
}

function reasonFor(event: string, row: LegacyRow): string | null {
  if (event === "booking.declined") return row.booking?.declineReason ?? null;
  if (event === "booking.cancelled") {
    return row.booking?.cancellationReason ?? null;
  }
  if (event === "tape_request.declined") {
    const declined = row.thread.application.tapeRequests;
    return declined.length === 1 ? (declined[0].declineReason ?? null) : null;
  }
  return null;
}

export async function backfillSystemParams(
  prisma: PrismaClient,
  opts: { readonly dryRun: boolean },
): Promise<SystemParamsBackfillReport> {
  const byEvent: Record<string, [number, number]> = {};
  let inferred = 0;
  let neutral = 0;
  let cursor: string | undefined;
  for (;;) {
    const rows = await prisma.message.findMany({
      where: {
        kind: "SYSTEM",
        systemParams: { equals: Prisma.DbNull },
        ...(cursor ? { id: { gt: cursor } } : {}),
      },
      include: MESSAGE_CONTEXT,
      orderBy: { id: "asc" },
      take: BATCH_SIZE,
    });
    if (rows.length === 0) break;
    cursor = rows[rows.length - 1].id;

    const planned = rows.map((row) => {
      const tokens = inferSystemTokens(row);
      const counts = (byEvent[row.systemEventType ?? "(none)"] ??= [0, 0]);
      counts[tokens ? 0 : 1] += 1;
      if (tokens) inferred += 1;
      else neutral += 1;
      return { id: row.id, params: tokens ?? SYSTEM_PARAMS_NEUTRAL };
    });
    if (opts.dryRun) continue;
    await prisma.$transaction(
      planned.map(({ id, params }) =>
        prisma.message.updateMany({
          // Re-checked so a row written meanwhile with real tokens is kept.
          where: { id, systemParams: { equals: Prisma.DbNull } },
          data: { systemParams: params as Prisma.JsonObject },
        }),
      ),
    );
  }
  return { dryRun: opts.dryRun, inferred, neutral, byEvent };
}
