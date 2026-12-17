import type { PrismaClient } from "@prisma/client";

import { PRODUCER_ACCOUNT_TYPE_TAXONOMY_SEED } from "@shared";

const SEED_TYPES = PRODUCER_ACCOUNT_TYPE_TAXONOMY_SEED.groups.flatMap((group) =>
  group.types.map((type, position) => ({
    ...type,
    group: group.group,
    position,
  })),
);
const SEED_KEYS = SEED_TYPES.map((type) => type.key);

/**
 * Put the producer account types back to exactly what the migration seeded.
 * Suites that edit the list call it before and after, so sign-up suites
 * always meet the seed.
 *
 * Profiles that point at a non-seed type lose the key first (the FK is
 * RESTRICT); the API derives the group's default on read. The revision moves
 * FORWARD, never back (see resetSkillTaxonomy). Returns the revision now
 * current.
 */
export async function resetProducerAccountTypes(
  prisma: PrismaClient,
): Promise<number> {
  const previous = await prisma.producerAccountTypeMeta.findUnique({
    where: { id: 1 },
  });
  const revision = (previous?.revision ?? 0) + 1;
  await prisma.$transaction([
    prisma.producerProfile.updateMany({
      where: { accountTypeKey: { notIn: SEED_KEYS } },
      data: { accountTypeKey: null },
    }),
    prisma.producerAccountType.deleteMany({
      where: { key: { notIn: SEED_KEYS } },
    }),
    ...SEED_TYPES.map((type) => {
      const data = {
        key: type.key,
        group: type.group,
        labelAr: type.label.ar,
        labelEn: type.label.en,
        position: type.position,
        archivedAt: null,
      };
      return prisma.producerAccountType.upsert({
        where: { id: type.id },
        create: { id: type.id, ...data },
        update: data,
      });
    }),
    prisma.producerAccountTypeMeta.upsert({
      where: { id: 1 },
      create: { id: 1, revision },
      update: { revision },
    }),
  ]);
  return revision;
}
