/**
 * Dev-only fixtures. Guarded by NODE_ENV !== 'production'.
 * Run via `pnpm db:seed`.
 */
import type { PrismaClient } from '@prisma/client';

const DEV_TALENT_COUNT = 50;
const DEV_PRODUCER_COUNT = 10;

function devPhone(i: number): string {
  const base = '0101000000' + (1000 + i).toString().padStart(4, '0');
  return base.slice(0, 11);
}

export async function seedDevFixtures(prisma: PrismaClient): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Dev fixtures cannot be seeded in production');
  }

  for (let i = 0; i < DEV_PRODUCER_COUNT; i++) {
    await prisma.user.upsert({
      where: { phone: devPhone(i) },
      update: {},
      create: {
        phone: devPhone(i),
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
    const phone = devPhone(DEV_PRODUCER_COUNT + i);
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
}
