/**
 * Dev-only fixtures. Guarded by NODE_ENV !== 'production'.
 * Run via `pnpm db:seed`.
 *
 * Two cohorts:
 *   1. Rich fixtures (prisma/seed/rich/) — 10 production companies and 50
 *      talents on `+20101…`, with complete profiles, real gallery files and
 *      the whole interaction graph (projects, applications, bookings,
 *      ratings, conversations, tapes, verifications, reports).
 *   2. E2E test accounts — named producers, talents, one admin, and
 *      pre-built sample projects in every ProjectStatus the UI renders.
 *      Sign-in emails documented in E2E_EMAILS below; the code is `000000`
 *      in dev (set OTP_DEV_FIXED_CODE=000000 in .env).
 */
import type { PrismaClient } from "@prisma/client";

import { hashPassword } from "../../src/modules/admin/auth/password";

import { seedE2eGalleries, seedRichFixtures } from "./rich";

// =============================================================================
// E2E test accounts — phones stored in E.164 since that's what the OTP
// verify flow normalizes to before lookup. Sign in by typing the local-format
// digits in the UI (e.g. "01000000001"); the +20 prefix is added by the
// app's mobile number widget.
// =============================================================================

// Sign-in addresses for the named accounts (email + code since 2026-11-02;
// the dev code is still 000000 via OTP_DEV_FIXED_CODE). Phones stay on the
// rows as contact details.
export const E2E_EMAILS = {
  PRODUCER_VERIFIED: "studio@demo.on-set.app",
  PRODUCER_UNVERIFIED: "newproducer@demo.on-set.app",
  TALENT_PRIMARY: "sara@demo.on-set.app",
  TALENT_SECONDARY: "mohamed@demo.on-set.app",
} as const;

export const E2E_ACCOUNTS = {
  PRODUCER_VERIFIED: "+201000000001",
  PRODUCER_UNVERIFIED: "+201000000002",
  TALENT_PRIMARY: "+201000000010",
  TALENT_SECONDARY: "+201000000011",
  ADMIN: "+201000000099",
  // Q1.10 (QA A-04): never a single admin — one stray call locked the only
  // one out. Production gets two through `pnpm admin:create` at cut-over.
  ADMIN_SECOND: "+201000000098",
} as const;

// The dev admin signs in to the back-office (ecc-admin) with this email and
// the password in SEED_ADMIN_PASSWORD. Same discipline as OTP_DEV_FIXED_CODE:
// an explicit env var, never a literal in the repo — a NODE_ENV slip alone
// must not resurrect a known admin login. Production admins are created with
// `pnpm admin:create`.
export const E2E_ADMIN_EMAIL = "admin@onset.dev";
export const E2E_ADMIN_SECOND_EMAIL = "ops@onset.dev";
export const SEED_ADMIN_PASSWORD_ENV = "SEED_ADMIN_PASSWORD";

// Seeded sign-in addresses count as proven (trust ladder slot 1).
const SEED_EMAIL_VERIFIED_AT = new Date("2026-11-02T00:00:00Z");

export async function seedDevFixtures(prisma: PrismaClient): Promise<void> {
  if (process.env.NODE_ENV === "production") {
    throw new Error("Dev fixtures cannot be seeded in production");
  }

  // ---------------------------------------------------------------------------
  // Bulk cohort — 10 production companies + 50 talents with complete profiles,
  // galleries and a full interaction graph. See prisma/seed/rich/.
  // ---------------------------------------------------------------------------
  await seedRichFixtures(prisma);

  // ---------------------------------------------------------------------------
  // E2E named accounts — guaranteed-stable phones for scripted + manual QA.
  // ---------------------------------------------------------------------------
  await seedVerifiedProducer(prisma);
  await seedUnverifiedProducer(prisma);
  await seedTalents(prisma);
  await seedAdmin(prisma);

  // The named talents are upserted, so their galleries are rebuilt here rather
  // than inside the rich cohort's wipe-and-recreate pass.
  await seedE2eGalleries(prisma, [
    E2E_ACCOUNTS.TALENT_PRIMARY,
    E2E_ACCOUNTS.TALENT_SECONDARY,
  ]);
}

