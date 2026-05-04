/**
 * Dev-only fixtures. Guarded by NODE_ENV !== 'production'.
 * Run via `pnpm db:seed`.
 *
 * Two cohorts:
 *   1. Bulk fixtures — 10 producers + 50 talents, distinct deterministic
 *      phone numbers, used for list/scroll/empty-state shape testing.
 *   2. E2E test accounts — named producers, talents, and pre-built sample
 *      projects in every ProjectStatus the UI needs to render.
 *      Phones documented in the constants below; OTP is `000000` in dev
 *      (set OTP_DEV_FIXED_CODE=000000 in .env).
 */
import type { PrismaClient } from '@prisma/client';

// =============================================================================
// E2E test accounts — phones stored in E.164 since that's what the OTP
// verify flow normalizes to before lookup. Sign in by typing the local-format
// digits in the UI (e.g. "01000000001"); the +20 prefix is added by the
// app's mobile number widget.
// =============================================================================

export const E2E_ACCOUNTS = {
  PRODUCER_VERIFIED: '+201000000001',
  PRODUCER_UNVERIFIED: '+201000000002',
  TALENT_PRIMARY: '+201000000010',
  TALENT_SECONDARY: '+201000000011',
} as const;

const DEV_TALENT_COUNT = 50;
const DEV_PRODUCER_COUNT = 10;

/**
 * Generate a unique 11-char Egyptian phone for the bulk-fixture cohort.
 * Format: `0101` + 7-digit zero-padded index, so phones are guaranteed
 * distinct across the [0, 9_999_999] index range. Range chosen to never
 * collide with the E2E_ACCOUNTS phones above (those use the `01000000*`
 * prefix; bulk uses `0101*`).
 */
function bulkDevPhone(i: number): string {
  // E.164 format — matches what OTP verify normalizes to. Distinct in
  // [0, 9_999_999] index range; collides with no E2E_ACCOUNTS phone.
  return '+2010' + (10_000_000 + i).toString().padStart(8, '0');
}

export async function seedDevFixtures(prisma: PrismaClient): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Dev fixtures cannot be seeded in production');
  }

  // ---------------------------------------------------------------------------
  // Bulk producers (10) + talents (50). Existence used by list/dashboard tests.
  // ---------------------------------------------------------------------------
  for (let i = 0; i < DEV_PRODUCER_COUNT; i++) {
    await prisma.user.upsert({
      where: { phone: bulkDevPhone(i) },
      update: {},
      create: {
        phone: bulkDevPhone(i),
        role: 'PRODUCER',
        locale: 'ar',
        producerProfile: {
          create: {
            companyName: `Studio ${i + 1}`,
            companyType: 'studio',
            city: 'Cairo',
            governorate: 'Cairo',
          },
        },
      },
    });
  }

  for (let i = 0; i < DEV_TALENT_COUNT; i++) {
    const phone = bulkDevPhone(DEV_PRODUCER_COUNT + i);
    await prisma.user.upsert({
      where: { phone },
      update: {},
      create: {
        phone,
        role: 'TALENT',
        locale: 'ar',
        talentProfile: {
          create: {
            displayName: `Talent ${i + 1}`,
            gender: i % 2 === 0 ? 'FEMALE' : 'MALE',
            dob: new Date(1995, 0, 1),
            city: 'Cairo',
            governorate: 'Cairo',
            categories: ['ACTOR'],
            languages: ['ar'],
            dialects: ['EGYPTIAN'],
            skills: [],
            completeness: 70,
          },
        },
      },
    });
  }

  // ---------------------------------------------------------------------------
  // E2E named accounts — guaranteed-stable phones for scripted + manual QA.
  // ---------------------------------------------------------------------------
  await seedVerifiedProducer(prisma);
  await seedUnverifiedProducer(prisma);
  await seedTalents(prisma);
}

// =============================================================================
// E2E account builders
// =============================================================================

