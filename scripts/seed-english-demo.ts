/**
 * Dev fixture: an English-content producer + talent with real dummy media and
 * casting already in motion, so both sides of the flow have something to act
 * on the moment they sign in.
 *
 *   Producer  phoenix@demo.on-set.app  +201000000020  Phoenix Pictures (logo, two published projects)
 *   Talent    james@demo.on-set.app    +201000000021  James Carter (5 comp-card photos + showreel)
 *
 * Casting state after a run:
 *   - "Crossroads" (cover): James is SHORTLISTED on "Lead — Daniel" with an
 *     open thread; rich-cohort talents have applied to both roles, some unseen.
 *   - "Last Call" (cover): an open commercial role James has NOT applied to,
 *     so the apply flow can be tested end to end.
 *
 * Run after `pnpm db:seed` (applicants come from its rich cohort):
 *   pnpm tsx scripts/seed-english-demo.ts
 *
 * Idempotent — users upsert on phone; the demo projects and James's gallery
 * are wiped and recreated each run, so the board always starts clean.
 * OTP code is `000000` (dev bypass).
 */
import { PrismaClient, type Gender } from "@prisma/client";

import {
  MediaFactory,
  type GeneratedMedia,
} from "../prisma/seed/rich/media";
import { SavedSearchFilters } from "../src/shared/dto/saved-search";

const PRODUCER_PHONE = "+201000000020";
const TALENT_PHONE = "+201000000021";
// Sign-in addresses (email + code; 000000 in dev).
const PRODUCER_EMAIL = "phoenix@demo.on-set.app";
const TALENT_EMAIL = "james@demo.on-set.app";
const EMAIL_VERIFIED_AT = new Date("2026-11-02T00:00:00Z");
/** Rich-cohort talents (`prisma/seed/rich`) live on this phone prefix. */
const RICH_TALENT_PHONE_PREFIX = "+20101000";
const DEMO_PROJECT_TITLES = ["Crossroads", "Last Call"];
const DAY_MS = 86_400_000;

const GALLERY_SLOTS = [
  "HEADSHOT",
  "FULL_BODY",
  "PROFILE",
  "THREE_QUARTER",
  "DIGITALS",
] as const;

const JAMES_BIO =
  "Bilingual actor — feature film, commercial, and voice-over experience across Cairo and London. Comfortable in English and Arabic.";
const JAMES_SKILLS = [
  "horseback riding",
  "martial arts",
  "driving",
  "singing",
  "piano",
  "public speaking",
  "fluent english",
];

function daysFromNow(days: number): Date {
  return new Date(Date.now() + days * DAY_MS);
}

/** `YYYY-MM-DD` `days` from now — a shootMode DAYS entry. */
function shootDayFromNow(days: number): string {
  return daysFromNow(days).toISOString().slice(0, 10);
}

// Production round 1 — the map pins. Private like addressLine: only the
// owner and talent with an ACCEPTED booking ever see them.
const CROSSROADS_PIN = { lat: 30.0444, lng: 31.2357 }; // Downtown Cairo
const LAST_CALL_PIN = { lat: 30.0131, lng: 31.2089 }; // Giza, near Dokki

