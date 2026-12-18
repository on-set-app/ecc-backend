/**
 * The interaction graph on top of the seeded people: projects and roles,
 * applications, bookings, ratings, conversations, self-tapes, invitations,
 * reports, verifications and notifications.
 *
 * Without this the back-office queues are empty and a person page shows six
 * zeroes — you cannot tell a working screen from a broken one. Every row here
 * fills its nullable columns too, so "—" in the UI means the UI, not the seed.
 */
import type { PrismaClient } from "@prisma/client";

import { RATING_RECOMMEND_MIN_COUNT } from "../../../src/shared/constants/completeness";

import type { MediaFactory } from "./media";
import { initialsOf } from "./media";
import {
  APPLICATION_NOTES,
  MESSAGE_BODIES,
  PLACES,
  PROJECT_REJECTION_REASONS,
  PROJECT_TEMPLATES,
  RATING_COMMENTS_FOR_PRODUCER,
  RATING_COMMENTS_FOR_TALENT,
  REJECTION_REASONS,
  REPORT_NOTES,
  SKILLS,
  TAPE_INSTRUCTIONS,
  TAPE_SIDES,
  VERIFICATION_KINDS,
} from "./pools";
import { seedId, type SeededProducer, type SeededTalent } from "./people";
import { Rng } from "./rng";

/** Every project status the console renders, in the mix a live board has. */
const STATUS_PLAN = [
  "PUBLISHED",
  "PUBLISHED",
  "PUBLISHED",
  "PUBLISHED",
  "PENDING_REVIEW",
  "PUBLISHED",
  "PUBLISHED",
  "PENDING_REVIEW",
  "DRAFT",
  "PUBLISHED",
  "PUBLISHED",
  "PENDING_REVIEW",
  "DRAFT",
  "REJECTED",
  "PUBLISHED",
  "CLOSED",
  "PENDING_REVIEW",
  "CLOSED",
] as const;

const REPORT_REASONS = [
  "SPAM",
  "HARASSMENT",
  "FAKE_PROFILE",
  "OFF_PLATFORM_CONTACT",
  "INAPPROPRIATE_CONTENT",
  "MINOR_SAFETY",
  "OTHER",
] as const;

/**
 * Two of these projects carry deliberate scam wording so the review screen's
 * signal detector has something to flag — that panel is untestable otherwise.
 */
const SCAM_FLAVOURED_DESCRIPTIONS: readonly string[] = [
  "للتقديم يرجى دفع رسوم اشتراك ٢٥٠ جنيه عن طريق فودافون كاش قبل حجز موعد الكاستينج.",
  "للتواصل السريع كلمنا على واتساب ٠١٠١٢٣٤٥٦٧٨ بدل رسائل التطبيق.",
];

export interface SeededProject {
  readonly id: string;
  readonly producerProfileId: string;
  readonly status: string;
  readonly roleIds: readonly string[];
}

