import { PROJECT_TYPE_TAXONOMY_SEED, type ProjectType } from "@shared";

import type { PrismaService } from "../../src/infra/prisma/prisma.service";
import type { TokenService } from "../../src/modules/auth/tokens/token.service";
import { PROJECT_TYPE_TAXONOMY_META_ID } from "../../src/modules/project-type-taxonomy/seed/project-type-migration-sql";

const SEED_GROUPS = PROJECT_TYPE_TAXONOMY_SEED.groups;
const SEED_TYPES = SEED_GROUPS.flatMap((group, groupPosition) =>
  group.types.map((type, position) => ({
    ...type,
    groupId: group.id,
    groupPosition,
    position,
  })),
);

/**
 * Put the project type list back to exactly what the migration seeded.
 * Suites that edit the list call it before and after.
 *
 * Unlike the skills reset it cannot wipe and reload: projects point at the
 * seeded keys (ON DELETE RESTRICT), and suites that do not clean up leave
 * projects behind. So it restores the seeded rows in place and deletes only
 * what tests added — the caller deletes the projects that use those first.
 *
 * The revision moves FORWARD (never back): each API instance caches the
 * list by revision. Returns the revision now current.
 */
export async function resetProjectTypeTaxonomy(
  prisma: PrismaService,
): Promise<number> {
  const seedGroupIds = SEED_GROUPS.map((group) => group.id);
  const seedTypeIds = SEED_TYPES.map((type) => type.id);
  const meta = await prisma.$transaction(async (tx) => {
    for (const [position, group] of SEED_GROUPS.entries()) {
      const data = {
        slug: group.slug,
        nameAr: group.name.ar,
        nameEn: group.name.en,
        position,
        archivedAt: group.archived ? new Date() : null,
      };
      await tx.projectTypeGroup.upsert({
        where: { id: group.id },
        create: { id: group.id, ...data },
        update: data,
      });
    }
    for (const type of SEED_TYPES) {
      const data = {
        key: type.key,
        labelAr: type.label.ar,
        labelEn: type.label.en,
        legacyType: type.legacyType,
        groupId: type.groupId,
        position: type.position,
        archivedAt: type.archived ? new Date() : null,
      };
      await tx.projectTypeEntry.upsert({
        where: { id: type.id },
        create: { id: type.id, ...data },
        update: data,
      });
    }
    await tx.projectTypeEntry.deleteMany({
      where: { id: { notIn: seedTypeIds } },
    });
    await tx.projectTypeGroup.deleteMany({
      where: { id: { notIn: seedGroupIds } },
    });
    // A test that changed a legacyType retyped projects; put them back.
    for (const type of SEED_TYPES) {
      await tx.project.updateMany({
        where: { typeKey: type.key, type: { not: type.legacyType } },
        data: { type: type.legacyType },
      });
    }
    return tx.projectTypeTaxonomyMeta.update({
      where: { id: PROJECT_TYPE_TAXONOMY_META_ID },
      data: { revision: { increment: 1 } },
    });
  });
  return meta.revision;
}

/** The seeded type with the given key (throws when the seed has none). */
export function seedProjectType(key: ProjectType) {
  const type = SEED_TYPES.find((candidate) => candidate.key === key);
  if (!type) throw new Error(`seed has no project type ${key}`);
  return type;
}

/** The seeded group (the provisional seed has exactly one). */
export function seedProjectTypeGroup(nth = 0) {
  const group = SEED_GROUPS[nth];
  if (!group) throw new Error(`seed has no project type group #${nth}`);
  return group;
}

/** Wipes what project type suites create; users last (FKs). */
export async function clearProjectTypePeople(
  prisma: PrismaService,
): Promise<void> {
  await prisma.auditLog.deleteMany();
  await prisma.notification.deleteMany();
  await prisma.savedSearch.deleteMany();
  await prisma.booking.deleteMany();
  await prisma.application.deleteMany();
  await prisma.role.deleteMany();
  await prisma.project.deleteMany();
  await prisma.producerProfile.deleteMany();
  await prisma.talentProfile.deleteMany();
  await prisma.refreshToken.deleteMany();
  await prisma.user.deleteMany();
}

export interface Actor {
  readonly userId: string;
  readonly token: string;
}

export interface ProjectTypeActors {
  admin(): Promise<Actor>;
  talent(): Promise<Actor & { talentId: string }>;
  producer(): Promise<Actor & { producerId: string }>;
  /** A project straight in the DB; `typeKey` or `type` as a client would. */
  project(
    producerId: string,
    data: {
      typeKey?: string;
      type?: ProjectType;
      status?: "DRAFT" | "PENDING_REVIEW" | "PUBLISHED";
      title?: string;
    },
  ): Promise<{ projectId: string; roleId: string }>;
  /** A COMPLETED booking of `talentId` on the project's role (one credit). */
  credit(roleId: string, producerId: string, talentId: string): Promise<void>;
}