async function main(): Promise<void> {
  const prisma = new PrismaClient();
  const media = new MediaFactory(process.env.SEED_MEDIA_FORCE === "1");
  try {
    const producer = await seedProducer(prisma, media);
    const james = await seedJames(prisma, media);

    await prisma.project.deleteMany({
      where: { producerId: producer.id, title: { in: DEMO_PROJECT_TITLES } },
    });
    const crossroads = await seedCrossroads(prisma, media, producer.id);
    const lastCall = await seedLastCall(prisma, media, producer.id);

    const jamesApp = await prisma.application.create({
      data: {
        roleId: crossroads.leadRoleId,
        talentId: james.profileId,
        note: "Huge fan of character-led indie work — I drive stick and I'm free for the full shoot window.",
        selectedMediaIds: james.mediaIds.slice(0, 3),
        status: "SHORTLISTED",
        requiredSkillHits: 2,
        producerSeenAt: daysFromNow(-1),
        createdAt: daysFromNow(-3),
      },
    });
    await seedThread(prisma, {
      applicationId: jamesApp.id,
      talentProfileId: james.profileId,
      talentUserId: james.userId,
      producerProfileId: producer.id,
      producerUserId: producer.userId,
    });

    await seedJamesSearches(prisma, james.profileId);

    const applicants =
      (await applyCohort(prisma, crossroads.leadRoleId, "MALE", 4)) +
      (await applyCohort(prisma, crossroads.miraRoleId, "FEMALE", 3));

    // eslint-disable-next-line no-console
    console.log(
      JSON.stringify(
        {
          ok: true,
          otpCode: "000000",
          producer: { phone: PRODUCER_PHONE, companyName: "Phoenix Pictures" },
          talent: {
            phone: TALENT_PHONE,
            displayName: "James Carter",
            galleryItems: james.mediaIds.length,
          },
          projects: [
            { id: crossroads.id, title: "Crossroads", jamesStatus: "SHORTLISTED" },
            { id: lastCall.id, title: "Last Call", jamesStatus: "not applied" },
          ],
          cohortApplicants: applicants,
          mediaOnDisk: james.hasFiles,
        },
        null,
        2,
      ),
    );
  } finally {
    await prisma.$disconnect();
  }
}

async function seedProducer(
  prisma: PrismaClient,
  media: MediaFactory,
): Promise<{ id: string; userId: string }> {
  const user = await prisma.user.upsert({
    where: { phone: PRODUCER_PHONE },
    update: {
      locale: "en",
      roleConfirmedAt: new Date(),
      email: PRODUCER_EMAIL,
      emailVerifiedAt: EMAIL_VERIFIED_AT,
    },
    create: {
      phone: PRODUCER_PHONE,
      email: PRODUCER_EMAIL,
      emailVerifiedAt: EMAIL_VERIFIED_AT,
      fullName: "Nadia Farouk",
      role: "PRODUCER",
      locale: "en",
      roleConfirmedAt: new Date(),
    },
  });
  const fields = {
    companyName: "Phoenix Pictures",
    companyType: "studio",
    city: "Cairo",
    governorate: "Cairo",
    website: "https://phoenix.example",
    foundedYear: 2014,
    verified: true,
    canSearchTalent: true,
  };
  const profile = await prisma.producerProfile.upsert({
    where: { userId: user.id },
    update: fields,
    create: { userId: user.id, ...fields, firstProjectApprovedAt: new Date() },
  });
  const logo = media.photo(
    {
      ownerId: profile.id,
      segment: "logo",
      name: "logo",
      glyph: "PP",
      title: "Phoenix Pictures",
      subtitle: "Studio · Cairo",
      paletteIndex: 7,
    },
    true,
  );
  await prisma.producerProfile.update({
    where: { id: profile.id },
    data: { logoUrl: logo.url },
  });
  return { id: profile.id, userId: user.id };
}

/**
 * ON-SET 2 (T-04 / T-05): two saved searches, so the Searches segment has a
 * row with a "2 new" badge and one on instant alerts. Validated with the same
 * schema the API uses, and replaced on every run.
 */
async function seedJamesSearches(
  prisma: PrismaClient,
  talentId: string,
): Promise<void> {
  await prisma.savedSearch.deleteMany({ where: { talentId } });
  const searches = [
    {
      name: "Actor · Cairo · Paid",
      filters: { category: "ACTOR", governorate: "Cairo", payStatus: "PAID" },
      frequency: "DAILY" as const,
      newMatchCount: 2,
      createdAt: daysFromNow(-6),
    },
    {
      name: "Content creator",
      filters: { category: "CONTENT_CREATOR" },
      frequency: "INSTANT" as const,
      newMatchCount: 0,
      createdAt: daysFromNow(-2),
    },
  ];
  for (const search of searches) {
    await prisma.savedSearch.create({
      data: {
        talentId,
        ...search,
        filters: SavedSearchFilters.parse(search.filters),
        lastAlertedAt: daysFromNow(-1),
      },
    });
  }
}

