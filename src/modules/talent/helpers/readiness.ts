import { Prisma } from "@prisma/client";

import {
  computeReadiness,
  normalizeTalentCategories,
  readyTabsOf,
  READINESS_SECTION_KEYS,
  SectionsSavedAtView,
  TrainingEntry,
  type ProfileTab,
  type ReadinessInput,
  type ReadinessSectionKey,
  type SectionsSavedAt,
} from "@shared";

import { ON_SET_CREDIT_WHERE } from "../../credits/on-set-credit";

// =============================================================================
// Talent profile phase (B4) — readiness inputs from the database, and the
// stored TalentProfile.readyTabs kept in step with them.
// -----------------------------------------------------------------------------
// The rule itself is the shared computeReadiness (matching/readiness.ts).
// Here: one mapping from a profile row to its inputs (used by the owner
// view's live readiness and by the stored copy alike), the credit count, and
// syncReadyTabs, which every write to an input calls inside its own
// transaction:
//   profile create / update (TalentRepository), media register, delete,
//   showreel, intro and relabel (MediaRepository), external credit create /
//   delete (TalentRepository), a booking reaching COMPLETED
//   (BookingRepository.completeInTransaction; nothing leaves COMPLETED).
//
// syncReadyTabs locks the talent row (FOR NO KEY UPDATE, like the media and
// block locks) BEFORE it reads, so whichever writer takes the lock last reads
// every input the others committed, and the stored value cannot be left
// behind by two writes racing on different inputs.
// =============================================================================

/** The profile columns readiness reads. */
export interface ReadinessProfileRow {
  readonly categories: readonly string[];
  readonly playingAgeMin: number | null;
  readonly playingAgeMax: number | null;
  readonly training: Prisma.JsonValue;
  readonly sectionsSavedAt: Prisma.JsonValue;
  readonly clothingSize: string | null;
  readonly shoeSizeEu: number | null;
  readonly chestCm: number | null;
  readonly waistCm: number | null;
  readonly hipsCm: number | null;
}

/** The media columns readiness reads; deleted rows may be passed. */
export interface ReadinessMediaRow {
  readonly kind: string;
  readonly shotType: string | null;
  readonly isShowreel: boolean;
  readonly deletedAt: Date | null;
}

const CREDIT_COUNTS = {
  externalCredits: true,
  bookings: { where: ON_SET_CREDIT_WHERE },
} as const satisfies Prisma.TalentProfileCountOutputTypeSelect;

/**
 * The stored stamps, key by key: a value that is not an ISO datetime is
 * dropped (the section reads as never saved) instead of failing a read.
 */
export function parseSectionsSavedAt(value: unknown): SectionsSavedAt {
  const out: SectionsSavedAt = {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return out;
  }
  const stored = value as Record<string, unknown>;
  for (const key of READINESS_SECTION_KEYS) {
    const stamp = SectionsSavedAtView.shape[key].safeParse(stored[key]);
    if (stamp.success && stamp.data !== undefined) out[key] = stamp.data;
  }
  return out;
}

/** The stamps a profile write carrying `keys` adds: one time for all. */
export function sectionStamps(
  keys: readonly ReadinessSectionKey[],
  at: Date,
): SectionsSavedAt {
  const out: SectionsSavedAt = {};
  for (const key of keys) out[key] = at.toISOString();
  return out;
}

/**
 * A profile row, its media and its credit count as readiness inputs. The
 * training list counts the entries the profile view shows (bad stored JSON
 * reads as no entries, as there).
 */
export function readinessInputOf(
  row: ReadinessProfileRow,
  media: readonly ReadinessMediaRow[],
  creditCount: number,
): ReadinessInput {
  const live = media.filter((m) => m.deletedAt === null);
  const photos = (shotType: string): number =>
    live.filter((m) => m.kind === "IMAGE" && m.shotType === shotType).length;
  const training = TrainingEntry.array().safeParse(row.training);
  return {
    categories: normalizeTalentCategories(row.categories),
    playingAgeMin: row.playingAgeMin ?? null,
    playingAgeMax: row.playingAgeMax ?? null,
    hasShowreel: live.some((m) => m.kind === "VIDEO" && m.isShowreel),
    creditCount,
    trainingCount: training.success ? training.data.length : 0,
    naturalPhotoCount: photos("NATURAL"),
    sectionsSavedAt: parseSectionsSavedAt(row.sectionsSavedAt),
    clothingSize: row.clothingSize ?? null,
    shoeSizeEu: row.shoeSizeEu ?? null,
    digitalsPhotoCount: photos("DIGITALS"),
    chestCm: row.chestCm ?? null,
    waistCm: row.waistCm ?? null,
    hipsCm: row.hipsCm ?? null,
  };
}