/** Minimal rows for project type suites; phones from `phonePrefix` + a counter. */
export function projectTypeActors(
  prisma: PrismaService,
  tokens: TokenService,
  phonePrefix: string,
): ProjectTypeActors {
  let seq = 0;
  const phone = () => `${phonePrefix}${String(++seq).padStart(5, "0")}`;
  const user = async (role: "ADMIN" | "TALENT" | "PRODUCER") => {
    const row = await prisma.user.create({
      data: { phone: phone(), role, roleConfirmedAt: new Date(), locale: "en" },
    });
    const pair = await tokens.issuePair({ userId: row.id, role });
    return { userId: row.id, token: pair.accessToken };
  };

  return {
    admin: () => user("ADMIN"),

    async talent() {
      const actor = await user("TALENT");
      const talent = await prisma.talentProfile.create({
        data: {
          userId: actor.userId,
          displayName: `Talent ${seq}`,
          dob: new Date("1995-05-05T00:00:00.000Z"),
          gender: "MALE",
          city: "Cairo",
          governorate: "Cairo",
          categories: ["ACTOR"],
          languages: ["ARABIC"],
          dialects: [],
          skills: [],
        },
      });
      return { ...actor, talentId: talent.id };
    },

    async producer() {
      const actor = await user("PRODUCER");
      const producer = await prisma.producerProfile.create({
        data: {
          userId: actor.userId,
          companyName: `Studio ${seq}`,
          companyType: "PRODUCTION_HOUSE",
          city: "Cairo",
          governorate: "Cairo",
          verified: true,
        },
      });
      return { ...actor, producerId: producer.id };
    },

    async project(producerId, data) {
      const status = data.status ?? "PUBLISHED";
      // Prisma needs `type`; with a key it is the key's legacyType, as the
      // service writes it. A key-less row gets its key from the DB trigger.
      const type =
        data.typeKey === undefined
          ? (data.type ?? "FILM")
          : (
              await prisma.projectTypeEntry.findUniqueOrThrow({
                where: { key: data.typeKey },
              })
            ).legacyType;
      const project = await prisma.project.create({
        data: {
          producerId,
          title: data.title ?? `Project ${seq}`,
          type,
          ...(data.typeKey !== undefined && { typeKey: data.typeKey }),
          description: "A long enough description to satisfy the schema.",
          city: "Cairo",
          governorate: "Cairo",
          status,
          ...(status !== "DRAFT" && { submittedAt: new Date() }),
          ...(status === "PUBLISHED" && { firstPublishedAt: new Date() }),
          applyDeadline: new Date(Date.now() + 14 * 86_400_000),
        },
      });
      const role = await prisma.role.create({
        data: {
          projectId: project.id,
          title: "Lead",
          category: "ACTOR",
          categories: ["ACTOR"],
          requiredSkills: [],
          dialects: [],
          payStatus: "PAID",
          payAmountEgp: 5000,
          description: "A role description long enough.",
        },
      });
      return { projectId: project.id, roleId: role.id };
    },

    async credit(roleId, producerId, talentId) {
      const application = await prisma.application.create({
        data: {
          roleId,
          talentId,
          selectedMediaIds: [],
          status: "BOOKED",
        },
      });
      await prisma.booking.create({
        data: {
          applicationId: application.id,
          roleId,
          talentId,
          producerId,
          status: "COMPLETED",
          agreedPayStatus: "PAID",
          agreedPayAmountEgp: 5000,
          acceptedAt: new Date(),
          completedAt: new Date(),
        },
      });
    },
  };
}

/**
 * Split a migration file into statements for `$executeRawUnsafe`, which
 * takes one at a time: `;` ends a statement except inside quotes,
 * dollar-quoted bodies (`$$`, `$fn$`) and `--` comments.
 */
export function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = "";
  let dollarTag: string | null = null;
  let quoted = false;
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i]!;
    if (dollarTag !== null) {
      if (sql.startsWith(dollarTag, i)) {
        current += dollarTag;
        i += dollarTag.length;
        dollarTag = null;
      } else {
        current += ch;
        i += 1;
      }
      continue;
    }
    if (quoted) {
      current += ch;
      i += 1;
      if (ch === "'") quoted = false;
      continue;
    }
    if (ch === "-" && sql[i + 1] === "-") {
      const end = sql.indexOf("\n", i);
      i = end === -1 ? sql.length : end + 1;
      current += "\n";
      continue;
    }
    const tag = ch === "$" ? /^\$[A-Za-z_]*\$/.exec(sql.slice(i)) : null;
    if (tag) {
      dollarTag = tag[0];
      current += tag[0];
      i += tag[0].length;
      continue;
    }
    if (ch === "'") quoted = true;
    if (ch === ";") {
      if (current.trim()) statements.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
    i += 1;
  }
  if (current.trim()) statements.push(current.trim());
  return statements;
}