async function seedVerifiedProducer(prisma: PrismaClient): Promise<void> {
  const user = await prisma.user.upsert({
    where: { phone: E2E_ACCOUNTS.PRODUCER_VERIFIED },
    update: {},
    create: {
      phone: E2E_ACCOUNTS.PRODUCER_VERIFIED,
      role: 'PRODUCER',
      locale: 'ar',
      producerProfile: {
        create: {
          companyName: 'استوديو الاختبار',
          companyType: 'studio',
          city: 'Cairo',
          governorate: 'Cairo',
          verified: true,
          canSearchTalent: true,
        },
      },
    },
    include: { producerProfile: true },
  });
  if (!user.producerProfile) return;
  await seedSampleProjects(prisma, user.producerProfile.id);
}

async function seedUnverifiedProducer(prisma: PrismaClient): Promise<void> {
  await prisma.user.upsert({
    where: { phone: E2E_ACCOUNTS.PRODUCER_UNVERIFIED },
    update: {},
    create: {
      phone: E2E_ACCOUNTS.PRODUCER_UNVERIFIED,
      role: 'PRODUCER',
      locale: 'ar',
      producerProfile: {
        create: {
          companyName: 'منتج جديد',
          companyType: 'freelance',
          city: 'Giza',
          governorate: 'Giza',
        },
      },
    },
  });
}

async function seedTalents(prisma: PrismaClient): Promise<void> {
  await prisma.user.upsert({
    where: { phone: E2E_ACCOUNTS.TALENT_PRIMARY },
    update: {},
    create: {
      phone: E2E_ACCOUNTS.TALENT_PRIMARY,
      role: 'TALENT',
      locale: 'ar',
      talentProfile: {
        create: {
          displayName: 'سارة الاختبار',
          gender: 'FEMALE',
          dob: new Date(1995, 5, 12),
          city: 'Cairo',
          governorate: 'Cairo',
          categories: ['ACTOR', 'PRESENTER'],
          languages: ['ar', 'en'],
          dialects: ['EGYPTIAN', 'MSA'],
          skills: ['horseback riding', 'martial arts'],
          completeness: 95,
        },
      },
    },
  });

  await prisma.user.upsert({
    where: { phone: E2E_ACCOUNTS.TALENT_SECONDARY },
    update: {},
    create: {
      phone: E2E_ACCOUNTS.TALENT_SECONDARY,
      role: 'TALENT',
      locale: 'ar',
      talentProfile: {
        create: {
          displayName: 'محمد الاختبار',
          gender: 'MALE',
          dob: new Date(1992, 3, 7),
          city: 'Alexandria',
          governorate: 'Alexandria',
          categories: ['ACTOR', 'DANCER'],
          languages: ['ar'],
          dialects: ['EGYPTIAN'],
          skills: ['stunts'],
          completeness: 80,
        },
      },
    },
  });
}

// =============================================================================
// Sample projects — covers every ProjectStatus the UI renders.
// Idempotent via deterministic title; we wipe + re-create on each run so role
// counts stay predictable. (Using upsert here would compound on each seed run.)
// =============================================================================

