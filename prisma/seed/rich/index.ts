/**
 * Rich dev cohort: 10 production companies and 50 talents with complete
 * profiles, galleries, and the whole interaction graph around them.
 *
 * Replaces the old bulk fixtures ("Talent 1 / Cairo / 1995-01-01" ×50), which
 * proved that a list renders and nothing else. It reuses the same phone range,
 * so it supersedes that cohort instead of adding a third one.
 *
 * Idempotent: the cohort is wiped by phone prefix and rebuilt from a fixed RNG
 * seed, so every run produces the same database. Media files are only redrawn
 * when missing (`SEED_MEDIA_FORCE=1` to redraw them all).
 */
import type { PrismaClient } from "@prisma/client";

import {
  reconcileSearchApproval,
  seedEngagement,
  seedNotifications,
  seedProjects,
  seedReports,
  seedVerifications,
} from "./activity";
import { MediaFactory } from "./media";
import {
  seedGalleriesForPhones,
  seedRichProducers,
  seedRichTalents,
} from "./people";

/** Phones `+20101…`; the E2E accounts live on `+201000000…` and are untouched. */
const RICH_PHONE_PREFIX = "+20101";

/**
 * Fixed "now" so ages, shoot dates and "3 days ago" stamps stay stable across
 * runs. Bumped by hand when the fixtures should feel current again.
 */
const SEED_NOW = new Date("2026-08-21T09:00:00.000Z");

export async function seedRichFixtures(prisma: PrismaClient): Promise<void> {
  if (process.env.NODE_ENV === "production") {
    throw new Error("Rich fixtures cannot be seeded in production");
  }

  // Conversations are cleared before their owners. Deleting the users in one
  // statement makes Postgres apply two overlapping rules to the same Message
  // row — SET NULL for `fromId`, CASCADE via `threadId` — and the SET NULL
  // re-checks a thread the cascade has already removed, which trips
  // Message_threadId_fkey. Removing messages and threads first avoids the
  // overlap entirely.
  const ownedThreads = {
    OR: [
      { talent: { user: { phone: { startsWith: RICH_PHONE_PREFIX } } } },
      { producer: { user: { phone: { startsWith: RICH_PHONE_PREFIX } } } },
    ],
  };
  await prisma.message.deleteMany({ where: { thread: ownedThreads } });
  await prisma.thread.deleteMany({ where: ownedThreads });

  // The rest — profiles, media, applications, bookings, ratings, reports,
  // notifications — still comes along by cascade.
  const { count } = await prisma.user.deleteMany({
    where: { phone: { startsWith: RICH_PHONE_PREFIX } },
  });
  if (count > 0) {
    // eslint-disable-next-line no-console
    console.warn(`[seed] cleared ${count} previous rich-cohort users`);
  }

  const media = new MediaFactory(process.env.SEED_MEDIA_FORCE === "1");

  const producers = await seedRichProducers(prisma, media, SEED_NOW);
  const talents = await seedRichTalents(prisma, media, SEED_NOW);
  const projects = await seedProjects(prisma, media, producers, SEED_NOW);

  await seedEngagement(prisma, projects, producers, talents, SEED_NOW);
  await reconcileSearchApproval(prisma, SEED_NOW);
  await seedVerifications(prisma, media, talents, producers, SEED_NOW);
  await seedReports(prisma, talents, producers, projects, SEED_NOW);
  await seedNotifications(prisma, talents, SEED_NOW);

  // eslint-disable-next-line no-console
  console.warn(
    `[seed] rich cohort: ${producers.length} producers, ${talents.length} talents, ${projects.length} projects`,
  );
}

/**
 * Galleries for the named E2E talents, which live outside the rich cohort and
 * are upserted rather than wiped. Called after those accounts exist.
 */
export async function seedE2eGalleries(
  prisma: PrismaClient,
  phones: readonly string[],
): Promise<void> {
  if (process.env.NODE_ENV === "production") {
    throw new Error("Rich fixtures cannot be seeded in production");
  }
  const media = new MediaFactory(process.env.SEED_MEDIA_FORCE === "1");
  await seedGalleriesForPhones(prisma, media, phones, SEED_NOW);
}