async function seedJames(
  prisma: PrismaClient,
  media: MediaFactory,
): Promise<{
  userId: string;
  profileId: string;
  mediaIds: string[];
  hasFiles: boolean;
}> {
  const user = await prisma.user.upsert({
    where: { phone: TALENT_PHONE },
    update: {
      locale: "en",
      roleConfirmedAt: new Date(),
      email: TALENT_EMAIL,
      emailVerifiedAt: EMAIL_VERIFIED_AT,
    },
    create: {
      phone: TALENT_PHONE,
      email: TALENT_EMAIL,
      emailVerifiedAt: EMAIL_VERIFIED_AT,
      fullName: "James Carter",
      role: "TALENT",
      locale: "en",
      roleConfirmedAt: new Date(),
    },
  });
  const fields = {
    displayName: "James Carter",
    bio: JAMES_BIO,
    // PRESENTER is a legacy category (remapped to CONTENT_CREATOR in Phase 2).
    categories: ["ACTOR", "CONTENT_CREATOR"] as ("ACTOR" | "CONTENT_CREATOR")[],
    gender: "MALE" as const,
    dob: new Date("1994-03-12"),
    city: "Cairo",
    governorate: "Cairo",
    heightCm: 184,
    languages: ["English", "Arabic"],
    dialects: ["EGYPTIAN", "MSA"] as ("EGYPTIAN" | "MSA")[],
    skills: JAMES_SKILLS,
    openToTravel: true,
    visibility: "PUBLIC" as const,
    completeness: 96,
  };
  const profile = await prisma.talentProfile.upsert({
    where: { userId: user.id },
    update: fields,
    create: { userId: user.id, ...fields },
  });

  await prisma.mediaAsset.deleteMany({ where: { talentId: profile.id } });
  const mediaIds: string[] = [];
  let hasFiles = true;
  for (const [position, slot] of GALLERY_SLOTS.entries()) {
    const label = slot.replace("_", " ");
    const spec = {
      ownerId: profile.id,
      name: slot.toLowerCase(),
      glyph: "JC",
      title: "James Carter",
      paletteIndex: 5,
      portrait: true,
    };
    const full = media.photo({ ...spec, segment: "image", subtitle: `${label} · Actor · Cairo` });
    const thumb = media.photo({ ...spec, segment: "thumb", subtitle: label }, true);
    hasFiles &&= full.sizeBytes !== null;
    mediaIds.push(
      await createAsset(prisma, profile.id, full, {
        kind: "IMAGE",
        thumbUrl: thumb.url,
        isPrimary: position === 0,
        position,
        shotType: slot,
      }),
    );
  }
  const reelSpec = {
    ownerId: profile.id,
    name: "showreel",
    glyph: "▶",
    title: "James Carter",
    paletteIndex: 5,
  };
  const reel = media.video({ ...reelSpec, segment: "video", subtitle: "Showreel 2026" });
  const poster = media.photo({ ...reelSpec, segment: "thumb", subtitle: "showreel" }, true);
  mediaIds.push(
    await createAsset(prisma, profile.id, reel, {
      kind: "VIDEO",
      thumbUrl: poster.url,
      isShowreel: true,
      position: GALLERY_SLOTS.length,
    }),
  );
  return { userId: user.id, profileId: profile.id, mediaIds, hasFiles };
}

async function createAsset(
  prisma: PrismaClient,
  talentId: string,
  file: GeneratedMedia,
  opts: {
    kind: "IMAGE" | "VIDEO";
    thumbUrl: string;
    position: number;
    isPrimary?: boolean;
    isShowreel?: boolean;
    shotType?: (typeof GALLERY_SLOTS)[number];
  },
): Promise<string> {
  const asset = await prisma.mediaAsset.create({
    data: {
      talentId,
      kind: opts.kind,
      url: file.url,
      thumbUrl: opts.thumbUrl,
      durationMs: file.durationMs,
      sizeBytes: file.sizeBytes,
      mimeType: file.mimeType,
      isPrimary: opts.isPrimary ?? false,
      isShowreel: opts.isShowreel ?? false,
      position: opts.position,
      shotType: opts.shotType ?? null,
    },
    select: { id: true },
  });
  return asset.id;
}

