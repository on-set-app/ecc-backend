/**
 * Realistic people for the dev seed: talents and producers with EVERY column
 * populated, plus their gallery media.
 *
 * The point is that the back-office should look like a real morning's work —
 * mixed cities, mixed completeness, a couple of suspended accounts, minors
 * with guardian details, real-looking galleries. Fixtures where every profile
 * is "Talent 1 / Cairo / 1995-01-01" hide every layout and null-handling bug
 * the console has.
 */
import type { PrismaClient, ProducerAccountGroup } from "@prisma/client";

import {
  defaultEntityTypeFor,
  PRODUCER_ACCOUNT_DEFAULT_TYPE_KEYS,
  producerAccountGroupOfCompanyType,
} from "../../../src/shared/taxonomy/producer-account-groups";

import { MediaFactory, initialsOf, type GeneratedMedia } from "./media";
import {
  ALLERGY_NOTES,
  BIO_TEMPLATES,
  CATEGORY_SETS,
  COMPANY_NAMES,
  EXTERNAL_CREDITS,
  FEARS,
  FEMALE_NAMES,
  LOOK_CHANGES,
  MALE_NAMES,
  PLACES,
  SKILLS,
  STAGE_NAME_SUFFIXES,
  type PersonName,
} from "./pools";
import { Rng } from "./rng";

export const RICH_TALENT_COUNT = 50;
export const RICH_PRODUCER_COUNT = 10;

/** Two suspended and one soft-deleted account so those states are visible. */
const SUSPENDED_TALENT_INDEXES = new Set([7, 23]);
const DELETED_TALENT_INDEXES = new Set([41]);
/** Minors carry guardian details and a KID_TALENT account type. */
const MINOR_TALENT_INDEXES = new Set([4, 18, 33]);

const CLOTHING_SIZES = ["XS", "S", "M", "L", "XL", "XXL"] as const;
const HAIR_COLORS = ["BLACK", "BROWN", "BLONDE", "RED", "GREY"] as const;
const HAIR_TEXTURES = ["STRAIGHT", "WAVY", "CURLY", "COARSE"] as const;
const HAIR_LENGTHS = ["SHORT", "MEDIUM", "LONG"] as const;
const EYE_COLORS = ["BROWN", "HAZEL", "GREEN", "BLUE", "GREY"] as const;
const EYEWEAR = ["GLASSES", "LENSES", "NONE"] as const;
const BLOOD_TYPES = [
  "A_POS",
  "A_NEG",
  "B_POS",
  "B_NEG",
  "AB_POS",
  "AB_NEG",
  "O_POS",
  "O_NEG",
] as const;
const MARITAL_STATUSES = ["SINGLE", "MARRIED", "DIVORCED"] as const;
const EDUCATION_LEVELS = [
  "STUDENT",
  "DIPLOMA",
  "BACHELORS",
  "POSTGRADUATE",
] as const;
const SKIN_TONES = ["FAIR", "WHEAT", "TAN", "BROWN", "DEEP"] as const;
const TRAVEL_READINESS = [
  "OWN_GOVERNORATE",
  "ALL_EGYPT",
  "INTERNATIONAL",
] as const;
const VISIBILITIES = [
  "PUBLIC",
  "PUBLIC",
  "PUBLIC",
  "APPLICATIONS_ONLY",
  "HIDDEN",
] as const;
const DIALECT_SETS = [
  ["EGYPTIAN"],
  ["EGYPTIAN", "MSA"],
  ["EGYPTIAN", "MSA", "KHALEEJI"],
  ["EGYPTIAN", "LEVANTINE"],
] as const;
const LANGUAGE_SETS = [
  ["ar"],
  ["ar", "en"],
  ["ar", "en", "fr"],
  ["ar", "en", "de"],
] as const;

/** Comp-card slots a well-filled gallery has, in the order the app shows them. */
const PHOTO_SLOTS = [
  "HEADSHOT",
  "FULL_BODY",
  "PROFILE",
  "THREE_QUARTER",
  "DIGITALS",
] as const;