async function seedSampleProjects(prisma: PrismaClient, producerId: string): Promise<void> {
  // Delete any existing E2E projects for this producer first so the dataset
  // stays predictable across reseeds. We tag them with a known title prefix.
  const E2E_TAG_PREFIX = '[E2E]';
  await prisma.project.deleteMany({
    where: { producerId, titleAr: { startsWith: E2E_TAG_PREFIX } },
  });

  // ── DRAFT, no roles — the empty-state path ────────────────────────────────
  await prisma.project.create({
    data: {
      producerId,
      titleAr: `${E2E_TAG_PREFIX} مسلسل بدون أدوار`,
      titleEn: `${E2E_TAG_PREFIX} Empty draft series`,
      type: 'TV',
      descriptionAr:
        'مشروع تجريبي للاختبار: مسلسل تليفزيوني درامي قصير بدون أي أدوار مضافة بعد.',
      city: 'Cairo',
      governorate: 'Cairo',
      status: 'DRAFT',
      rolesFrozen: false,
    },
  });

  // ── DRAFT with 2 roles — the wizard step 3 happy path ─────────────────────
  await prisma.project.create({
    data: {
      producerId,
      titleAr: `${E2E_TAG_PREFIX} مسلسل رمضان ٢٠٢٧`,
      titleEn: `${E2E_TAG_PREFIX} Ramadan Series 2027`,
      type: 'TV',
      descriptionAr:
        'مسلسل تجريبي للاختبار، تصوير القاهرة والإسكندرية، يحتاج بطل وكومبارس.',
      shootStart: new Date('2027-04-01T00:00:00Z'),
      shootEnd: new Date('2027-04-30T00:00:00Z'),
      city: 'Cairo',
      governorate: 'Cairo',
      status: 'DRAFT',
      rolesFrozen: false,
      roles: {
        create: [
          {
            titleAr: 'بطل',
            titleEn: 'Lead',
            headcount: 1,
            gender: 'MALE',
            ageMin: 28,
            ageMax: 38,
            category: 'ACTOR',
            requiredSkills: ['horseback riding'],
            dialects: ['EGYPTIAN'],
            payStatus: 'PAID',
            payAmountEgp: 80000,
            descriptionAr: 'دور بطل القصة، يحتاج خبرة سابقة في الأدوار الرئيسية.',
          },
          {
            titleAr: 'كومبارس',
            headcount: 20,
            category: 'EXTRA',
            requiredSkills: [],
            dialects: ['EGYPTIAN'],
            payStatus: 'UNPAID',
            descriptionAr:
              'كومبارس لمشاهد السوق، الالتزام بمواعيد التصوير ضروري.',
          },
        ],
      },
    },
  });

  // ── PUBLISHED — read view should NOT show DRAFT re-entry CTAs ─────────────
  await prisma.project.create({
    data: {
      producerId,
      titleAr: `${E2E_TAG_PREFIX} إعلان قهوة`,
      titleEn: `${E2E_TAG_PREFIX} Coffee Commercial`,
      type: 'COMMERCIAL',
      descriptionAr: 'إعلان تجاري قصير لقهوة محلية، تصوير يوم واحد.',
      shootStart: new Date('2027-05-15T00:00:00Z'),
      shootEnd: new Date('2027-05-15T00:00:00Z'),
      city: 'Cairo',
      governorate: 'Cairo',
      status: 'PUBLISHED',
      rolesFrozen: true,
      moderatedAt: new Date(),
      roles: {
        create: [
          {
            titleAr: 'وجه الإعلان',
            headcount: 1,
            gender: 'FEMALE',
            ageMin: 25,
            ageMax: 32,
            category: 'MODEL',
            requiredSkills: [],
            dialects: ['EGYPTIAN'],
            payStatus: 'PAID',
            payAmountEgp: 25000,
            descriptionAr: 'وجه أنثى للظهور الرئيسي في الإعلان.',
          },
        ],
      },
    },
  });

  // ── REJECTED — exercises the rejection banner on the read view ────────────
  await prisma.project.create({
    data: {
      producerId,
      titleAr: `${E2E_TAG_PREFIX} فيلم تجريبي مرفوض`,
      titleEn: `${E2E_TAG_PREFIX} Rejected pilot film`,
      type: 'FILM',
      descriptionAr:
        'فيلم تجريبي تم رفضه لاختبار عرض سبب الرفض في واجهة المنتج.',
      city: 'Giza',
      governorate: 'Giza',
      status: 'REJECTED',
      rolesFrozen: false,
      moderatedAt: new Date(),
      rejectionReason: 'الوصف ينقصه تفاصيل عن جدول التصوير ونوع الإنتاج.',
    },
  });

  // ── CLOSED — terminal status display ──────────────────────────────────────
  await prisma.project.create({
    data: {
      producerId,
      titleAr: `${E2E_TAG_PREFIX} حملة سوشيال منتهية`,
      titleEn: `${E2E_TAG_PREFIX} Closed social campaign`,
      type: 'SOCIAL',
      descriptionAr:
        'حملة سوشيال ميديا اكتملت ودخلت حالة الإغلاق، لإختبار العرض.',
      city: 'Cairo',
      governorate: 'Cairo',
      status: 'CLOSED',
      rolesFrozen: true,
      moderatedAt: new Date(),
    },
  });
}