function projectCover(
  media: MediaFactory,
  projectId: string,
  title: string,
  subtitle: string,
  paletteIndex: number,
): string {
  return media.photo({
    ownerId: projectId,
    segment: "cover",
    name: "cover",
    glyph: title.slice(0, 2).toUpperCase(),
    title,
    subtitle,
    paletteIndex,
  }).url;
}

// Mirrors what approval writes (project-moderation.service): without
// firstPublishedAt a role never counts as "went live" for saved-search alerts
// or the admin funnel.
const SEEDED_AT = new Date();
const PUBLISHED = {
  status: "PUBLISHED",
  moderatedAt: SEEDED_AT,
  firstPublishedAt: SEEDED_AT,
  moderatedBy: "demo-seed",
  rolesFrozen: true,
} as const;

async function seedCrossroads(
  prisma: PrismaClient,
  media: MediaFactory,
  producerId: string,
): Promise<{ id: string; leadRoleId: string; miraRoleId: string }> {
  const project = await prisma.project.create({
    data: {
      ...PUBLISHED,
      producerId,
      title: "Crossroads",
      type: "FILM",
      description:
        "Independent feature about three strangers whose paths cross over a single weekend in downtown Cairo. Mix of dialogue and physical-action scenes.",
      city: "Cairo",
      governorate: "Cairo",
      // A continuous block — shootMode RANGE.
      shootMode: "RANGE",
      shootStart: daysFromNow(45),
      shootEnd: daysFromNow(80),
      ...CROSSROADS_PIN,
      applyDeadline: daysFromNow(21),
      roles: {
        create: [
          {
            title: "Lead — Daniel",
            gender: "MALE",
            ageMin: 28,
            ageMax: 38,
            category: "ACTOR",
            categories: ["ACTOR"],
            requiredSkills: ["fluent english", "driving"],
            dialects: ["EGYPTIAN", "MSA"],
            payStatus: "PAID",
            payAmountEgp: 75000,
            description:
              "A returning Egyptian-British architect rediscovering his city. On-screen for the full runtime; one driving scene, two emotional confrontations, no nudity.",
          },
          {
            title: "Supporting — Mira",
            gender: "FEMALE",
            ageMin: 24,
            ageMax: 32,
            category: "ACTOR",
            categories: ["ACTOR"],
            requiredSkills: ["fluent english"],
            dialects: ["EGYPTIAN"],
            payStatus: "PAID",
            payAmountEgp: 45000,
            description:
              "Cafe owner caught up in the weekend. Two scenes, both interior; bilingual delivery preferred.",
          },
        ],
      },
    },
    include: { roles: { orderBy: { payAmountEgp: "desc" } } },
  });
  await prisma.project.update({
    where: { id: project.id },
    data: { coverUrl: projectCover(media, project.id, "Crossroads", "Feature film · Cairo", 2) },
  });
  return {
    id: project.id,
    leadRoleId: project.roles[0]!.id,
    miraRoleId: project.roles[1]!.id,
  };
}

async function seedLastCall(
  prisma: PrismaClient,
  media: MediaFactory,
  producerId: string,
): Promise<{ id: string }> {
  const project = await prisma.project.create({
    data: {
      ...PUBLISHED,
      producerId,
      title: "Last Call",
      type: "COMMERCIAL",
      description:
        "60-second spot for a regional coffee brand: a late-night barista and the regular who never orders the same thing twice. Two separate shoot days, studio interior.",
      city: "Giza",
      governorate: "Giza",
      // Two separate days with a gap — shootMode DAYS. shootStart/shootEnd
      // are first/last day at T00:00Z, as the API derives them.
      ...lastCallSchedule(),
      ...LAST_CALL_PIN,
      applyDeadline: daysFromNow(10),
      roles: {
        create: [
          {
            title: "The Regular",
            gender: "MALE",
            ageMin: 26,
            ageMax: 40,
            category: "ACTOR",
            categories: ["ACTOR", "COMMERCIAL_TALENT"],
            requiredSkills: ["fluent english"],
            preferredSkills: ["public speaking"],
            dialects: ["EGYPTIAN"],
            payStatus: "PAID",
            payAmountEgp: 18000,
            description:
              "Charming, a little mysterious. Mostly reaction shots plus one line to camera in English.",
          },
        ],
      },
    },
  });
  await prisma.project.update({
    where: { id: project.id },
    data: { coverUrl: projectCover(media, project.id, "Last Call", "Commercial · Giza", 8) },
  });
  return { id: project.id };
}