export async function seedProjects(
  prisma: PrismaClient,
  media: MediaFactory,
  producers: readonly SeededProducer[],
  now: Date,
): Promise<SeededProject[]> {
  const rng = new Rng(0x7a1e_0003);
  const projects: SeededProject[] = [];

  for (let i = 0; i < STATUS_PLAN.length; i++) {
    const status = STATUS_PLAN[i]!;
    const template = PROJECT_TEMPLATES[i % PROJECT_TEMPLATES.length]!;
    // Unverified producers exist so their projects land in review looking
    // suspicious; give them the flagged copy on purpose.
    const producer =
      status === "PENDING_REVIEW" && i % 2 === 0
        ? (producers.find((p) => !p.verified) ??
          producers[i % producers.length]!)
        : producers[i % producers.length]!;
    const place = PLACES[i % PLACES.length]!;
    const createdAt = rng.pastDate(now, 2, 200);
    const decided =
      status === "PUBLISHED" || status === "REJECTED" || status === "CLOSED";
    const scamFlavoured = status === "PENDING_REVIEW" && i % 3 === 0;

    const project = await prisma.project.create({
      data: {
        id: seedId("proj", i),
        producerId: producer.producerProfileId,
        title: `${template.title} (${i + 1})`,
        type: template.type as never,
        description: scamFlavoured
          ? `${template.description}\n\n${rng.pick(SCAM_FLAVOURED_DESCRIPTIONS)}`
          : template.description,
        shootStart: rng.futureDate(now, 10, 120),
        shootEnd: rng.futureDate(now, 121, 200),
        city: place.city,
        governorate: place.governorate,
        addressLine: rng.pick(place.streets),
        status: status as never,
        applyDeadline: rng.futureDate(now, 3, 40),
        coverUrl: null,
        // Control Room: pending projects wait 5–30 h so the queue shows
        // fresh, at-risk and overdue rows. Deterministic, so the rng stream
        // (and every row after this one) is unchanged.
        submittedAt:
          status === "PENDING_REVIEW"
            ? new Date(now.getTime() - ((i % 6) + 1) * 5 * 3_600_000)
            : null,
        moderatedAt: decided ? rng.pastDate(now, 1, 60) : null,
        moderatedBy: decided ? "seed-admin" : null,
        rejectionReason:
          status === "REJECTED" ? rng.pick(PROJECT_REJECTION_REASONS) : null,
        rolesFrozen: status !== "DRAFT",
        closedAt: status === "CLOSED" ? rng.pastDate(now, 1, 30) : null,
        createdAt,
      },
    });

    const cover = media.photo({
      ownerId: project.id,
      segment: "cover",
      name: "cover",
      glyph: initialsOf(template.title.replace(/[«»]/g, "")),
      title: template.title,
      subtitle: `${template.type} · ${place.city}`,
      paletteIndex: i + 5,
    });
    await prisma.project.update({
      where: { id: project.id },
      data: { coverUrl: cover.url },
    });

    const roleIds: string[] = [];
    for (let r = 0; r < template.roles.length; r++) {
      const roleTemplate = template.roles[r]!;
      const paid = roleTemplate.payStatus === "PAID";
      const isKidRole = roleTemplate.title.includes("الابنة");
      const role = await prisma.role.create({
        data: {
          id: seedId("role", i, r),
          projectId: project.id,
          title: roleTemplate.title,
          headcount: rng.int(1, 6),
          // Production round 1 (decision 4): a role targets men or women.
          gender: rng.pick(["MALE", "FEMALE"] as const),
          ageMin: isKidRole ? 7 : rng.int(18, 30),
          ageMax: isKidRole ? 10 : rng.int(35, 60),
          category: roleTemplate.category as never,
          // The scalar `category` is deprecated; the GIN-indexed array is what
          // discovery filters on, so seed both or every filter misses this role.
          categories: [roleTemplate.category] as never,
          requiredSkills: rng.sample(SKILLS, rng.int(1, 3)),
          preferredSkills: rng.sample(SKILLS, rng.int(1, 3)),
          ageGroup: isKidRole ? "KID" : "ADULT",
          dialects: rng.sample(
            ["EGYPTIAN", "MSA", "LEVANTINE"],
            rng.int(1, 2),
          ) as never,
          // Production round 1 (decision 6): roles are PAID or UNPAID; the
          // pools keep their legacy DEFERRED/BARTER flavour, written as UNPAID
          // exactly as the migration rewrote existing rows.
          payStatus: paid ? "PAID" : "UNPAID",
          payAmountEgp: paid ? rng.int(1, 40) * 2500 : null,
          description: roleTemplate.description,
          closedAt: status === "CLOSED" ? rng.pastDate(now, 1, 30) : null,
          autoClosedAt: null,
          createdAt,
        },
      });
      roleIds.push(role.id);
    }

    projects.push({
      id: project.id,
      producerProfileId: producer.producerProfileId,
      status,
      roleIds,
    });
  }

  return projects;
}

/**
 * Applications → bookings → ratings → conversations, for the published
 * projects only (the other statuses cannot legally have applications).
 */