export interface SeededTalent {
  readonly userId: string;
  readonly talentProfileId: string;
  readonly displayName: string;
  readonly mediaIds: readonly string[];
  readonly isSuspended: boolean;
  readonly isDeleted: boolean;
  readonly city: string;
  readonly governorate: string;
}

export interface SeededProducer {
  readonly userId: string;
  readonly producerProfileId: string;
  readonly companyName: string;
  readonly verified: boolean;
  readonly city: string;
  readonly governorate: string;
}

/**
 * `+2010 1xxxxxxx` — the range the old bulk cohort used, kept so this seed
 * replaces it rather than adding a third population. Never collides with the
 * E2E accounts on `+20100000000x`.
 */
export function richDevPhone(index: number): string {
  return "+2010" + (10_000_000 + index).toString().padStart(8, "0");
}

/**
 * Stable ids instead of generated cuids. Storage keys are derived from the
 * profile id, so random ids would orphan every media file on each reseed and
 * force a full 50-second redraw; with fixed ids the files are reused. They
 * also make dev URLs readable (`/users/seed-u-tal-07`).
 */
export function seedId(prefix: string, ...parts: number[]): string {
  return `seed-${prefix}-${parts.map((n) => String(n).padStart(2, "0")).join("-")}`;
}

function latinSlug(name: string, index: number): string {
  const base = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${base || "talent"}-${index + 1}`;
}

function emailFor(name: PersonName, index: number): string {
  const local = name.en
    .toLowerCase()
    .replace(/[^a-z]+/g, ".")
    .replace(/^\.+|\.+$/g, "");
  return `${local}.${index + 1}@demo.on-set.app`;
}

function bioFor(rng: Rng, city: string, feminine: boolean): string {
  return rng
    .pick(BIO_TEMPLATES)
    .replace(/\{f\}/g, feminine ? "ة" : "")
    .replace("{city}", city)
    .replace("{n}", String(rng.int(3, 40)));
}

/** Deterministic dob for a target age at `now`. */
function dobForAge(rng: Rng, now: Date, age: number): Date {
  const d = new Date(now.getTime());
  d.setFullYear(now.getFullYear() - age, rng.int(0, 11), rng.int(1, 28));
  d.setHours(0, 0, 0, 0);
  return d;
}

// =============================================================================
// Talents
// =============================================================================

export async function seedRichTalents(
  prisma: PrismaClient,
  media: MediaFactory,
  now: Date,
): Promise<SeededTalent[]> {
  const rng = new Rng(0x7a1e_0001);
  const seeded: SeededTalent[] = [];

  for (let i = 0; i < RICH_TALENT_COUNT; i++) {
    const feminine = i % 2 === 0;
    const name = feminine
      ? FEMALE_NAMES[Math.floor(i / 2) % FEMALE_NAMES.length]!
      : MALE_NAMES[Math.floor(i / 2) % MALE_NAMES.length]!;
    const place = PLACES[i % PLACES.length]!;
    const isMinor = MINOR_TALENT_INDEXES.has(i);
    const isSuspended = SUSPENDED_TALENT_INDEXES.has(i);
    const isDeleted = DELETED_TALENT_INDEXES.has(i);
    const age = isMinor ? rng.int(9, 16) : rng.int(19, 58);
    const createdAt = rng.pastDate(now, 20, 900);
    const skills = rng.sample(SKILLS, rng.int(4, 9));
    const categories = rng.pick(CATEGORY_SETS);
    const heightCm = isMinor ? rng.int(125, 168) : rng.int(155, 193);
    const idVerified = !isMinor && rng.bool(0.55);

    const user = await prisma.user.create({
      data: {
        id: seedId("u-tal", i),
        phone: richDevPhone(RICH_PRODUCER_COUNT + i),
        email: emailFor(name, i),
        emailVerifiedAt: createdAt,
        fullName: name.en,
        role: "TALENT",
        locale: feminine || i % 3 !== 0 ? "ar" : "en",
        accountType: isMinor ? "KID_TALENT" : "ADULT_TALENT",
        roleConfirmedAt: createdAt,
        createdAt,
        deletedAt: isDeleted ? rng.pastDate(now, 1, 15) : null,
        suspendedAt: isSuspended ? rng.pastDate(now, 1, 30) : null,
        suspensionReason: isSuspended
          ? "طلب رسوم من متقدمين خارج المنصة بعد بلاغين مؤكدين."
          : null,
        talentProfile: {
          create: {
            id: seedId("tp", i),
            displayName: name.ar,
            stageName: rng.bool(0.4)
              ? `${name.ar.split(" ")[0]} ${rng.pick(STAGE_NAME_SUFFIXES)}`
              : null,
            slug: latinSlug(name.en, i),
            bio: bioFor(rng, place.city, feminine),
            categories: categories as never,
            gender: feminine ? "FEMALE" : "MALE",
            dob: dobForAge(rng, now, age),
            city: place.city,
            governorate: place.governorate,
            heightCm,
            weightKg: rng.int(45, 105),
            clothingSize: rng.pick(CLOTHING_SIZES),
            shoeSizeEu: rng.int(36, 46),
            hairColor: rng.pick(HAIR_COLORS),
            hairTexture: rng.pick(HAIR_TEXTURES),
            hairLength: rng.pick(HAIR_LENGTHS),
            eyeColor: rng.pick(EYE_COLORS),
            hasTattoo: rng.bool(0.25),
            tattooLocation: rng.bool(0.25)
              ? "وشم صغير على الرسغ الأيسر"
              : "لا يوجد",
            eyewear: rng.pick(EYEWEAR),
            hasBraces: rng.bool(0.12),
            isUnionMember: rng.bool(0.35),
            hasPassport: rng.bool(0.6),
            travelReadiness: rng.pick(TRAVEL_READINESS),
            fears: rng.sample(FEARS, rng.int(0, 2)),
            lookChanges: rng.sample(LOOK_CHANGES, rng.int(1, 3)),
            bloodType: rng.pick(BLOOD_TYPES),
            maritalStatus: isMinor ? "SINGLE" : rng.pick(MARITAL_STATUSES),
            educationLevel: isMinor ? "STUDENT" : rng.pick(EDUCATION_LEVELS),
            allergies: rng.pick(ALLERGY_NOTES),
            scars: rng.pick([
              "ندبة صغيرة أعلى الحاجب الأيسر",
              "لا يوجد",
              "وحمة على الذراع الأيمن",
            ]),
            skinTone: rng.pick(SKIN_TONES),
            languages: [...rng.pick(LANGUAGE_SETS)],
            dialects: [...rng.pick(DIALECT_SETS)] as never,
            skills,
            skillsDetailed: skills.map((skill) => ({
              skill,
              level: rng.pick([
                "beginner",
                "intermediate",
                "advanced",
                "professional",
              ]),
            })),
            socialLinks: [
              {
                platform: "INSTAGRAM",
                url: `https://instagram.com/${latinSlug(name.en, i)}`,
              },
              {
                platform: "YOUTUBE",
                url: `https://youtube.com/@${latinSlug(name.en, i)}`,
              },
              ...(rng.bool(0.3)
                ? [
                    {
                      platform: "IMDB",
                      url: "https://www.imdb.com/name/nm0000001/",
                    },
                  ]
                : []),
            ],
            openToTravel: rng.bool(0.65),
            visibility: rng.pick(VISIBILITIES),
            hideAge: rng.bool(0.2),
            locationPrecision: rng.bool(0.7) ? "CITY" : "GOVERNORATE",
            blockedProducers: [],
            completeness: rng.int(55, 100),
            lastActiveAt: rng.pastDate(now, 0, 21),
            isMinor,
            guardianName: isMinor ? `ولي أمر ${name.ar}` : null,
            guardianPhone: isMinor
              ? "+2010" + rng.int(20_000_000, 29_999_999)
              : null,
            guardianConsentUrl: isMinor
              ? "http://localhost:3000/v1/media/dev/private%2Fguardian%2Fconsent-sample.pdf"
              : null,
            guardianConsentStatus: isMinor
              ? rng.pick(["PENDING", "APPROVED"] as const)
              : null,
            idVerifiedAt: idVerified ? rng.pastDate(now, 5, 400) : null,
            ratingAvg: null,
            ratingCount: 0,
            ratingRecommendPct: null,
            createdAt,
          },
        },
      },
      include: { talentProfile: true },
    });

    const profile = user.talentProfile!;
    const mediaIds = await seedTalentMedia(prisma, media, rng, {
      talentProfileId: profile.id,
      displayName: name.ar,
      latinName: name.en,
      subtitle: `${categories[0]} · ${place.city}`,
      paletteIndex: i,
      createdAt,
      isDeleted,
    });

    await seedTalentSideTables(
      prisma,
      rng,
      now,
      profile.id,
      user.id,
      createdAt,
    );

    seeded.push({
      userId: user.id,
      talentProfileId: profile.id,
      displayName: name.ar,
      mediaIds,
      isSuspended,
      isDeleted,
      city: place.city,
      governorate: place.governorate,
    });
  }

  return seeded;
}

