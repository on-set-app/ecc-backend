import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { PrismaClient } from "@prisma/client";

import {
  disconnectTestPrisma,
  getTestPrisma,
} from "../helpers/database-test-helper";

// =============================================================================
// UX phase B6 — migration 20261221160000_project_team, ApplicationNote.
// -----------------------------------------------------------------------------
// Global setup already deployed it. Inside one rolled-back transaction this
// spec puts ApplicationNote back in its pre-team shape, writes a note there,
// runs the migration's own ApplicationNote statements, writes another note
// the way the app does (no teamVisible given), and reads both back: the note
// that existed before is private (false), the new one is the team's (true).
// =============================================================================

const MIGRATION_SQL = readFileSync(
  join(
    __dirname,
    "../../prisma/migrations/20261221160000_project_team/migration.sql",
  ),
  "utf8",
);

/** Plain statements: none of these has a function or a quoted semicolon. */
function statements(sql: string): string[] {
  return sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** The migration's own statements that add ApplicationNote.teamVisible. */
const NOTE_COLUMN_SQL = statements(MIGRATION_SQL).filter((statement) =>
  statement.startsWith('ALTER TABLE "ApplicationNote"'),
);

const PHONE_PREFIX = "+201077660";

describe("integration — project team migration: notes before teams stay private", () => {
  let prisma: PrismaClient;
  let seq = 0;

  const nextPhone = () => `${PHONE_PREFIX}${String(++seq).padStart(2, "0")}`;

  async function cleanup(): Promise<void> {
    await prisma.user.deleteMany({
      where: { phone: { startsWith: PHONE_PREFIX } },
    });
  }

  /** An application on a producer's role; returns its id and the producer's user. */
  async function applicationWithProducer(): Promise<{
    applicationId: string;
    producerUserId: string;
  }> {
    const producerUser = await prisma.user.create({
      data: { phone: nextPhone(), role: "PRODUCER" },
    });
    const producer = await prisma.producerProfile.create({
      data: {
        userId: producerUser.id,
        companyName: `Migration Studio ${seq}`,
        companyType: "PRODUCTION_HOUSE",
        city: "Cairo",
        governorate: "Cairo",
      },
    });
    const talentUser = await prisma.user.create({
      data: { phone: nextPhone(), role: "TALENT" },
    });
    const talent = await prisma.talentProfile.create({
      data: {
        userId: talentUser.id,
        displayName: `Migration Talent ${seq}`,
        dob: new Date("1995-06-15T00:00:00.000Z"),
        gender: "FEMALE",
        city: "Cairo",
        governorate: "Cairo",
        categories: ["ACTOR"],
        languages: ["ARABIC"],
        skills: [],
        dialects: [],
        openToTravel: false,
      },
    });
    const project = await prisma.project.create({
      data: {
        producerId: producer.id,
        title: "Migration project",
        type: "FILM",
        description: "A long enough description to satisfy the schema.",
        city: "Cairo",
        governorate: "Cairo",
        status: "PUBLISHED",
      },
    });
    const role = await prisma.role.create({
      data: {
        projectId: project.id,
        title: "Lead",
        category: "ACTOR",
        requiredSkills: [],
        dialects: [],
        payStatus: "PAID",
        payAmountEgp: 5000,
        description: "A meaty lead role with several primary scenes.",
      },
    });
    const application = await prisma.application.create({
      data: {
        roleId: role.id,
        talentId: talent.id,
        status: "SUBMITTED",
        selectedMediaIds: [],
      },
    });
    return { applicationId: application.id, producerUserId: producerUser.id };
  }

  beforeAll(async () => {
    prisma = getTestPrisma();
    await cleanup();
  });

  afterAll(async () => {
    await cleanup();
    await disconnectTestPrisma();
  });

  it("finds the two ApplicationNote statements, after the lock timeout", () => {
    expect(NOTE_COLUMN_SQL).toEqual([
      'ALTER TABLE "ApplicationNote" ADD COLUMN "teamVisible" BOOLEAN NOT NULL DEFAULT false',
      'ALTER TABLE "ApplicationNote" ALTER COLUMN "teamVisible" SET DEFAULT true',
    ]);
    expect(statements(MIGRATION_SQL)[0]).toBe("SET lock_timeout = '5s'");
  });

  it("makes every existing note private and every new note the team's", async () => {
    const { applicationId, producerUserId } = await applicationWithProducer();
    const ROLLBACK = Symbol("rollback");
    let after: { id: string; teamVisible: boolean }[] = [];

    await expect(
      prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(
          `ALTER TABLE "ApplicationNote" DROP COLUMN "teamVisible"`,
        );
        await tx.$executeRaw`
          INSERT INTO "ApplicationNote" ("id", "applicationId", "authorUserId", "body", "updatedAt")
          VALUES ('note-before-teams', ${applicationId}, ${producerUserId},
                  'Written before teams', now())`;
        for (const statement of NOTE_COLUMN_SQL) {
          await tx.$executeRawUnsafe(statement);
        }
        await tx.$executeRaw`
          INSERT INTO "ApplicationNote" ("id", "applicationId", "authorUserId", "body", "updatedAt")
          VALUES ('note-after-teams', ${applicationId}, ${producerUserId},
                  'Written after teams', now())`;
        after = await tx.$queryRaw`
          SELECT "id", "teamVisible" FROM "ApplicationNote"
          WHERE "applicationId" = ${applicationId}
          ORDER BY "id"`;
        throw ROLLBACK;
      }),
    ).rejects.toBe(ROLLBACK);

    expect(after).toEqual([
      { id: "note-after-teams", teamVisible: true },
      { id: "note-before-teams", teamVisible: false },
    ]);
    // The deployed table: a note the app writes is the team's.
    const created = await prisma.applicationNote.create({
      data: {
        applicationId,
        authorUserId: producerUserId,
        body: "Written by the app",
      },
    });
    expect(created.teamVisible).toBe(true);
  });
});