export async function seedEngagement(
  prisma: PrismaClient,
  projects: readonly SeededProject[],
  producers: readonly SeededProducer[],
  talents: readonly SeededTalent[],
  now: Date,
): Promise<void> {
  const rng = new Rng(0x7a1e_0004);
  const producerByProfile = new Map(
    producers.map((p) => [p.producerProfileId, p]),
  );
  // Deleted accounts don't apply for work; suspended ones may already have.
  const applicants = talents.filter((t) => !t.isDeleted);
  const ratingTally = new Map<
    string,
    { sum: number; count: number; recommends: number }
  >();

  for (const project of projects) {
    if (project.status !== "PUBLISHED" && project.status !== "CLOSED") continue;
    const producer = producerByProfile.get(project.producerProfileId)!;

    for (const roleId of project.roleIds) {
      const pool = rng.sample(applicants, rng.int(3, 9));
      for (let a = 0; a < pool.length; a++) {
        const talent = pool[a]!;
        const status = rng.pick([
          "SUBMITTED",
          "SUBMITTED",
          "SHORTLISTED",
          "SHORTLISTED",
          "REJECTED",
          "BOOKED",
          "BOOKED",
          "BOOKED",
          "WITHDRAWN",
        ] as const);
        const createdAt = rng.pastDate(now, 1, 60);
        const seen = status !== "SUBMITTED" || rng.bool(0.6);

        const application = await prisma.application.create({
          data: {
            roleId,
            talentId: talent.talentProfileId,
            note: rng.pick(APPLICATION_NOTES),
            selectedMediaIds: talent.mediaIds.slice(
              0,
              rng.int(1, Math.max(1, talent.mediaIds.length)),
            ),
            status,
            cancelledBookingCount: rng.int(0, 1),
            declinedBookingCount: rng.int(0, 2),
            hasTape: rng.bool(0.35),
            requiredSkillHits: rng.int(0, 3),
            preferredSkillHits: rng.int(0, 3),
            producerSeenAt: seen ? rng.pastDate(now, 0, 30) : null,
            createdAt,
          },
        });

        // A conversation opens once a producer engages — that is the product
        // rule, so SUBMITTED applications deliberately have no thread.
        if (status !== "SUBMITTED" && status !== "WITHDRAWN") {
          await seedThread(prisma, rng, now, {
            applicationId: application.id,
            talentProfileId: talent.talentProfileId,
            talentUserId: talent.userId,
            producerProfileId: producer.producerProfileId,
            producerUserId: producer.userId,
          });
        }

        if (status === "BOOKED") {
          const booking = await seedBooking(prisma, rng, now, {
            applicationId: application.id,
            roleId,
            talentProfileId: talent.talentProfileId,
            producerProfileId: producer.producerProfileId,
          });
          if (booking) {
            await seedRatings(prisma, rng, now, booking, ratingTally);
          }
        }

        if (rng.bool(0.25)) {
          await seedTapeRequest(prisma, rng, now, {
            applicationId: application.id,
            talentProfileId: talent.talentProfileId,
            producerProfileId: producer.producerProfileId,
          });
        }
      }

      // A few invitations from the producer's side, and saved roles from the
      // talent's — both are unique per (role, talent).
      for (const talent of rng.sample(applicants, rng.int(0, 2))) {
        await prisma.invitation
          .create({
            data: {
              roleId,
              talentId: talent.talentProfileId,
              producerId: producer.producerProfileId,
              note: "شفنا ملفك وحابين نرشحك للدور ده.",
              status: rng.pick(["PENDING", "ACCEPTED", "DECLINED"] as const),
              createdAt: rng.pastDate(now, 1, 40),
              respondedAt: rng.bool(0.6) ? rng.pastDate(now, 0, 20) : null,
            },
          })
          .catch(() => {
            /* already invited — the unique index is doing its job */
          });
      }
      for (const talent of rng.sample(applicants, rng.int(0, 3))) {
        await prisma.savedRole
          .create({
            data: {
              talentId: talent.talentProfileId,
              roleId,
              createdAt: rng.pastDate(now, 1, 30),
              deadlineNotifiedAt: rng.bool(0.3)
                ? rng.pastDate(now, 0, 5)
                : null,
            },
          })
          .catch(() => {
            /* already saved */
          });
      }
    }
  }

  await applyRatingAggregates(prisma, ratingTally);
}

interface ThreadContext {
  applicationId: string;
  talentProfileId: string;
  talentUserId: string;
  producerProfileId: string;
  producerUserId: string;
}