/**
 * Give the named E2E talents a gallery too. They are upserted (never wiped),
 * so their media is cleared first — otherwise every reseed stacks another set
 * of photos onto the same profile.
 */
export async function seedGalleriesForPhones(
  prisma: PrismaClient,
  media: MediaFactory,
  phones: readonly string[],
  now: Date,
): Promise<void> {
  const rng = new Rng(0x7a1e_0008);

  for (let i = 0; i < phones.length; i++) {
    const user = await prisma.user.findUnique({
      where: { phone: phones[i]! },
      include: { talentProfile: true },
    });
    const profile = user?.talentProfile;
    if (!profile) continue;

    await prisma.mediaAsset.deleteMany({ where: { talentId: profile.id } });
    await seedTalentMedia(prisma, media, rng, {
      talentProfileId: profile.id,
      displayName: profile.displayName,
      latinName: user.fullName ?? profile.displayName,
      subtitle: `${profile.categories[0] ?? "ACTOR"} · ${profile.city}`,
      paletteIndex: i + 6,
      createdAt: rng.pastDate(now, 30, 200),
      isDeleted: false,
    });
  }
}

interface TalentMediaContext {
  talentProfileId: string;
  displayName: string;
  latinName: string;
  subtitle: string;
  paletteIndex: number;
  createdAt: Date;
  isDeleted: boolean;
}