// =============================================================================
// E2E account builders
// =============================================================================

async function seedVerifiedProducer(prisma: PrismaClient): Promise<void> {
  // Round 4 set 2: verified = the representative's ID approved (required
  // since 2026-12-17; the registry and tax card are optional and on file
  // too), for 12 months from the seed run (so the badge is live whenever it
  // is seeded).
  const verifiedAt = new Date();
  const verificationExpiresAt = new Date(verifiedAt);
  verificationExpiresAt.setUTCFullYear(verifiedAt.getUTCFullYear() + 1);
  const filedAt = new Date(verifiedAt.getTime() - 86_400_000);
  const approvedDoc = (kind: string, taxIdNumber: string | null = null) => ({
    kind,
    status: "APPROVED" as const,
    taxIdNumber,
    reviewedAt: verifiedAt,
    reviewedBy: "seed-admin",
    // Only the required ID carries the approval's end.
    expiresAt: kind === "REPRESENTATIVE_ID" ? verificationExpiresAt : null,
    // The retention sweep has already destroyed the scans of decided rows.
    documentDeletedAt: verifiedAt,
    createdAt: filedAt,
  });
  const user = await prisma.user.upsert({
    where: { phone: E2E_ACCOUNTS.PRODUCER_VERIFIED },
    update: {
      email: E2E_EMAILS.PRODUCER_VERIFIED,
      emailVerifiedAt: SEED_EMAIL_VERIFIED_AT,
    },
    create: {
      phone: E2E_ACCOUNTS.PRODUCER_VERIFIED,
      email: E2E_EMAILS.PRODUCER_VERIFIED,
      emailVerifiedAt: SEED_EMAIL_VERIFIED_AT,
      role: "PRODUCER",
      locale: "ar",
      producerProfile: {
        create: {
          companyName: "استوديو الاختبار",
          companyType: "studio",
          entityType: "COMPANY",
          accountGroup: "PRODUCTION_COMPANY",
          accountTypeKey: "MEDIA_PRODUCTION_HOUSE",
          city: "Cairo",
          governorate: "Cairo",
          verified: true,
          verifiedAt,
          verificationExpiresAt,
          verifiedEntityType: "COMPANY",
          canSearchTalent: true,
        },
      },
      verifications: {
        create: [
          approvedDoc("COMMERCIAL_REGISTRY"),
          approvedDoc("TAX_ID", "123456789"),
          approvedDoc("REPRESENTATIVE_ID"),
        ],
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
    update: {
      email: E2E_EMAILS.PRODUCER_UNVERIFIED,
      emailVerifiedAt: SEED_EMAIL_VERIFIED_AT,
    },
    create: {
      phone: E2E_ACCOUNTS.PRODUCER_UNVERIFIED,
      email: E2E_EMAILS.PRODUCER_UNVERIFIED,
      emailVerifiedAt: SEED_EMAIL_VERIFIED_AT,
      role: "PRODUCER",
      locale: "ar",
      producerProfile: {
        create: {
          companyName: "منتج جديد",
          companyType: "freelance",
          // Round 4 set 2: an independent professional verifies with a
          // personal ID; nothing filed yet (state NOT_SUBMITTED).
          entityType: "INDIVIDUAL",
          // Round 4 set 3: the independent group and its default type.
          accountGroup: "INDEPENDENT",
          accountTypeKey: "PRODUCER",
          city: "Giza",
          governorate: "Giza",
        },
      },
    },
  });
}

async function seedTalents(prisma: PrismaClient): Promise<void> {
  // Primary E2E talent — rich profile, completeness 95%, fits multiple
  // PUBLISHED roles so the producer's "open castings" feed has natural
  // matches for her on every search.
  await prisma.user.upsert({
    where: { phone: E2E_ACCOUNTS.TALENT_PRIMARY },
    update: {
      email: E2E_EMAILS.TALENT_PRIMARY,
      emailVerifiedAt: SEED_EMAIL_VERIFIED_AT,
    },
    create: {
      phone: E2E_ACCOUNTS.TALENT_PRIMARY,
      email: E2E_EMAILS.TALENT_PRIMARY,
      emailVerifiedAt: SEED_EMAIL_VERIFIED_AT,
      role: "TALENT",
      locale: "ar",
      talentProfile: {
        create: {
          displayName: "سارة الاختبار",
          gender: "FEMALE",
          dob: new Date(1995, 5, 12),
          city: "Cairo",
          governorate: "Cairo",
          categories: ["ACTOR", "PRESENTER", "MODEL"],
          languages: ["ar", "en", "fr"],
          dialects: ["EGYPTIAN", "MSA"],
          skills: [
            "تمثيل دراما",
            "تمثيل كوميدي",
            "ارتجال",
            "ركوب خيل",
            "فنون قتالية",
            "سباحة",
            "غناء",
            "لغة فرنسية",
            "تيمنج كوميدي",
            "تعابير وجه",
          ],
          completeness: 95,
        },
      },
    },
  });

  // Secondary E2E talent — male, Alexandria, action-leaning skill set.
  // Fits the "Mughtaez" + "Coffee ad male" + "TV adventure series" profiles.
  await prisma.user.upsert({
    where: { phone: E2E_ACCOUNTS.TALENT_SECONDARY },
    update: {
      email: E2E_EMAILS.TALENT_SECONDARY,
      emailVerifiedAt: SEED_EMAIL_VERIFIED_AT,
    },
    create: {
      phone: E2E_ACCOUNTS.TALENT_SECONDARY,
      email: E2E_EMAILS.TALENT_SECONDARY,
      emailVerifiedAt: SEED_EMAIL_VERIFIED_AT,
      role: "TALENT",
      locale: "ar",
      talentProfile: {
        create: {
          displayName: "محمد الاختبار",
          gender: "MALE",
          dob: new Date(1992, 3, 7),
          city: "Alexandria",
          governorate: "Alexandria",
          categories: ["ACTOR", "DANCER"],
          languages: ["ar", "en"],
          dialects: ["EGYPTIAN", "MSA"],
          skills: [
            "تمثيل أكشن",
            "فنون قتالية",
            "لياقة بدنية",
            "سباحة",
            "لهجة إسكندرانية",
            "قيادة موتوسيكل",
            "رقص شعبي",
            "stunts",
          ],
          completeness: 88,
        },
      },
    },
  });
}

/**
 * The moderator. Nothing in the product can create this account — signup
 * only ever mints TALENT or PRODUCER (`SelectableRole` excludes ADMIN), so
 * without a seed there is no way to reach /v1/admin/* at all, and three
 * queues sit permanently unattended: project approval (which is also what
 * moderates project cover images), identity verification, and reports.
 *
 * Dev-only by two independent guards, which is what makes a fixed-OTP
 * moderator account safe: this whole module throws if NODE_ENV is
 * 'production', and the OTP dev code is forced to `undefined` there as
 * well (config: `devFixedCode`), so even a leaked seed could not sign in.
 *
 * `roleConfirmedAt` is set here rather than left to the funnel: setRole
 * refuses ADMIN outright, so an unconfirmed admin could never confirm
 * itself and would be stuck at the role picker forever.
 *
 * No talentProfile or producerProfile — an admin is neither, and the
 * schema already expects `accountType` to be NULL for this role.
 */
async function seedAdmin(prisma: PrismaClient): Promise<void> {
  const seedPassword = process.env[SEED_ADMIN_PASSWORD_ENV];
  const passwordHash = seedPassword ? await hashPassword(seedPassword) : null;
  if (!seedPassword) {
    // eslint-disable-next-line no-console
    console.warn(
      `[seed] ${SEED_ADMIN_PASSWORD_ENV} not set — dev admin has no back-office password`,
    );
  }
  const admins = [
    {
      phone: E2E_ACCOUNTS.ADMIN,
      email: E2E_ADMIN_EMAIL,
      fullName: "مشرف الاختبار",
    },
    {
      phone: E2E_ACCOUNTS.ADMIN_SECOND,
      email: E2E_ADMIN_SECOND_EMAIL,
      fullName: "مشرف الاختبار الثاني",
    },
  ];
  for (const admin of admins) {
    await prisma.user.upsert({
      where: { phone: admin.phone },
      update: { email: admin.email, passwordHash },
      create: {
        phone: admin.phone,
        email: admin.email,
        passwordHash,
        role: "ADMIN",
        locale: "ar",
        fullName: admin.fullName,
        roleConfirmedAt: new Date(),
      },
    });
  }
}

// =============================================================================
// Sample projects — covers every ProjectStatus the UI renders.
// Idempotent via deterministic title; we wipe + re-create on each run so role
// counts stay predictable. (Using upsert here would compound on each seed run.)
// =============================================================================

async function seedSampleProjects(
  prisma: PrismaClient,
  producerId: string,
): Promise<void> {
  // Delete any existing E2E projects for this producer first so the dataset
  // stays predictable across reseeds. We tag them with a known title prefix.
  const E2E_TAG_PREFIX = "[E2E]";
  await prisma.project.deleteMany({
    where: { producerId, title: { startsWith: E2E_TAG_PREFIX } },
  });

  // ── DRAFT, no roles — the empty-state path ────────────────────────────────
  await prisma.project.create({
    data: {
      producerId,
      title: `${E2E_TAG_PREFIX} مسلسل بدون أدوار`,
      type: "TV",
      description:
        "مشروع تجريبي للاختبار: مسلسل تليفزيوني درامي قصير بدون أي أدوار مضافة بعد.",
      city: "Cairo",
      governorate: "Cairo",
      status: "DRAFT",
      rolesFrozen: false,
    },
  });

  // ── DRAFT with 2 roles — the wizard step 3 happy path ─────────────────────
  await prisma.project.create({
    data: {
      producerId,
      title: `${E2E_TAG_PREFIX} مسلسل رمضان ٢٠٢٧`,
      type: "TV",
      description:
        "مسلسل تجريبي للاختبار، تصوير القاهرة والإسكندرية، يحتاج بطل وكومبارس.",
      shootStart: new Date("2027-04-01T00:00:00Z"),
      shootEnd: new Date("2027-04-30T00:00:00Z"),
      city: "Cairo",
      governorate: "Cairo",
      status: "DRAFT",
      rolesFrozen: false,
      roles: {
        create: [
          {
            title: "بطل",
            headcount: 1,
            gender: "MALE",
            ageMin: 28,
            ageMax: 38,
            category: "ACTOR",
            categories: ["ACTOR"],
            requiredSkills: ["horseback riding"],
            dialects: ["EGYPTIAN"],
            payStatus: "PAID",
            payAmountEgp: 80000,
            description: "دور بطل القصة، يحتاج خبرة سابقة في الأدوار الرئيسية.",
          },
          {
            title: "كومبارس",
            headcount: 20,
            category: "EXTRA",
            categories: ["EXTRA"],
            requiredSkills: [],
            dialects: ["EGYPTIAN"],
            payStatus: "UNPAID",
            description:
              "كومبارس لمشاهد السوق، الالتزام بمواعيد التصوير ضروري.",
          },
        ],
      },
    },
  });

  // ── PUBLISHED #1: short commercial — single role ──────────────────────────
  await prisma.project.create({
    data: {
      producerId,
      title: `${E2E_TAG_PREFIX} إعلان قهوة`,
      type: "COMMERCIAL",
      description:
        "إعلان تجاري قصير لقهوة محلية، يوم تصوير واحد، الموقع: مقهى في الزمالك. " +
        "الموهبة المطلوبة لها مشاهد قريبة (close-up) وارتجال خفيف مع منتج " +
        "القهوة في يدها — التصوير سيتم بالطبيعة بدون استوديو.",
      shootStart: new Date("2027-05-15T00:00:00Z"),
      shootEnd: new Date("2027-05-15T00:00:00Z"),
      city: "Cairo",
      governorate: "Cairo",
      status: "PUBLISHED",
      rolesFrozen: true,
      moderatedAt: new Date(),
      roles: {
        create: [
          {
            title: "وجه الإعلان",
            headcount: 1,
            gender: "FEMALE",
            ageMin: 25,
            ageMax: 32,
            category: "MODEL",
            categories: ["MODEL"],
            requiredSkills: ["ارتجال", "تعابير وجه", "صورة close-up"],
            dialects: ["EGYPTIAN"],
            payStatus: "PAID",
            payAmountEgp: 25000,
            description:
              "وجه أنثى للظهور الرئيسي. مشاهد قصيرة بالقهوة، ارتجال بسيط مع " +
              "الكاميرا، لا حوار طويل. خبرة سابقة في إعلانات تجارية تفضّل لكن " +
              "غير ضرورية.",
          },
        ],
      },
    },
  });

  // ── PUBLISHED #2: feature film — 4 rich roles, varied skills + dialects ───
  // This is the showcase project: producers reviewing it can see the full
  // shape of a real casting call (lead + supporting + character + extras)
  // with realistic skill requirements.
  await prisma.project.create({
    data: {
      producerId,
      title: `${E2E_TAG_PREFIX} فيلم القاهرة ٢٠٤٠`,
      type: "FILM",
      description:
        "فيلم درامي طويل ١٢٠ دقيقة بإنتاج مشترك مصري-فرنسي. القصة عن أسرة " +
        "تنتقل من الريف للقاهرة وتواجه التغيرات الاجتماعية. التصوير في " +
        "القاهرة (٤ أسابيع) ثم محافظة الشرقية (أسبوعان). نبحث عن أربعة أدوار " +
        "محورية بمهارات وخلفيات مختلفة. الأدوار مدفوعة بالكامل + إقامة " +
        "وانتقالات.",
      shootStart: new Date("2027-06-01T00:00:00Z"),
      shootEnd: new Date("2027-07-15T00:00:00Z"),
      city: "Cairo",
      governorate: "Cairo",
      status: "PUBLISHED",
      rolesFrozen: true,
      moderatedAt: new Date(),
      roles: {
        create: [
          {
            title: "البطل (الأب)",
            headcount: 1,
            gender: "MALE",
            ageMin: 38,
            ageMax: 50,
            category: "ACTOR",
            categories: ["ACTOR"],
            requiredSkills: [
              "تمثيل دراما",
              "لهجة صعيدية",
              "ركوب خيل",
              "سباحة",
              "قيادة سيارة",
            ],
            dialects: ["EGYPTIAN", "MSA"],
            payStatus: "PAID",
            payAmountEgp: 250000,
            description:
              "البطل الرئيسي للفيلم. الشخصية رجل من الصعيد ينتقل للعاصمة. " +
              "مطلوب أداء درامي عميق، مشاهد عاطفية، خبرة سابقة في فيلم سينمائي " +
              "لا تقل عن ثلاثة أعمال. مشاهد ركوب خيل في الشرقية. السباحة في " +
              "مشهدين رئيسيين بالنيل. الالتزام بالحضور كل أيام التصوير.",
          },
          {
            title: "الزوجة",
            headcount: 1,
            gender: "FEMALE",
            ageMin: 32,
            ageMax: 42,
            category: "ACTOR",
            categories: ["ACTOR"],
            requiredSkills: ["تمثيل دراما", "غناء", "لغة فرنسية", "تعابير وجه"],
            dialects: ["EGYPTIAN", "MSA"],
            payStatus: "PAID",
            payAmountEgp: 200000,
            description:
              "دور الزوجة، شخصية قوية تتحدث مع جيرانها الفرنسيين في عدة " +
              "مشاهد. مطلوب مستوى تمثيل عال، إلمام باللغة الفرنسية المحادثة، " +
              "وأغنية واحدة في مشهد فلاش-باك (تسجيل صوت لاحق). مشاهد دراما " +
              "حادة مع البطل.",
          },
          {
            title: "الابن المراهق",
            headcount: 1,
            gender: "MALE",
            ageMin: 14,
            ageMax: 17,
            category: "ACTOR",
            categories: ["ACTOR"],
            requiredSkills: ["تمثيل دراما", "سكيت بورد", "إنجليزية"],
            dialects: ["EGYPTIAN"],
            payStatus: "PAID",
            payAmountEgp: 80000,
            description:
              "دور الابن في سن المراهقة. تخلية والد مطلوبة (الموهبة أقل من ١٨). " +
              "مشاهد شارع كبيرة بالسكيت بورد. حوار ثنائي اللغة (عربي/إنجليزي) مع " +
              "أصدقائه في المدرسة الدولية. خبرة سينمائية سابقة مفضّلة.",
          },
          {
            title: "كومبارس مشاهد السوق",
            headcount: 30,
            category: "EXTRA",
            categories: ["EXTRA"],
            requiredSkills: [],
            dialects: ["EGYPTIAN"],
            payStatus: "PAID",
            payAmountEgp: 800,
            description:
              "كومبارس لمشاهد السوق الشعبي في الشرقية. الالتزام بمواعيد " +
              "التصوير الكاملة (يومين). يفضل سكان المنطقة. ملابس فلاحي صعيدية " +
              "يوفرها قسم الملابس.",
          },
        ],
      },
    },
  });

  // ── PUBLISHED #3: TV series with 3 mid-size roles ─────────────────────────
  await prisma.project.create({
    data: {
      producerId,
      title: `${E2E_TAG_PREFIX} مسلسل رمضان مغامرات`,
      type: "TV",
      description:
        "مسلسل ٣٠ حلقة بـ ٤٥ دقيقة لكل حلقة، يبث في رمضان ٢٠٢٧. القصة " +
        "تتمحور حول ثلاث شخصيات يكتشفون كنزًا أثريًا. تصوير: القاهرة، " +
        "الإسكندرية، أسوان (٣ أشهر). نبحث عن ثلاث أدوار رئيسية + ١٠ ضيوف " +
        "شرف لاحقًا.",
      shootStart: new Date("2027-09-01T00:00:00Z"),
      shootEnd: new Date("2027-12-15T00:00:00Z"),
      city: "Cairo",
      governorate: "Cairo",
      status: "PUBLISHED",
      rolesFrozen: true,
      moderatedAt: new Date(),
      roles: {
        create: [
          {
            title: "البطل المغامر",
            headcount: 1,
            gender: "MALE",
            ageMin: 28,
            ageMax: 38,
            category: "ACTOR",
            categories: ["ACTOR"],
            requiredSkills: [
              "فنون قتالية",
              "لياقة بدنية",
              "تمثيل أكشن",
              "إنجليزية",
            ],
            dialects: ["EGYPTIAN", "MSA"],
            payStatus: "PAID",
            payAmountEgp: 180000,
            description:
              "البطل، شخصية مغامر آثاري. مشاهد أكشن مكثفة، فنون قتالية حقيقية " +
              "(ليس wireworks فقط). حوار ثنائي اللغة في مشاهد مع أجانب. " +
              "الالتزام بتدريب أكشن لمدة شهر قبل بدء التصوير.",
          },
          {
            title: "الشريكة",
            headcount: 1,
            gender: "FEMALE",
            ageMin: 26,
            ageMax: 34,
            category: "ACTOR",
            categories: ["ACTOR"],
            requiredSkills: [
              "تمثيل أكشن",
              "لياقة بدنية",
              "لهجة إسكندرانية",
              "سباحة",
            ],
            dialects: ["EGYPTIAN"],
            payStatus: "PAID",
            payAmountEgp: 150000,
            description:
              "شريكة البطل، دور رئيسي مكافئ. اللهجة الإسكندرانية مهمة (شخصية " +
              "من الإسكندرية). مشاهد سباحة وغطس في البحر، الالتزام بتدريب " +
              "سباحة قبل التصوير.",
          },
          {
            title: "الخصم",
            headcount: 1,
            gender: "MALE",
            ageMin: 45,
            ageMax: 60,
            category: "ACTOR",
            categories: ["ACTOR"],
            requiredSkills: ["تمثيل دراما", "لهجة خليجية"],
            dialects: ["KHALEEJI", "MSA"],
            payStatus: "PAID",
            payAmountEgp: 120000,
            description:
              "الشخصية الشريرة، تاجر آثار خليجي. اللهجة الخليجية الأصيلة " +
              "مهمة (لا نقبل تقليد). شخصية ذكية، حوار طويل، مشاهد دراما " +
              "بدون أكشن.",
          },
        ],
      },
    },
  });

  // ── PENDING_REVIEW — admin moderation queue test fixture ──────────────────
  // Lets you sign in as admin (manual via API for now) + see the moderation
  // queue surface. Also exercises the producer's "in review" notice.
  await prisma.project.create({
    data: {
      producerId,
      title: `${E2E_TAG_PREFIX} مسلسل قيد المراجعة`,
      type: "TV",
      description:
        "مسلسل ٢٠ حلقة كوميدية، تصوير صيف ٢٠٢٧، يحتاج ٥ أدوار رئيسية. " +
        "الموقع: القاهرة + الجونة. مرفق سيناريو مبدئي، نبحث عن أبطال خفيفي " +
        "الظل بقدرة على الارتجال.",
      shootStart: new Date("2027-07-01T00:00:00Z"),
      shootEnd: new Date("2027-09-30T00:00:00Z"),
      city: "Cairo",
      governorate: "Cairo",
      status: "PENDING_REVIEW",
      submittedAt: new Date(),
      rolesFrozen: true,
      roles: {
        create: [
          {
            title: "البطل الكوميدي",
            headcount: 1,
            gender: "MALE",
            ageMin: 25,
            ageMax: 35,
            category: "ACTOR",
            categories: ["ACTOR"],
            requiredSkills: ["تمثيل كوميدي", "ارتجال", "تيمنج كوميدي"],
            dialects: ["EGYPTIAN"],
            payStatus: "PAID",
            payAmountEgp: 130000,
            description:
              "بطل كوميدي. الارتجال محوري، مشاهد عائلية + مشاهد عمل. خبرة " +
              "سابقة في الكوميديا التليفزيونية ضرورية.",
          },
          {
            title: "الزوجة",
            headcount: 1,
            gender: "FEMALE",
            ageMin: 24,
            ageMax: 32,
            category: "ACTOR",
            categories: ["ACTOR"],
            requiredSkills: ["تمثيل كوميدي", "تيمنج كوميدي"],
            dialects: ["EGYPTIAN"],
            payStatus: "PAID",
            payAmountEgp: 100000,
            description: "دور الزوجة، حوار سريع، تيمنج كوميدي مهم.",
          },
        ],
      },
    },
  });

  // ── REJECTED — exercises the rejection banner on the read view ────────────
  await prisma.project.create({
    data: {
      producerId,
      title: `${E2E_TAG_PREFIX} فيلم تجريبي مرفوض`,
      type: "FILM",
      description: "فيلم تجريبي تم رفضه لاختبار عرض سبب الرفض في واجهة المنتج.",
      city: "Giza",
      governorate: "Giza",
      status: "REJECTED",
      rolesFrozen: false,
      moderatedAt: new Date(),
      rejectionReason: "الوصف ينقصه تفاصيل عن جدول التصوير ونوع الإنتاج.",
    },
  });

  // ── CLOSED — terminal status display ──────────────────────────────────────
  await prisma.project.create({
    data: {
      producerId,
      title: `${E2E_TAG_PREFIX} حملة سوشيال منتهية`,
      type: "SOCIAL",
      description:
        "حملة سوشيال ميديا اكتملت ودخلت حالة الإغلاق، لإختبار العرض.",
      city: "Cairo",
      governorate: "Cairo",
      status: "CLOSED",
      rolesFrozen: true,
      moderatedAt: new Date(),
    },
  });
}