async function seedThread(
  prisma: PrismaClient,
  rng: Rng,
  now: Date,
  ctx: ThreadContext,
): Promise<void> {
  const createdAt = rng.pastDate(now, 1, 45);
  const messageCount = rng.int(2, 5);
  const lastMessageAt = rng.pastDate(now, 0, 10);

  const thread = await prisma.thread.create({
    data: {
      applicationId: ctx.applicationId,
      talentId: ctx.talentProfileId,
      producerId: ctx.producerProfileId,
      talentLastReadAt: rng.bool(0.7) ? lastMessageAt : null,
      producerLastReadAt: rng.bool(0.8) ? lastMessageAt : null,
      closedAt: rng.bool(0.15) ? rng.pastDate(now, 0, 5) : null,
      conversationStatus: rng.pick([
        "PENDING",
        "CONFIRMED",
        "CONFIRMED",
        "ARCHIVED",
      ] as const),
      lastMessageAt,
      createdAt,
    },
  });

  for (let m = 0; m < messageCount; m++) {
    const fromProducer = m % 2 === 0;
    await prisma.message.create({
      data: {
        threadId: thread.id,
        fromId: fromProducer ? ctx.producerUserId : ctx.talentUserId,
        toId: fromProducer ? ctx.talentUserId : ctx.producerUserId,
        kind: "USER",
        body: MESSAGE_BODIES[m % MESSAGE_BODIES.length]!,
        flagged: false,
        systemEventType: null,
        bookingId: null,
        createdAt: new Date(createdAt.getTime() + m * 3_600_000),
      },
    });
  }
}

interface BookingContext {
  applicationId: string;
  roleId: string;
  talentProfileId: string;
  producerProfileId: string;
}

interface SeededBooking {
  id: string;
  talentProfileId: string;
  producerProfileId: string;
  completed: boolean;
}

async function seedBooking(
  prisma: PrismaClient,
  rng: Rng,
  now: Date,
  ctx: BookingContext,
): Promise<SeededBooking | null> {
  // Weighted toward COMPLETED: a finished shoot is what produces ratings and
  // paid-on-time history, which is most of what a person page is judged on.
  const status = rng.pick([
    "ISSUED",
    "ACCEPTED",
    "ACCEPTED",
    "COMPLETED",
    "COMPLETED",
    "COMPLETED",
    "COMPLETED",
    "DECLINED",
    "CANCELLED",
  ] as const);
  const issuedAt = rng.pastDate(now, 5, 90);
  const accepted = status === "ACCEPTED" || status === "COMPLETED";
  const completed = status === "COMPLETED";
  const paid = rng.bool(0.7);

  const booking = await prisma.booking.create({
    data: {
      applicationId: ctx.applicationId,
      roleId: ctx.roleId,
      talentId: ctx.talentProfileId,
      producerId: ctx.producerProfileId,
      status,
      agreedPayStatus: paid
        ? "PAID"
        : rng.pick(["UNPAID", "DEFERRED", "BARTER"] as const),
      agreedPayAmountEgp: paid ? rng.int(2, 30) * 2500 : null,
      note: "التصوير في الموقع المتفق عليه، الحضور قبل الميعاد بنص ساعة.",
      cancellationReason:
        status === "CANCELLED" ? "تأجيل التصوير لأسباب إنتاجية." : null,
      // The producer's own cancel (with a reason), as the API records it.
      cancelReasonCode: status === "CANCELLED" ? "PRODUCER" : null,
      declineReason:
        status === "DECLINED" ? "ارتباط بتصوير آخر في نفس التواريخ." : null,
      issuedAt,
      acceptedAt: accepted ? new Date(issuedAt.getTime() + 86_400_000) : null,
      declinedAt:
        status === "DECLINED"
          ? new Date(issuedAt.getTime() + 43_200_000)
          : null,
      cancelledAt:
        status === "CANCELLED"
          ? new Date(issuedAt.getTime() + 172_800_000)
          : null,
      completedAt: completed
        ? new Date(issuedAt.getTime() + 604_800_000)
        : null,
      paidOnTime: completed ? paid : null,
      paidOnTimeAt:
        completed && paid ? new Date(issuedAt.getTime() + 691_200_000) : null,
      shootReminderSentAt: accepted
        ? new Date(issuedAt.getTime() + 259_200_000)
        : null,
      shootDayNotifiedAt: completed
        ? new Date(issuedAt.getTime() + 604_800_000)
        : null,
      ratingReminderSentAt: completed
        ? new Date(issuedAt.getTime() + 608_400_000)
        : null,
    },
  });

  return {
    id: booking.id,
    talentProfileId: ctx.talentProfileId,
    producerProfileId: ctx.producerProfileId,
    completed,
  };
}