/**
 * A gallery per talent: typed comp-card photos and sometimes a showreel.
 * Exactly one primary IMAGE and at most one showreel VIDEO —
 * "one active showreel" is a partial unique index that lives in a migration,
 * so the seed has to respect it itself.
 */
async function seedTalentMedia(
  prisma: PrismaClient,
  media: MediaFactory,
  rng: Rng,
  ctx: TalentMediaContext,
): Promise<string[]> {
  const photoCount = ctx.isDeleted ? 1 : rng.int(2, 5);
  const initials = initialsOf(ctx.latinName);
  const ids: string[] = [];

  for (let s = 0; s < photoCount; s++) {
    const slot = PHOTO_SLOTS[s]!;
    const full = media.photo({
      ownerId: ctx.talentProfileId,
      segment: "image",
      name: `${slot.toLowerCase()}`,
      glyph: initials,
      title: ctx.displayName,
      subtitle: `${slot.replace("_", " ")} · ${ctx.subtitle}`,
      paletteIndex: ctx.paletteIndex,
      portrait: true,
    });
    const thumb = media.photo(
      {
        ownerId: ctx.talentProfileId,
        segment: "thumb",
        name: `${slot.toLowerCase()}`,
        glyph: initials,
        title: ctx.displayName,
        subtitle: slot.replace("_", " "),
        paletteIndex: ctx.paletteIndex,
        portrait: true,
      },
      true,
    );
    const asset = await createAsset(prisma, {
      talentId: ctx.talentProfileId,
      kind: "IMAGE",
      full,
      thumbUrl: thumb.url,
      isPrimary: s === 0,
      isShowreel: false,
      position: s,
      shotType: slot,
      capturedAt: rng.pastDate(ctx.createdAt, 10, 300),
      createdAt: ctx.createdAt,
    });
    ids.push(asset);
  }

  if (!ctx.isDeleted && rng.bool(0.45)) {
    const video = media.video({
      ownerId: ctx.talentProfileId,
      segment: "video",
      name: "showreel",
      glyph: "▶",
      title: ctx.displayName,
      subtitle: `شوريل · ${ctx.subtitle}`,
      paletteIndex: ctx.paletteIndex,
    });
    const poster = media.photo(
      {
        ownerId: ctx.talentProfileId,
        segment: "thumb",
        name: "showreel",
        glyph: "▶",
        title: ctx.displayName,
        subtitle: "showreel",
        paletteIndex: ctx.paletteIndex,
      },
      true,
    );
    ids.push(
      await createAsset(prisma, {
        talentId: ctx.talentProfileId,
        kind: "VIDEO",
        full: video,
        thumbUrl: poster.url,
        isPrimary: false,
        isShowreel: true,
        position: photoCount,
        shotType: null,
        capturedAt: null,
        createdAt: ctx.createdAt,
      }),
    );
  }

  return ids;
}

