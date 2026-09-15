/**
 * One-off dev fixture: an English-content producer + talent + a published
 * project so we can demo the casting flow without any Arabic content.
 *
 * Run: pnpm tsx scripts/seed-english-demo.ts
 *
 * Idempotent — uses upserts on phone, so re-runs are safe.
 *
 * OTP code is `000000` (dev bypass).
 */
import { PrismaClient } from "@prisma/client";

const PRODUCER_PHONE = "+201000000020";
const TALENT_PHONE = "+201000000021";

async function main(): Promise<void> {
  const prisma = new PrismaClient();
  try {
    // ---------------------------------------------------------------------
    // Producer: Phoenix Pictures
    // ---------------------------------------------------------------------
    const producerUser = await prisma.user.upsert({
      where: { phone: PRODUCER_PHONE },
      update: { locale: "en", roleConfirmedAt: new Date() },
      create: {
        phone: PRODUCER_PHONE,
        role: "PRODUCER",
        locale: "en",
        roleConfirmedAt: new Date(),
      },
    });

    const producer = await prisma.producerProfile.upsert({
      where: { userId: producerUser.id },
      update: {
        companyName: "Phoenix Pictures",
        verified: true,
        canSearchTalent: true,
      },
      create: {
        userId: producerUser.id,
        companyName: "Phoenix Pictures",
        companyType: "studio",
        city: "Cairo",
        governorate: "Cairo",
        website: "https://phoenix.example",
        verified: true,
        canSearchTalent: true,
        firstProjectApprovedAt: new Date(),
      },
    });

    // ---------------------------------------------------------------------
    // Talent: James Carter
    // ---------------------------------------------------------------------
    const talentUser = await prisma.user.upsert({
      where: { phone: TALENT_PHONE },
      update: { locale: "en", roleConfirmedAt: new Date() },
      create: {
        phone: TALENT_PHONE,
        role: "TALENT",
        locale: "en",
        roleConfirmedAt: new Date(),
      },
    });

    await prisma.talentProfile.upsert({
      where: { userId: talentUser.id },
      update: {
        displayName: "James Carter",
        bio: "Bilingual actor — feature film, commercial, and voice-over experience across Cairo and London. Comfortable in English and Arabic.",
        skills: [
          "horseback riding",
          "martial arts",
          "driving",
          "singing",
          "piano",
          "public speaking",
          "fluent english",
        ],
        languages: ["English", "Arabic"],
        completeness: 92,
      },
      create: {
        userId: talentUser.id,
        displayName: "James Carter",
        bio: "Bilingual actor — feature film, commercial, and voice-over experience across Cairo and London. Comfortable in English and Arabic.",
        categories: ["ACTOR", "PRESENTER"],
        gender: "MALE",
        // 32 years old at write time
        dob: new Date("1994-03-12"),
        city: "Cairo",
        governorate: "Cairo",
        heightCm: 184,
        languages: ["English", "Arabic"],
        dialects: ["EGYPTIAN", "MSA"],
        skills: [
          "horseback riding",
          "martial arts",
          "driving",
          "singing",
          "piano",
          "public speaking",
          "fluent english",
        ],
        openToTravel: true,
        visibility: "PUBLIC",
        completeness: 92,
      },
    });

    // ---------------------------------------------------------------------
    // Project: "Crossroads" — published with two open roles so the talent
    // has something to apply to right away.
    // ---------------------------------------------------------------------
    const existingProject = await prisma.project.findFirst({
      where: { producerId: producer.id, title: "Crossroads" },
    });

    let projectId: string;
    if (existingProject) {
      projectId = existingProject.id;
      // Re-publish + clear closures so the demo always starts clean.
      await prisma.project.update({
        where: { id: existingProject.id },
        data: {
          status: "PUBLISHED",
          moderatedAt: new Date(),
          moderatedBy: "demo-seed",
          deletedAt: null,
        },
      });
      await prisma.role.updateMany({
        where: { projectId: existingProject.id },
        data: { closedAt: null },
      });
    } else {
      const created = await prisma.project.create({
        data: {
          producerId: producer.id,
          title: "Crossroads",
          type: "FILM",
          description:
            "Independent feature about three strangers whose paths cross over a single weekend in downtown Cairo. Mix of dialogue and physical-action scenes.",
          city: "Cairo",
          governorate: "Cairo",
          shootStart: new Date("2026-06-15"),
          shootEnd: new Date("2026-07-20"),
          status: "PUBLISHED",
          moderatedAt: new Date(),
          moderatedBy: "demo-seed",
          rolesFrozen: false,
          roles: {
            create: [
              {
                title: "Lead — Daniel",
                headcount: 1,
                gender: "MALE",
                ageMin: 28,
                ageMax: 38,
                category: "ACTOR",
                requiredSkills: ["fluent english", "driving"],
                dialects: ["EGYPTIAN", "MSA"],
                payStatus: "PAID",
                payAmountEgp: 75000,
                description:
                  "A returning Egyptian-British architect rediscovering his city. On-screen for the full runtime; one driving scene, two emotional confrontations, no nudity.",
              },
              {
                title: "Supporting — Mira",
                headcount: 1,
                gender: "FEMALE",
                ageMin: 24,
                ageMax: 32,
                category: "ACTOR",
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
      });
      projectId = created.id;
    }

    // eslint-disable-next-line no-console
    console.log(
      JSON.stringify(
        {
          ok: true,
          producer: {
            phone: PRODUCER_PHONE,
            companyName: "Phoenix Pictures",
            userId: producerUser.id,
            producerId: producer.id,
          },
          talent: {
            phone: TALENT_PHONE,
            displayName: "James Carter",
            userId: talentUser.id,
          },
          project: {
            id: projectId,
            title: "Crossroads",
            status: "PUBLISHED",
          },
          otpCode: "000000",
        },
        null,
        2,
      ),
    );
  } finally {
    await prisma.$disconnect();
  }
}

void main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error("[seed-english-demo] failed", err);
  process.exit(1);
});