/** Only completed bookings can be rated — both directions, at most one each. */
async function seedRatings(
  prisma: PrismaClient,
  rng: Rng,
  now: Date,
  booking: SeededBooking,
  tally: Map<string, { sum: number; count: number; recommends: number }>,
): Promise<void> {
  if (!booking.completed) return;

  const record = (key: string, score: number) => {
    const current = tally.get(key) ?? { sum: 0, count: 0, recommends: 0 };
    current.sum += score;
    current.count += 1;
    if (score >= 4) current.recommends += 1;
    tally.set(key, current);
  };

  if (rng.bool(0.85)) {
    const score = rng.int(3, 5);
    await prisma.rating.create({
      data: {
        bookingId: booking.id,
        direction: "PRODUCER_RATES_TALENT",
        talentId: booking.talentProfileId,
        producerId: booking.producerProfileId,
        score,
        comment: rng.pick(RATING_COMMENTS_FOR_TALENT),
        flagged: false,
        createdAt: rng.pastDate(now, 1, 30),
      },
    });
    record(`talent:${booking.talentProfileId}`, score);
  }

  if (rng.bool(0.7)) {
    const score = rng.int(2, 5);
    await prisma.rating.create({
      data: {
        bookingId: booking.id,
        direction: "TALENT_RATES_PRODUCER",
        talentId: booking.talentProfileId,
        producerId: booking.producerProfileId,
        score,
        comment: rng.pick(RATING_COMMENTS_FOR_PRODUCER),
        flagged: score <= 2,
        createdAt: rng.pastDate(now, 1, 30),
      },
    });
    record(`producer:${booking.producerProfileId}`, score);
  }
}

/**
 * ratingAvg/ratingCount are denormalized columns the app maintains on write.
 * The seed writes rows directly, so it has to reconcile them itself or every
 * profile shows a rating of 0 next to four visible reviews.
 */
async function applyRatingAggregates(
  prisma: PrismaClient,
  tally: Map<string, { sum: number; count: number; recommends: number }>,
): Promise<void> {
  for (const [key, value] of tally) {
    const [kind, id] = key.split(":") as ["talent" | "producer", string];
    const avg = Number((value.sum / value.count).toFixed(2));
    // Q4: same rule as rating.repository — no recommend % below the minimum
    // sample, so a seeded talent never shows "100% recommended" off two votes.
    const recommendPct =
      value.count >= RATING_RECOMMEND_MIN_COUNT
        ? Math.round((value.recommends / value.count) * 100)
        : null;
    if (kind === "talent") {
      await prisma.talentProfile.update({
        where: { id },
        data: {
          ratingAvg: avg,
          ratingCount: value.count,
          ratingRecommendPct: recommendPct,
        },
      });
    } else {
      await prisma.producerProfile.update({
        where: { id },
        data: { ratingAvg: avg, ratingCount: value.count },
      });
    }
  }
}

interface TapeContext {
  applicationId: string;
  talentProfileId: string;
  producerProfileId: string;
}

async function seedTapeRequest(
  prisma: PrismaClient,
  rng: Rng,
  now: Date,
  ctx: TapeContext,
): Promise<void> {
  const status = rng.pick([
    "REQUESTED",
    "SUBMITTED",
    "SUBMITTED",
    "DECLINED",
    "CANCELLED",
  ] as const);
  const createdAt = rng.pastDate(now, 2, 40);
  const submitted = status === "SUBMITTED";

  await prisma.tapeRequest.create({
    data: {
      applicationId: ctx.applicationId,
      talentId: ctx.talentProfileId,
      producerId: ctx.producerProfileId,
      instructions: rng.pick(TAPE_INSTRUCTIONS),
      sides: rng.pick(TAPE_SIDES),
      dueAt: rng.futureDate(now, 2, 20),
      status,
      tapeLimitSec: rng.pick([45, 60, 90]),
      slateSnapshot: {
        name: "اسم المتقدم",
        heightCm: rng.int(155, 190),
        age: rng.int(19, 45),
        city: rng.pick(PLACES).city,
        verifiedCount: rng.int(0, 5),
        credits: rng.int(0, 12),
      },
      // Tapes are streamed through signed URLs minted per read, so only the
      // KEY is stored — never a durable URL.
      videoKey: submitted
        ? `talent/${ctx.talentProfileId}/tape/${ctx.applicationId}.mp4`
        : null,
      thumbKey: submitted
        ? `talent/${ctx.talentProfileId}/thumb/tape-${ctx.applicationId}.jpg`
        : null,
      durationMs: submitted ? rng.int(20, 60) * 1000 : null,
      declineReason:
        status === "DECLINED" ? "مرتبط بتصوير في نفس التوقيت." : null,
      createdAt,
      submittedAt: submitted
        ? new Date(createdAt.getTime() + 86_400_000)
        : null,
      declinedAt:
        status === "DECLINED"
          ? new Date(createdAt.getTime() + 43_200_000)
          : null,
      cancelledAt:
        status === "CANCELLED"
          ? new Date(createdAt.getTime() + 172_800_000)
          : null,
      expiredAt: null,
      watchedAt:
        submitted && rng.bool(0.5)
          ? new Date(createdAt.getTime() + 172_800_000)
          : null,
    },
  });
}

