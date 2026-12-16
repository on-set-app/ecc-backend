import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { backfillPersonalReferralCodes } from "../../src/modules/referral/referral-backfill";
import { ensurePersonalReferralCode } from "../../src/modules/referral/referral-codes.service";
import { ReferralFixtures } from "../helpers/referral";
import { createTestApp, type TestApp } from "../helpers/test-app";

// =============================================================================
// Talent referral program — the personal-code backfill (scripts/
// backfill-referral-codes.ts). Idempotent; only live talents get a code.
// =============================================================================

const PREFIX = `refbf-${process.pid}-`;

describe("integration — referral code backfill", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let fx: ReferralFixtures;
  let startedAt: Date;

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
    fx = new ReferralFixtures(prisma, ctx, PREFIX);
    await fx.sweep();
    startedAt = new Date();
  });

  afterAll(async () => {
    // Other suites' leftover talents got codes too: drop those.
    await prisma.referralCode.deleteMany({
      where: {
        kind: "PERSONAL",
        createdAt: { gte: startedAt },
        redemptions: { none: {} },
        NOT: { owner: { is: { email: { startsWith: PREFIX } } } },
      },
    });
    await fx.sweep();
    await ctx.close();
  });

  const codeOf = (userId: string) =>
    prisma.referralCode.findUnique({ where: { ownerUserId: userId } });

  it("gives every live talent one code, once", async () => {
    const a = await fx.talent("A Talent");
    const b = await fx.talent("B Talent");
    const coded = await fx.talent("Coded Talent");
    const existing = await fx.personalCode(coded.id, `BF${process.pid}X`, {
      maxUses: 9,
    });
    const producer = await fx.newSignup({ role: "PRODUCER" });
    const signup = await fx.newSignup(); // TALENT, no profile yet
    const gone = await fx.talent("Deleted Talent");
    await prisma.talentProfile.update({
      where: { userId: gone.id },
      data: { deletedAt: new Date() },
    });

    const minor = await fx.talent("Young Talent", { isMinor: true });

    const dry = await backfillPersonalReferralCodes(prisma, { dryRun: true });
    expect(dry.created).toBe(0);
    expect(dry.missing).toBeGreaterThanOrEqual(2);
    expect(await codeOf(a.id)).toBeNull();

    const run = await backfillPersonalReferralCodes(prisma, { batchSize: 2 });
    expect(run.created).toBe(run.missing);
    expect(run.created).toBeGreaterThanOrEqual(2);

    for (const u of [a, b]) {
      const code = await codeOf(u.id);
      expect(code).toMatchObject({
        kind: "PERSONAL",
        status: "ACTIVE",
        maxUses: 5,
        usesCount: 0,
      });
      expect(code!.code).toMatch(/^[2-9A-HJKMNP-Z]{8}$/);
    }
    expect(await codeOf(coded.id)).toEqual(existing);
    expect(await codeOf(producer.id)).toBeNull();
    expect(await codeOf(signup.id)).toBeNull();
    expect(await codeOf(gone.id)).toBeNull();
    expect(await codeOf(minor.id)).toBeNull();

    const again = await backfillPersonalReferralCodes(prisma);
    expect(again).toEqual({ missing: 0, created: 0 });
  });

  it("ensurePersonalReferralCode makes no code for a minor, a sign-up or a deleted profile", async () => {
    const minor = await fx.talent("Young Talent", { isMinor: true });
    const signup = await fx.newSignup({ roleConfirmedAt: new Date() });
    const adult = await fx.talent("Adult Talent");
    expect(await ensurePersonalReferralCode(prisma, minor.id)).toBeNull();
    expect(await ensurePersonalReferralCode(prisma, signup.id)).toBeNull();
    expect(await codeOf(minor.id)).toBeNull();
    expect(await codeOf(signup.id)).toBeNull();
    const made = await ensurePersonalReferralCode(prisma, adult.id);
    expect(made).toMatchObject({ kind: "PERSONAL", ownerUserId: adult.id });
    await prisma.talentProfile.update({
      where: { userId: adult.id },
      data: { deletedAt: new Date() },
    });
    expect(await ensurePersonalReferralCode(prisma, adult.id)).toBeNull();
  });
});