/** Rich-cohort talents of `gender` apply to `roleId`; the newest stay unseen. */
async function applyCohort(
  prisma: PrismaClient,
  roleId: string,
  gender: Gender,
  count: number,
): Promise<number> {
  const talents = await prisma.talentProfile.findMany({
    where: {
      gender,
      deletedAt: null,
      user: { phone: { startsWith: RICH_TALENT_PHONE_PREFIX } },
      mediaAssets: { some: { kind: "IMAGE" } },
    },
    include: { mediaAssets: { where: { kind: "IMAGE" }, orderBy: { position: "asc" } } },
    orderBy: { id: "asc" },
    take: count,
  });
  for (const [i, talent] of talents.entries()) {
    await prisma.application.create({
      data: {
        roleId,
        talentId: talent.id,
        note: "Available for the full shoot window and happy to send a self-tape.",
        selectedMediaIds: talent.mediaAssets.slice(0, 2).map((m) => m.id),
        status: "SUBMITTED",
        requiredSkillHits: i % 3,
        producerSeenAt: i < 2 ? null : daysFromNow(-1),
        createdAt: daysFromNow(-(i + 1)),
      },
    });
  }
  return talents.length;
}

async function seedThread(
  prisma: PrismaClient,
  ctx: {
    applicationId: string;
    talentProfileId: string;
    talentUserId: string;
    producerProfileId: string;
    producerUserId: string;
  },
): Promise<void> {
  const messages = [
    { fromProducer: true, body: "Hi James — loved your reel. You're on our shortlist for Daniel." },
    { fromProducer: false, body: "Thank you! Happy to do a self-tape or come in, whatever works best." },
    { fromProducer: true, body: "Great. We'll send sides this week — are you free for a chemistry read next Tuesday?" },
  ];
  const start = daysFromNow(-1);
  const lastMessageAt = new Date(start.getTime() + (messages.length - 1) * 3_600_000);
  const thread = await prisma.thread.create({
    data: {
      applicationId: ctx.applicationId,
      talentId: ctx.talentProfileId,
      producerId: ctx.producerProfileId,
      producerLastReadAt: lastMessageAt,
      talentLastReadAt: null,
      conversationStatus: "PENDING",
      lastMessageAt,
      createdAt: start,
    },
  });
  for (const [i, m] of messages.entries()) {
    await prisma.message.create({
      data: {
        threadId: thread.id,
        fromId: m.fromProducer ? ctx.producerUserId : ctx.talentUserId,
        toId: m.fromProducer ? ctx.talentUserId : ctx.producerUserId,
        kind: "USER",
        body: m.body,
        createdAt: new Date(start.getTime() + i * 3_600_000),
      },
    });
  }
}

void main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error("[seed-english-demo] failed", err);
  process.exit(1);
});

/** "Last Call" shoots on two separate days, three days apart. */
function lastCallSchedule(): {
  shootMode: "DAYS";
  shootDays: string[];
  shootStart: Date;
  shootEnd: Date;
} {
  const shootDays = [shootDayFromNow(20), shootDayFromNow(23)];
  return {
    shootMode: "DAYS",
    shootDays,
    shootStart: new Date(`${shootDays[0]}T00:00:00.000Z`),
    shootEnd: new Date(`${shootDays[1]}T00:00:00.000Z`),
  };
}