/** External credits plus On-Set credits; null when there is no such talent. */
export async function countReadinessCredits(
  db: Prisma.TransactionClient,
  talentId: string,
): Promise<number | null> {
  const row = await db.talentProfile.findUnique({
    where: { id: talentId },
    select: { _count: { select: CREDIT_COUNTS } },
  });
  return row ? row._count.externalCredits + row._count.bookings : null;
}

/**
 * Serialise one talent's readiness writes. FOR NO KEY UPDATE, not FOR
 * UPDATE: child rows' foreign-key checks (FOR KEY SHARE) still pass.
 * Re-taking it inside the same transaction is a no-op.
 */
export async function lockTalentRow(
  tx: Prisma.TransactionClient,
  talentId: string,
): Promise<void> {
  await tx.$queryRaw(
    Prisma.sql`SELECT "id" FROM "TalentProfile" WHERE "id" = ${talentId} FOR NO KEY UPDATE`,
  );
}

/**
 * Recompute the talent's ready tabs from what the transaction now sees and
 * store them when they changed. Returns the ready tabs, or null when the
 * talent does not exist.
 */
export async function syncReadyTabs(
  tx: Prisma.TransactionClient,
  talentId: string,
): Promise<ProfileTab[] | null> {
  return (await resyncReadyTabs(tx, talentId))?.readyTabs ?? null;
}

/** syncReadyTabs, also saying whether the stored value changed. */
export async function resyncReadyTabs(
  tx: Prisma.TransactionClient,
  talentId: string,
): Promise<{ readyTabs: ProfileTab[]; changed: boolean } | null> {
  await lockTalentRow(tx, talentId);
  const read = await readReadyTabs(tx, talentId);
  if (!read) return null;
  const changed = !sameTabs(read.stored, read.next);
  if (changed) {
    await tx.talentProfile.update({
      where: { id: talentId },
      data: { readyTabs: read.next },
    });
  }
  return { readyTabs: read.next, changed };
}

/**
 * The stored ready tabs and the ones the inputs now give, without locking
 * or writing (the resync script's dry run). Null when there is no talent.
 */
export async function readReadyTabs(
  db: Pick<Prisma.TransactionClient, "talentProfile">,
  talentId: string,
): Promise<{ stored: ProfileTab[]; next: ProfileTab[] } | null> {
  const row = await db.talentProfile.findUnique({
    where: { id: talentId },
    select: {
      categories: true,
      playingAgeMin: true,
      playingAgeMax: true,
      training: true,
      sectionsSavedAt: true,
      clothingSize: true,
      shoeSizeEu: true,
      chestCm: true,
      waistCm: true,
      hipsCm: true,
      readyTabs: true,
      // Only the rows an item counts: the showreel, NATURAL and DIGITALS.
      mediaAssets: {
        where: {
          deletedAt: null,
          OR: [
            { kind: "VIDEO", isShowreel: true },
            { kind: "IMAGE", shotType: { in: ["NATURAL", "DIGITALS"] } },
          ],
        },
        select: {
          kind: true,
          shotType: true,
          isShowreel: true,
          deletedAt: true,
        },
      },
      _count: { select: CREDIT_COUNTS },
    },
  });
  if (!row) return null;
  const next = readyTabsOf(
    computeReadiness(
      readinessInputOf(
        row,
        row.mediaAssets,
        row._count.externalCredits + row._count.bookings,
      ),
    ),
  );
  return { stored: row.readyTabs ?? [], next };
}

/** Same tabs, in any order. */
export function sameTabs(
  stored: readonly ProfileTab[],
  next: readonly ProfileTab[],
): boolean {
  return (
    stored.length === next.length && next.every((tab) => stored.includes(tab))
  );
}
