import type { PrismaClient } from "@prisma/client";

import { backfillSystemParams } from "../../src/modules/messaging/system-params-backfill";
import {
  disconnectTestPrisma,
  getTestPrisma,
} from "../helpers/database-test-helper";

// =============================================================================
// scripts/backfill-system-params.ts (QA 2026-11-02, N-9) against real rows.
// =============================================================================

describe("integration — backfill system params", () => {
  let prisma: PrismaClient;

  async function cleanup(): Promise<void> {
    await prisma.message.deleteMany();
    await prisma.thread.deleteMany();
    await prisma.tapeRequest.deleteMany();
    await prisma.booking.deleteMany();
    await prisma.application.deleteMany();
    await prisma.role.deleteMany();
    await prisma.project.deleteMany();
    await prisma.producerProfile.deleteMany();
    await prisma.talentProfile.deleteMany();
    await prisma.user.deleteMany({
      where: { phone: { startsWith: "+2010779002" } },
    });
  }

  async function world() {
    const pu = await prisma.user.create({
      data: { phone: "+201077900201", role: "PRODUCER" },
    });
    const producer = await prisma.producerProfile.create({
      data: {
        userId: pu.id,
        companyName: "Mizan Studios",
        companyType: "PRODUCTION_HOUSE",
        city: "Cairo",
        governorate: "Cairo",
      },
    });
    const tu = await prisma.user.create({
      data: { phone: "+201077900202", role: "TALENT" },
    });
    const talent = await prisma.talentProfile.create({
      data: {
        userId: tu.id,
        displayName: "Sara Test",
        dob: new Date("1995-01-01T00:00:00.000Z"),
        gender: "FEMALE",
        city: "Cairo",
        governorate: "Cairo",
        categories: ["ACTOR"],
        languages: [],
        skills: [],
        dialects: [],
      },
    });
    const project = await prisma.project.create({
      data: {
        producerId: producer.id,
        title: "Cairo Nights",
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
        payStatus: "UNPAID",
        description: "A role description long enough.",
      },
    });
    const application = await prisma.application.create({
      data: {
        roleId: role.id,
        talentId: talent.id,
        selectedMediaIds: [],
        status: "SHORTLISTED",
      },
    });
    const booking = await prisma.booking.create({
      data: {
        applicationId: application.id,
        roleId: role.id,
        talentId: talent.id,
        producerId: producer.id,
        status: "CANCELLED",
        agreedPayStatus: "UNPAID",
        cancellationReason: "Shoot moved",
      },
    });
    const thread = await prisma.thread.create({
      data: {
        applicationId: application.id,
        talentId: talent.id,
        producerId: producer.id,
      },
    });
    const line = (
      systemEventType: string,
      extra: { bookingId?: string; systemParams?: object } = {},
    ) =>
      prisma.message.create({
        data: {
          threadId: thread.id,
          kind: "SYSTEM",
          body: "You cancelled the booking.",
          systemEventType,
          ...extra,
        },
      });
    return {
      shortlisted: await line("application.shortlisted"),
      cancelled: await line("booking.cancelled", { bookingId: booking.id }),
      unknown: await line("legacy.event"),
      modern: await line("booking.issued", {
        systemParams: { producer: "Kept As Is" },
      }),
    };
  }

  beforeAll(() => {
    prisma = getTestPrisma();
  });

  beforeEach(cleanup);

  afterAll(async () => {
    await cleanup();
    await disconnectTestPrisma();
  });

  it("dry run counts and writes nothing", async () => {
    await world();
    const report = await backfillSystemParams(prisma, { dryRun: true });
    expect(report).toMatchObject({ inferred: 2, neutral: 1 });
    const stillNull = await prisma.message.findMany({
      where: { kind: "SYSTEM" },
      select: { systemParams: true },
    });
    expect(stillNull.filter((m) => m.systemParams === null)).toHaveLength(3);
  });

  it("infers tokens, marks the rest neutral, keeps modern rows, and is idempotent", async () => {
    const w = await world();
    await backfillSystemParams(prisma, { dryRun: false });

    const get = async (id: string) =>
      (await prisma.message.findUniqueOrThrow({ where: { id } })).systemParams;
    expect(await get(w.shortlisted.id)).toEqual({
      role: "Lead",
      project: "Cairo Nights",
      producer: "Mizan Studios",
      talent: "Sara Test",
    });
    expect(await get(w.cancelled.id)).toMatchObject({
      producer: "Mizan Studios",
      reason: "Shoot moved",
    });
    expect(await get(w.unknown.id)).toEqual({ fallback: "NEUTRAL" });
    expect(await get(w.modern.id)).toEqual({ producer: "Kept As Is" });

    const again = await backfillSystemParams(prisma, { dryRun: false });
    expect(again).toMatchObject({ inferred: 0, neutral: 0 });
  });
});
