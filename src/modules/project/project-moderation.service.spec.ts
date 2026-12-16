import type { Project } from "@prisma/client";

import type { ModerationNotifier } from "../moderation/moderation-notifier.service";
import type { PrismaService } from "../../infra/prisma/prisma.service";

import { ProjectModerationService } from "./project-moderation.service";
import type { ProjectWithRoles } from "./project.mapper";

// ModerationNotifier injects PushService, which imports the ESM-only
// expo-server-sdk; jest's CommonJS transform cannot load it.
jest.mock("expo-server-sdk", () => ({ Expo: class {} }));

// =============================================================================
// Production round 4 (G), owner decision: never publish a casting call talent
// can't apply to. The FIRST approval runs the submit deadline rules again — a
// project submitted with today's deadline and approved after that Cairo day
// would go live already closed. A re-approval (a live project an edit sent
// back to review) is never gated: legacy live projects stay re-approvable.
// =============================================================================

// 12:00 on 2027-01-10 in Cairo (UTC+2).
const NOW = new Date("2027-01-10T10:00:00.000Z");
const day = (d: string): Date => new Date(`${d}T00:00:00.000Z`);
const SHOOT = day("2027-02-01");

function makeRow(overrides: Partial<Project> = {}): ProjectWithRoles {
  return {
    id: "pr1",
    producerId: "p1",
    title: "Casting call",
    type: "FILM",
    typeKey: "FILM",
    description: "A long enough description for a casting call.",
    shootStart: SHOOT,
    shootEnd: day("2027-02-03"),
    shootMode: "RANGE",
    shootDays: [],
    city: "Cairo",
    governorate: "Cairo",
    addressLine: null,
    lat: null,
    lng: null,
    status: "PENDING_REVIEW",
    applyDeadline: day("2027-01-20"),
    coverUrl: null,
    moderatedAt: null,
    moderatedBy: null,
    rejectionReason: null,
    rolesFrozen: true,
    closedAt: null,
    firstPublishedAt: null,
    submittedAt: day("2027-01-09"),
    hiddenAt: null,
    hiddenReason: null,
    hiddenBy: null,
    approvedSnapshot: null,
    createdAt: day("2027-01-01"),
    updatedAt: day("2027-01-09"),
    deletedAt: null,
    ...overrides,
    roles: [],
  } as ProjectWithRoles;
}

function makeService(
  row: ProjectWithRoles,
  verificationState: string = "APPROVED",
) {
  const tx = {
    project: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: jest
        .fn()
        .mockResolvedValue({ ...row, status: "PUBLISHED" }),
    },
    producerProfile: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      update: jest.fn().mockResolvedValue({}),
    },
  };
  const prisma = {
    project: {
      findFirst: jest.fn().mockResolvedValue(row),
      updateMany: jest.fn(),
    },
    producerProfile: {
      findUniqueOrThrow: jest.fn().mockResolvedValue({ userId: "u1" }),
    },
    $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  const events = { emitAsync: jest.fn().mockResolvedValue([]) };
  const notifier = {
    projectApproved: jest.fn().mockResolvedValue(undefined),
    projectRejected: jest.fn().mockResolvedValue(undefined),
  };
  const producerVerification = {
    summaryForProducer: jest.fn().mockResolvedValue({
      state: verificationState,
      approvedAt: null,
      expiresAt: null,
      missingKinds: [],
    }),
  };
  const svc = new ProjectModerationService(
    prisma as unknown as PrismaService,
    events as unknown as ConstructorParameters<
      typeof ProjectModerationService
    >[1],
    notifier as unknown as ModerationNotifier,
    producerVerification as unknown as ConstructorParameters<
      typeof ProjectModerationService
    >[3],
  );
  return { svc, prisma, tx, events, notifier, producerVerification };
}