async function createAsset(
  prisma: PrismaClient,
  input: {
    talentId: string;
    kind: "IMAGE" | "VIDEO";
    full: GeneratedMedia;
    thumbUrl: string | null;
    isPrimary: boolean;
    isShowreel: boolean;
    position: number;
    shotType: string | null;
    capturedAt: Date | null;
    createdAt: Date;
  },
): Promise<string> {
  const asset = await prisma.mediaAsset.create({
    data: {
      talentId: input.talentId,
      kind: input.kind,
      url: input.full.url,
      thumbUrl: input.thumbUrl,
      durationMs: input.full.durationMs,
      sizeBytes: input.full.sizeBytes,
      mimeType: input.full.mimeType,
      isPrimary: input.isPrimary,
      isShowreel: input.isShowreel,
      position: input.position,
      shotType: input.shotType as never,
      capturedAt: input.capturedAt,
      createdAt: input.createdAt,
    },
    select: { id: true },
  });
  return asset.id;
}

/** Credits and consent records — small tables, still not null. */
async function seedTalentSideTables(
  prisma: PrismaClient,
  rng: Rng,
  now: Date,
  talentProfileId: string,
  userId: string,
  createdAt: Date,
): Promise<void> {
  for (const credit of rng.sample(EXTERNAL_CREDITS, rng.int(1, 3))) {
    await prisma.externalCredit.create({
      data: {
        talentId: talentProfileId,
        title: credit.title,
        url: `https://credits.onset.test/${encodeURIComponent(credit.title)}`,
        year: rng.int(2018, 2026),
        client: credit.client,
        note: credit.note,
        createdAt,
      },
    });
  }

  for (const doc of ["TERMS", "PRIVACY"] as const) {
    await prisma.userConsent.create({
      data: {
        userId,
        doc,
        version: "2026-01",
        locale: "ar",
        acceptedAt: createdAt,
      },
    });
  }

  await prisma.deviceToken.create({
    data: {
      userId,
      token: `ExponentPushToken[seed-${talentProfileId}]`,
      platform: rng.pick(["IOS", "ANDROID"] as const),
      buildType: rng.bool(0.5) ? "EXPO_GO" : "STANDALONE",
      lastSeenAt: rng.pastDate(now, 0, 14),
      revokedAt: null,
      createdAt,
    },
  });
}

// =============================================================================
// Producers
// =============================================================================