// =============================================================================
// Trust & safety: verifications and reports — the two admin queues
// =============================================================================

export async function seedVerifications(
  prisma: PrismaClient,
  media: MediaFactory,
  talents: readonly SeededTalent[],
  producers: readonly SeededProducer[],
  now: Date,
): Promise<void> {
  const rng = new Rng(0x7a1e_0005);
  const subjects = [
    ...talents
      .filter((t) => !t.isDeleted)
      .map((t) => ({ userId: t.userId, label: t.displayName })),
    ...producers.map((p) => ({ userId: p.userId, label: p.companyName })),
  ];

  for (const subject of rng.sample(subjects, 22)) {
    const kind = rng.pick(VERIFICATION_KINDS);
    const status = rng.pick([
      "PENDING",
      "PENDING",
      "PENDING",
      "APPROVED",
      "APPROVED",
      "REJECTED",
      "EXPIRED",
    ] as const);
    const createdAt = rng.pastDate(now, 1, 200);
    const decided = status !== "PENDING";
    // Decided verifications have their scans destroyed by the retention
    // sweep — that state has its own screen, so seed some of it.
    const scansDestroyed = decided && rng.bool(0.5);
    const twoSided = kind === "NATIONAL_ID";

    const frontKey = `private/identity/${subject.userId}/front.jpg`;
    const backKey = `private/identity/${subject.userId}/back.jpg`;
    if (!scansDestroyed) {
      media.photo({
        ownerId: subject.userId,
        segment: "identity",
        name: "front",
        glyph: "ID",
        title: subject.label,
        subtitle: `${kind} · front`,
        paletteIndex: 2,
        keyOverride: frontKey,
      });
      if (twoSided) {
        media.photo({
          ownerId: subject.userId,
          segment: "identity",
          name: "back",
          glyph: "ID",
          title: subject.label,
          subtitle: `${kind} · back`,
          paletteIndex: 4,
          keyOverride: backKey,
        });
      }
    }

    await prisma.verification.create({
      data: {
        userId: subject.userId,
        kind,
        documentUrl: null,
        documentKey: scansDestroyed ? null : frontKey,
        backKey: scansDestroyed || !twoSided ? null : backKey,
        documentDeletedAt: scansDestroyed ? rng.pastDate(now, 0, 20) : null,
        referenceNumber: String(
          rng.int(10_000_000_000_000, 99_999_999_999_999),
        ),
        note: "تم الرفع من التطبيق، الصورة واضحة والبيانات مطابقة.",
        status,
        rejectionReason:
          status === "REJECTED" ? rng.pick(REJECTION_REASONS) : null,
        reviewedAt: decided ? rng.pastDate(now, 0, 60) : null,
        reviewedBy: decided ? "seed-admin" : null,
        expiresAt: status === "APPROVED" ? rng.futureDate(now, 200, 800) : null,
        createdAt,
      },
    });
  }

  await seedProducerBusinessVerifications(prisma, media, producers, now);
}

/**
 * Round 4 set 2: one producer business-verification case per state the admin
 * queue shows. Producers 0 and 1 are unverified, 2 and 3 verified (see
 * seedRichProducers). No rng draw, so the rows above stay where they were.
 *
 *   0  PENDING   registry, tax card (with number) and both sides of the
 *                representative's ID, all waiting for review
 *   1  REJECTED  registry approved, tax card and representative's ID
 *                rejected (only the ID's rejection makes the case REJECTED)
 *   2  APPROVED  the ID with the optional registry and tax card
 *   3  APPROVED  the same plus an optional business licence
 * Since 2026-12-17 only the representative's ID is required; the registry,
 * tax card and licence are optional.
 */
