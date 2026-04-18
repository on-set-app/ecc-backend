import { PrismaClient } from '@prisma/client';

import { seedDevFixtures } from './fixtures.dev';
import { seedTaxonomy } from './taxonomy.egypt';

async function main(): Promise<void> {
  const prisma = new PrismaClient();
  try {
    await seedTaxonomy(prisma);
    if (process.env.NODE_ENV !== 'production') {
      await seedDevFixtures(prisma);
    }
    // eslint-disable-next-line no-console
    console.warn('[seed] complete');
  } finally {
    await prisma.$disconnect();
  }
}

void main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('[seed] failed', err);
  process.exit(1);
});