export async function seedRichProducers(
  prisma: PrismaClient,
  media: MediaFactory,
  now: Date,
): Promise<SeededProducer[]> {
  const rng = new Rng(0x7a1e_0002);
  const seeded: SeededProducer[] = [];

  for (let i = 0; i < RICH_PRODUCER_COUNT; i++) {
    const company = COMPANY_NAMES[i % COMPANY_NAMES.length]!;
    const place = PLACES[(i * 3) % PLACES.length]!;
    const owner =
      i % 2 === 0
        ? MALE_NAMES[i % MALE_NAMES.length]!
        : FEMALE_NAMES[i % FEMALE_NAMES.length]!;
    const createdAt = rng.pastDate(now, 60, 1200);
    // Most production houses on the platform are verified; a couple are not,
    // which is what makes the project-review "unverified producer" flag visible.
    const verified = i >= 2;
    const ratingCount = verified ? rng.int(3, 40) : 0;
    // Round 4 set 2: an approval runs 12 months. Granted within the two
    // months before SEED_NOW, so it is live well past the seed date. No rng
    // draw, so every other seeded value stays where it was.
    const verifiedAt = verified
      ? new Date(now.getTime() - ((i * 11) % 60) * 86_400_000)
      : null;
    const verificationExpiresAt = verifiedAt ? new Date(verifiedAt) : null;
    verificationExpiresAt?.setUTCFullYear(verifiedAt!.getUTCFullYear() + 1);

    const user = await prisma.user.create({
      data: {
        id: seedId("u-prod", i),
        phone: richDevPhone(i),
        email: `${company.type}.${i + 1}@demo.on-set.app`,
        emailVerifiedAt: createdAt,
        fullName: owner.en,
        role: "PRODUCER",
        locale: "ar",
        accountType: null,
        roleConfirmedAt: createdAt,
        createdAt,
        producerProfile: {
          create: {
            id: seedId("pp", i),
            companyName: company.ar,
            companyType: company.type,
            entityType: defaultEntityTypeFor(company.type),
            // Round 4 set 3: the group and its default type, as the API reads
            // them (a legacy "production_house" is a production company).
            accountGroup: seedAccountGroup(company.type),
            accountTypeKey:
              PRODUCER_ACCOUNT_DEFAULT_TYPE_KEYS[
                seedAccountGroup(company.type)
              ],
            city: place.city,
            governorate: place.governorate,
            website: `https://${company.type}-${i + 1}.onset.test`,
            logoUrl: null,
            foundedYear: rng.int(1998, 2025),
            verified,
            verifiedAt,
            verificationExpiresAt,
            verifiedEntityType: verified
              ? defaultEntityTypeFor(company.type)
              : null,
            canSearchTalent: verified,
            firstProjectApprovedAt: verified
              ? rng.pastDate(now, 30, 800)
              : null,
            ratingAvg:
              ratingCount > 0
                ? Number((rng.int(35, 50) / 10).toFixed(1))
                : null,
            ratingCount,
            paidOnTimeCount: verified ? rng.int(0, ratingCount) : 0,
            paidAttestationCount: verified ? ratingCount : 0,
            createdAt,
          },
        },
      },
      include: { producerProfile: true },
    });

    const profile = user.producerProfile!;
    // The logo key is derived from the profile id, so it can only be drawn
    // once the row exists.
    const logo = media.photo(
      {
        ownerId: profile.id,
        segment: "logo",
        name: "logo",
        glyph: initialsOf(company.ar),
        title: company.ar,
        subtitle: `${company.type} · ${place.city}`,
        paletteIndex: i + 3,
      },
      true,
    );
    await prisma.producerProfile.update({
      where: { id: profile.id },
      data: { logoUrl: logo.url },
    });

    for (const doc of ["TERMS", "PRIVACY"] as const) {
      await prisma.userConsent.create({
        data: {
          userId: user.id,
          doc,
          version: "2026-01",
          locale: "ar",
          acceptedAt: createdAt,
        },
      });
    }
    await prisma.deviceToken.create({
      data: {
        userId: user.id,
        token: `ExponentPushToken[seed-prod-${profile.id}]`,
        platform: "ANDROID",
        buildType: "STANDALONE",
        lastSeenAt: rng.pastDate(now, 0, 10),
        revokedAt: null,
        createdAt,
      },
    });

    seeded.push({
      userId: user.id,
      producerProfileId: profile.id,
      companyName: company.ar,
      verified,
      city: place.city,
      governorate: place.governorate,
    });
  }

  return seeded;
}

/** The group a seeded companyType reads as (accountGroupOf, for COMPANY rows). */
function seedAccountGroup(companyType: string): ProducerAccountGroup {
  return producerAccountGroupOfCompanyType(companyType) ?? "PRODUCTION_COMPANY";
}