async function seedProducerBusinessVerifications(
  prisma: PrismaClient,
  media: MediaFactory,
  producers: readonly SeededProducer[],
  now: Date,
): Promise<void> {
  type Doc = {
    kind: string;
    status: "PENDING" | "APPROVED" | "REJECTED";
    taxIdNumber?: string;
    backSide?: boolean;
  };
  const cases: readonly (readonly Doc[])[] = [
    [
      { kind: "COMMERCIAL_REGISTRY", status: "PENDING" },
      { kind: "TAX_ID", status: "PENDING", taxIdNumber: "200345678" },
      { kind: "REPRESENTATIVE_ID", status: "PENDING", backSide: true },
    ],
    [
      { kind: "COMMERCIAL_REGISTRY", status: "APPROVED" },
      { kind: "TAX_ID", status: "REJECTED", taxIdNumber: "311456789" },
      { kind: "REPRESENTATIVE_ID", status: "REJECTED", backSide: true },
    ],
    [
      { kind: "COMMERCIAL_REGISTRY", status: "APPROVED" },
      { kind: "TAX_ID", status: "APPROVED", taxIdNumber: "422567890" },
      { kind: "REPRESENTATIVE_ID", status: "APPROVED", backSide: true },
    ],
    [
      { kind: "COMMERCIAL_REGISTRY", status: "APPROVED" },
      { kind: "TAX_ID", status: "APPROVED", taxIdNumber: "533678901" },
      { kind: "REPRESENTATIVE_ID", status: "APPROVED", backSide: true },
      { kind: "BUSINESS_LICENSE", status: "APPROVED" },
    ],
  ];

  for (const [index, docs] of cases.entries()) {
    const producer = producers[index];
    if (!producer) continue;
    const profile = await prisma.producerProfile.findUniqueOrThrow({
      where: { id: producer.producerProfileId },
      select: { verifiedAt: true, verificationExpiresAt: true },
    });
    // Filed the day before the approval (or a week before now while waiting).
    const filedAt = new Date(
      (profile.verifiedAt ?? now).getTime() -
        (profile.verifiedAt ? 1 : 7) * 86_400_000,
    );

    for (const doc of docs) {
      const decided = doc.status !== "PENDING";
      const frontKey = `private/identity/${producer.userId}/${doc.kind.toLowerCase()}-front.jpg`;
      const backKey = `private/identity/${producer.userId}/${doc.kind.toLowerCase()}-back.jpg`;
      // Decided rows have had their scans destroyed by the retention sweep.
      if (!decided) {
        media.photo({
          ownerId: producer.userId,
          segment: "identity",
          name: `${doc.kind.toLowerCase()}-front`,
          glyph: "ID",
          title: producer.companyName,
          subtitle: `${doc.kind} · front`,
          paletteIndex: 2,
          keyOverride: frontKey,
        });
        if (doc.backSide) {
          media.photo({
            ownerId: producer.userId,
            segment: "identity",
            name: `${doc.kind.toLowerCase()}-back`,
            glyph: "ID",
            title: producer.companyName,
            subtitle: `${doc.kind} · back`,
            paletteIndex: 4,
            keyOverride: backKey,
          });
        }
      }
      const reviewedAt = decided
        ? (profile.verifiedAt ?? new Date(now.getTime() - 86_400_000))
        : null;
      await prisma.verification.create({
        data: {
          userId: producer.userId,
          kind: doc.kind,
          documentKey: decided ? null : frontKey,
          backKey: decided || !doc.backSide ? null : backKey,
          documentDeletedAt: reviewedAt,
          taxIdNumber: doc.taxIdNumber ?? null,
          status: doc.status,
          rejectionReason:
            doc.status === "REJECTED" ? REJECTION_REASONS[0]! : null,
          reviewedAt,
          reviewedBy: decided ? "seed-admin" : null,
          // The required ID carries the approval's end; optional documents
          // never move it, so they carry none.
          expiresAt:
            doc.status === "APPROVED" && doc.kind === "REPRESENTATIVE_ID"
              ? profile.verificationExpiresAt
              : null,
          createdAt: filedAt,
        },
      });
    }
  }
}

