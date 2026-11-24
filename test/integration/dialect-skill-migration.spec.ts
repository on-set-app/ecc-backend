import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { PrismaClient } from "@prisma/client";

import { LEGACY_DIALECT_SKILL_VALUES } from "../../src/shared/taxonomy/skills";
import {
  disconnectTestPrisma,
  getTestPrisma,
} from "../helpers/database-test-helper";

// =============================================================================
// Production round 2 (decision 12) — migration 20261124121100 moves the
// legacy dialect "skills" into the dialects arrays.
// -----------------------------------------------------------------------------
// The migration already ran (global setup deploys every migration) against an
// empty schema. This spec seeds the legacy shapes, runs the SAME file again —
// which is the idempotency contract: re-running it must be safe — and checks
// the rows. It is one DO block, so it executes as a single statement.
// =============================================================================

const MIGRATION_SQL = readFileSync(
  join(
    __dirname,
    "../../prisma/migrations/20261124121100_dialect_skills_to_dialects/migration.sql",
  ),
  "utf8",
);

const PHONE_PREFIX = "+2010779112";

describe("integration — dialect skills → dialects migration", () => {
  let prisma: PrismaClient;

  async function cleanup(): Promise<void> {
    await prisma.application.deleteMany();
    await prisma.role.deleteMany();
    await prisma.project.deleteMany();
    await prisma.producerProfile.deleteMany();
    await prisma.talentProfile.deleteMany();
    await prisma.user.deleteMany({
      where: { phone: { startsWith: PHONE_PREFIX } },
    });
  }

  async function makeTalent(
    suffix: string,
    data: {
      skills: string[];
      skillsDetailed: { skill: string; level?: string }[];
      dialects: ("EGYPTIAN" | "LEVANTINE" | "KHALEEJI" | "MSA")[];
    },
  ) {
    const user = await prisma.user.create({
      data: { phone: `${PHONE_PREFIX}${suffix}`, role: "TALENT" },
    });
    return prisma.talentProfile.create({
      data: {
        userId: user.id,
        displayName: `Talent ${suffix}`,
        dob: new Date("1995-01-01T00:00:00.000Z"),
        gender: "FEMALE",
        city: "Cairo",
        governorate: "Cairo",
        categories: ["ACTOR"],
        languages: [],
        ...data,
      },
    });
  }

  async function makeProject() {
    const user = await prisma.user.create({
      data: { phone: `${PHONE_PREFIX}00`, role: "PRODUCER" },
    });
    const producer = await prisma.producerProfile.create({
      data: {
        userId: user.id,
        companyName: "Mizan Studios",
        companyType: "PRODUCTION_HOUSE",
        city: "Cairo",
        governorate: "Cairo",
      },
    });
    return prisma.project.create({
      data: {
        producerId: producer.id,
        title: "Upper Egypt",
        type: "FILM",
        description: "A long enough description to satisfy the schema.",
        city: "Cairo",
        governorate: "Cairo",
        status: "PUBLISHED",
      },
    });
  }

  function makeRole(
    projectId: string,
    data: {
      requiredSkills: string[];
      preferredSkills: string[];
      dialects: ("EGYPTIAN" | "LEVANTINE" | "KHALEEJI" | "MSA")[];
    },
  ) {
    return prisma.role.create({
      data: {
        projectId,
        title: "Lead",
        category: "ACTOR",
        payStatus: "UNPAID",
        description: "A role description long enough.",
        ...data,
      },
    });
  }

  async function runMigration(): Promise<void> {
    await prisma.$executeRawUnsafe(MIGRATION_SQL);
  }

  beforeAll(() => {
    prisma = getTestPrisma();
  });

  beforeEach(cleanup);

  afterAll(async () => {
    await cleanup();
    await disconnectTestPrisma();
  });

  it("moves every mapped skill into the matching dialect, from skills and skillsDetailed", async () => {
    // One talent per legacy value, so a typo in any one mapping fails here.
    const entries = Object.entries(LEGACY_DIALECT_SKILL_VALUES);
    const talents = await Promise.all(
      entries.map(([skill], i) =>
        makeTalent(String(10 + i), {
          skills: [skill, "رقص شرقي"],
          skillsDetailed: [{ skill }, { skill: "رقص شرقي", level: "متقدم" }],
          dialects: [],
        }),
      ),
    );

    await runMigration();

    for (const [i, [, dialect]] of entries.entries()) {
      const row = await prisma.talentProfile.findUniqueOrThrow({
        where: { id: talents[i].id },
      });
      expect(row.dialects).toEqual([dialect]);
      expect(row.skills).toEqual(["رقص شرقي"]);
      expect(row.skillsDetailed).toEqual([
        { skill: "رقص شرقي", level: "متقدم" },
      ]);
    }
  });

  it("keeps existing dialects first, dedupes, and leaves other talents alone", async () => {
    const mixed = await makeTalent("01", {
      skills: ["صعيدي", "سباحة", "شامي"],
      skillsDetailed: [
        { skill: "صعيدي" },
        { skill: "سباحة", level: "هوبي" },
        { skill: "شامي" },
      ],
      dialects: ["EGYPTIAN", "LEVANTINE"],
    });
    // skillsDetailed carries a dialect pick its mirror lost — still moved.
    const drifted = await makeTalent("02", {
      skills: [],
      skillsDetailed: [{ skill: "نوبي" }],
      dialects: [],
    });
    const untouched = await makeTalent("03", {
      skills: ["سباحة"],
      skillsDetailed: [{ skill: "سباحة" }],
      dialects: ["MSA"],
    });

    await runMigration();

    const a = await prisma.talentProfile.findUniqueOrThrow({
      where: { id: mixed.id },
    });
    expect(a.dialects).toEqual(["EGYPTIAN", "LEVANTINE", "SAIDI"]);
    expect(a.skills).toEqual(["سباحة"]);
    expect(a.skillsDetailed).toEqual([{ skill: "سباحة", level: "هوبي" }]);

    const b = await prisma.talentProfile.findUniqueOrThrow({
      where: { id: drifted.id },
    });
    expect(b.dialects).toEqual(["NUBIAN"]);
    expect(b.skillsDetailed).toEqual([]);

    const c = await prisma.talentProfile.findUniqueOrThrow({
      where: { id: untouched.id },
    });
    expect(c.dialects).toEqual(["MSA"]);
    expect(c.skills).toEqual(["سباحة"]);
    expect(c.skillsDetailed).toEqual([{ skill: "سباحة" }]);
  });

  it("moves role skills from both lists into dialects", async () => {
    const project = await makeProject();
    const role = await makeRole(project.id, {
      requiredSkills: ["عربي فصحى سليم", "جري"],
      preferredSkills: ["نوبي", "سباحة"],
      dialects: ["EGYPTIAN"],
    });

    await runMigration();

    const row = await prisma.role.findUniqueOrThrow({ where: { id: role.id } });
    // Existing first, then new ones in mapping order (NUBIAN before MSA).
    expect(row.dialects).toEqual(["EGYPTIAN", "NUBIAN", "MSA"]);
    expect(row.requiredSkills).toEqual(["جري"]);
    expect(row.preferredSkills).toEqual(["سباحة"]);
  });

  it("stops at the role cap of 5 dialects and keeps what did not fit as skill text", async () => {
    const project = await makeProject();
    const role = await makeRole(project.id, {
      requiredSkills: ["صعيدي", "بدوي", "شامي"],
      preferredSkills: [],
      dialects: ["EGYPTIAN", "LEVANTINE", "KHALEEJI", "MSA"],
    });

    await runMigration();

    const row = await prisma.role.findUniqueOrThrow({ where: { id: role.id } });
    // Room for one: SAIDI comes first in mapping order. LEVANTINE was already
    // there, so شامي goes; BEDOUIN did not fit, so بدوي stays as text.
    expect(row.dialects).toEqual([
      "EGYPTIAN",
      "LEVANTINE",
      "KHALEEJI",
      "MSA",
      "SAIDI",
    ]);
    expect(row.requiredSkills).toEqual(["بدوي"]);
  });

  it("re-scores live applications against the moved lists, and only live ones", async () => {
    const project = await makeProject();
    const role = await makeRole(project.id, {
      requiredSkills: ["صعيدي", "رقص شرقي"],
      preferredSkills: ["خليجي"],
      dialects: [],
    });
    const live = await makeTalent("21", {
      skills: ["صعيدي", "رقص شرقي", "خليجي"],
      skillsDetailed: [],
      dialects: [],
    });
    const withdrawn = await makeTalent("22", {
      skills: ["صعيدي", "رقص شرقي"],
      skillsDetailed: [],
      dialects: [],
    });
    const liveApp = await prisma.application.create({
      data: {
        roleId: role.id,
        talentId: live.id,
        selectedMediaIds: [],
        status: "SHORTLISTED",
        requiredSkillHits: 2,
        preferredSkillHits: 1,
      },
    });
    const deadApp = await prisma.application.create({
      data: {
        roleId: role.id,
        talentId: withdrawn.id,
        selectedMediaIds: [],
        status: "WITHDRAWN",
        requiredSkillHits: 2,
        preferredSkillHits: 0,
      },
    });

    await runMigration();

    const a = await prisma.application.findUniqueOrThrow({
      where: { id: liveApp.id },
    });
    expect(a.requiredSkillHits).toBe(1);
    expect(a.preferredSkillHits).toBe(0);
    const d = await prisma.application.findUniqueOrThrow({
      where: { id: deadApp.id },
    });
    expect(d.requiredSkillHits).toBe(2);
  });

  it("is idempotent", async () => {
    const project = await makeProject();
    const talent = await makeTalent("31", {
      skills: ["صعيدي", "سباحة"],
      skillsDetailed: [{ skill: "صعيدي" }, { skill: "سباحة" }],
      dialects: ["EGYPTIAN"],
    });
    const role = await makeRole(project.id, {
      requiredSkills: ["صعيدي", "بدوي", "شامي", "نوبي"],
      preferredSkills: [],
      dialects: ["EGYPTIAN", "KHALEEJI", "MSA"],
    });

    await runMigration();
    const talentOnce = await prisma.talentProfile.findUniqueOrThrow({
      where: { id: talent.id },
    });
    const roleOnce = await prisma.role.findUniqueOrThrow({
      where: { id: role.id },
    });
    await runMigration();
    const talentTwice = await prisma.talentProfile.findUniqueOrThrow({
      where: { id: talent.id },
    });
    const roleTwice = await prisma.role.findUniqueOrThrow({
      where: { id: role.id },
    });

    expect(talentTwice).toEqual(talentOnce);
    expect(roleTwice).toEqual(roleOnce);
    expect(roleOnce.dialects).toEqual([
      "EGYPTIAN",
      "KHALEEJI",
      "MSA",
      "SAIDI",
      "NUBIAN",
    ]);
    expect(roleOnce.requiredSkills).toEqual(["بدوي", "شامي"]);
  });
});