describe("ProjectModerationService.approve — apply deadline on first publish (round 4, G)", () => {
  beforeEach(() => jest.useFakeTimers({ now: NOW }));
  afterEach(() => jest.useRealTimers());

  it.each([
    [
      "missing",
      null,
      "PROJECT_APPLY_DEADLINE_REQUIRED",
      "The casting call has no application deadline — reject with a reason so the producer can set one",
    ],
    [
      "on a day before today in Cairo",
      day("2027-01-09"),
      "PROJECT_APPLY_DEADLINE_PAST",
      "The application deadline has passed — reject with a reason so the producer can pick a new date",
    ],
    [
      "after the shoot-start day",
      day("2027-02-02"),
      "PROJECT_APPLY_DEADLINE_AFTER_SHOOT",
      "The application deadline is after the first shoot day — reject with a reason so the producer can pick a new date",
    ],
  ])(
    "refuses a first approval whose deadline is %s (409), writing nothing",
    async (_label, applyDeadline, code, detail) => {
      const { svc, prisma, events, notifier } = makeService(
        makeRow({ applyDeadline }),
      );

      await expect(svc.approve("pr1", "admin1")).rejects.toMatchObject({
        code,
        status: 409,
        message: detail,
      });
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(prisma.project.updateMany).not.toHaveBeenCalled();
      expect(events.emitAsync).not.toHaveBeenCalled();
      expect(notifier.projectApproved).not.toHaveBeenCalled();
    },
  );

  it("refuses a deadline that was today at submit once the Cairo day has ended", async () => {
    // 00:30 on the 11th in Cairo — still the 10th in UTC.
    jest.setSystemTime(new Date("2027-01-10T22:30:00.000Z"));
    const { svc, prisma } = makeService(
      makeRow({ applyDeadline: day("2027-01-10") }),
    );

    await expect(svc.approve("pr1", "admin1")).rejects.toMatchObject({
      code: "PROJECT_APPLY_DEADLINE_PAST",
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("publishes a first approval whose deadline is today", async () => {
    const { svc, tx, events, notifier } = makeService(
      makeRow({ applyDeadline: day("2027-01-10") }),
    );

    const view = await svc.approve("pr1", "admin1");

    expect(view.status).toBe("PUBLISHED");
    expect(tx.project.updateMany).toHaveBeenCalledWith({
      where: { id: "pr1", status: "PENDING_REVIEW", deletedAt: null },
      data: expect.objectContaining({
        status: "PUBLISHED",
        firstPublishedAt: NOW,
      }),
    });
    expect(events.emitAsync).toHaveBeenCalled();
    expect(notifier.projectApproved).toHaveBeenCalled();
  });

  it.each([
    ["past", day("2026-11-01")],
    ["missing", null],
    ["after the shoot-start day", day("2027-02-05")],
  ])(
    "re-approves an already-published project whose legacy deadline is %s",
    async (_label, applyDeadline) => {
      const firstPublishedAt = day("2026-10-01");
      const { svc, tx } = makeService(
        makeRow({ applyDeadline, firstPublishedAt }),
      );

      const view = await svc.approve("pr1", "admin1");

      expect(view.status).toBe("PUBLISHED");
      const { data } = tx.project.updateMany.mock.calls[0][0];
      expect(data.status).toBe("PUBLISHED");
      // Set once, never moved by a re-approval.
      expect(data).not.toHaveProperty("firstPublishedAt");
    },
  );
});

// =============================================================================
// Round 4 set 2 (owner Q4/Q5): a project goes live for the first time only
// while the producer's business verification is APPROVED. Live projects stay
// re-approvable after an approval expires.
// =============================================================================
describe("ProjectModerationService.approve — producer verification gate (round 4 set 2)", () => {
  beforeEach(() => jest.useFakeTimers({ now: NOW }));
  afterEach(() => jest.useRealTimers());

  it.each(["NOT_SUBMITTED", "PENDING", "REJECTED", "EXPIRED"])(
    "refuses a first approval while the producer is %s (409, params.state), writing nothing",
    async (state) => {
      const { svc, prisma, events, notifier, producerVerification } =
        makeService(makeRow(), state);

      await expect(svc.approve("pr1", "admin1")).rejects.toMatchObject({
        code: "PRODUCER_VERIFICATION_REQUIRED",
        status: 409,
        params: { state },
      });
      expect(producerVerification.summaryForProducer).toHaveBeenCalledWith(
        "p1",
        NOW,
      );
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(events.emitAsync).not.toHaveBeenCalled();
      expect(notifier.projectApproved).not.toHaveBeenCalled();
    },
  );

  it("checks verification before the deadline rules", async () => {
    const { svc } = makeService(makeRow({ applyDeadline: null }), "PENDING");
    await expect(svc.approve("pr1", "admin1")).rejects.toMatchObject({
      code: "PRODUCER_VERIFICATION_REQUIRED",
    });
  });

  it("does not gate a re-approval of a project that was live once", async () => {
    const { svc, producerVerification } = makeService(
      makeRow({ firstPublishedAt: day("2026-10-01") }),
      "EXPIRED",
    );
    const view = await svc.approve("pr1", "admin1");
    expect(view.status).toBe("PUBLISHED");
    expect(producerVerification.summaryForProducer).not.toHaveBeenCalled();
  });
});