export async function seedReports(
  prisma: PrismaClient,
  talents: readonly SeededTalent[],
  producers: readonly SeededProducer[],
  projects: readonly SeededProject[],
  now: Date,
): Promise<void> {
  const rng = new Rng(0x7a1e_0006);
  const reporters = talents.filter((t) => !t.isDeleted);

  const subjectPool: { subjectType: string; subjectId: string }[] = [
    ...talents.slice(0, 12).map((t) => ({
      subjectType: "TALENT_PROFILE",
      subjectId: t.talentProfileId,
    })),
    ...producers.map((p) => ({
      subjectType: "PRODUCER_PROFILE",
      subjectId: p.producerProfileId,
    })),
    ...projects.map((p) => ({ subjectType: "PROJECT", subjectId: p.id })),
  ];

  for (let i = 0; i < 18; i++) {
    const subject = rng.pick(subjectPool);
    const reporter = rng.pick(reporters);
    const status = rng.pick([
      "OPEN",
      "OPEN",
      "OPEN",
      "REVIEWING",
      "RESOLVED",
      "DISMISSED",
    ] as const);
    const resolved = status === "RESOLVED" || status === "DISMISSED";
    const priority = rng.pick(["NORMAL", "NORMAL", "HIGH", "URGENT"] as const);

    await prisma.report.create({
      data: {
        reporterId: reporter.userId,
        subjectType: subject.subjectType as never,
        subjectId: subject.subjectId,
        reason: rng.pick(REPORT_REASONS) as never,
        notes: rng.pick(REPORT_NOTES),
        flagged: priority === "URGENT",
        status,
        priority,
        resolvedAt: resolved ? rng.pastDate(now, 0, 25) : null,
        resolvedBy: null,
        resolutionNote: resolved
          ? status === "RESOLVED"
            ? "تم إنذار الحساب وحذف المحتوى المخالف."
            : "لا يوجد مخالفة بعد المراجعة."
          : null,
        createdAt: rng.pastDate(now, 0, 60),
      },
    });
  }
}

export async function seedNotifications(
  prisma: PrismaClient,
  talents: readonly SeededTalent[],
  now: Date,
): Promise<void> {
  const rng = new Rng(0x7a1e_0007);
  const types = [
    {
      type: "APPLICATION_SHORTLISTED",
      title: "تم ترشيحك",
      body: "المنتج رشحك لدور في مشروع منشور.",
    },
    {
      type: "BOOKING_ISSUED",
      title: "عرض حجز جديد",
      body: "وصلك عرض حجز، راجع التفاصيل ووافق.",
    },
    {
      type: "MESSAGE_RECEIVED",
      title: "رسالة جديدة",
      body: "عندك رسالة جديدة من المنتج.",
    },
    {
      type: "TAPE_REQUESTED",
      title: "مطلوب سيلف تيب",
      body: "المنتج طلب منك تيب للدور.",
    },
    {
      type: "VERIFICATION_APPROVED",
      title: "تم توثيق حسابك",
      body: "تمت الموافقة على مستند الهوية.",
    },
  ] as const;

  for (const talent of talents.filter((t) => !t.isDeleted)) {
    for (const notification of rng.sample(types, rng.int(1, 3))) {
      const createdAt = rng.pastDate(now, 0, 20);
      await prisma.notification.create({
        data: {
          userId: talent.userId,
          type: notification.type as never,
          title: notification.title,
          body: notification.body,
          subjectType: "application",
          subjectId: talent.talentProfileId,
          actionRoute: "/applications",
          priority: rng.pick(["INSTANT", "STANDARD", "SILENT"] as const),
          readAt: rng.bool(0.5)
            ? new Date(createdAt.getTime() + 3_600_000)
            : null,
          createdAt,
        },
      });
    }
  }
}

/**
 * Q4: the flag the first-project approval flips must agree with the data.
 * A producer with a PUBLISHED or CLOSED project went through `approve`, so
 * they can search talent; the seed used to leave `canSearchTalent` at
 * `verified`, which QA read as a broken gate.
 */
export async function reconcileSearchApproval(
  prisma: PrismaClient,
  now: Date,
): Promise<number> {
  const approved = await prisma.project.findMany({
    where: { status: { in: ["PUBLISHED", "CLOSED"] }, deletedAt: null },
    select: { producerId: true },
    distinct: ["producerId"],
  });
  if (approved.length === 0) return 0;
  const { count } = await prisma.producerProfile.updateMany({
    where: {
      id: { in: approved.map((p) => p.producerId) },
      canSearchTalent: false,
    },
    data: { canSearchTalent: true, firstProjectApprovedAt: now },
  });
  return count;
}
