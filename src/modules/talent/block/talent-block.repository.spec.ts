import type { PrismaService } from "../../../infra/prisma/prisma.service";

import { runBlockCascade, type BlockCascadeResult } from "./block-cascade";
import { recordBlockOutcome } from "./block-outcome";
import { fileBlockReport } from "./block-report";
import {
  TalentBlockRepository,
  type BlockArgs,
} from "./talent-block.repository";

// =============================================================================
// TalentBlockRepository.block — the wiring of what a block keeps on its row
// (set 3 follow-up). The cascade, the report and the outcome write are
// mocked here (each has its own spec); the real transaction runs in
// test/integration/talent-block-admin-row.spec.
// =============================================================================

jest.mock("./block-cascade", () => ({ runBlockCascade: jest.fn() }));
jest.mock("./block-report", () => ({ fileBlockReport: jest.fn() }));
jest.mock("./block-outcome", () => ({
  ...jest.requireActual("./block-outcome"),
  recordBlockOutcome: jest.fn(),
}));

const CASCADE: BlockCascadeResult = {
  withdrawnApplications: 2,
  declinedBookings: 1,
  cancelledBookings: [],
  declinedInvitations: 1,
  declinedTapeRequests: 1,
  closedThreads: 2,
  affectedProjects: [{ projectId: "pr1", projectTitle: "Cairo Nights" }],
};

const ARGS: BlockArgs = {
  talentId: "t1",
  talentUserId: "u-t",
  producerId: "p1",
  reason: "HARASSMENT",
  note: undefined,
  alsoReport: false,
  max: 200,
};

function setup() {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    // addToBlockList: one row appended.
    $executeRaw: jest.fn().mockResolvedValue(1),
    producerProfile: {
      findUnique: jest.fn().mockResolvedValue({ id: "p1", userId: "u-p" }),
    },
    talentProfile: { count: jest.fn().mockResolvedValue(1) },
    talentProducerBlock: {
      upsert: jest.fn().mockResolvedValue({ reason: "HARASSMENT", note: null }),
    },
  };
  const prisma = {
    $transaction: jest
      .fn()
      .mockImplementation(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  const repo = new TalentBlockRepository(prisma as unknown as PrismaService);
  return { repo, tx };
}

const cascadeMock = runBlockCascade as jest.Mock;
const reportMock = fileBlockReport as jest.Mock;
const recordMock = recordBlockOutcome as jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
  cascadeMock.mockResolvedValue(CASCADE);
  reportMock.mockResolvedValue("r1");
  recordMock.mockResolvedValue(undefined);
});

describe("TalentBlockRepository.block — what the row keeps", () => {
  it("starts a new row's counts at 0 and leaves a repeat's totals alone", async () => {
    const { repo, tx } = setup();
    await repo.block(ARGS);
    const upsert = tx.talentProducerBlock.upsert.mock.calls[0][0] as {
      create: Record<string, unknown>;
      update: Record<string, unknown>;
    };
    expect(upsert.create).toMatchObject({
      withdrawnApplications: 0,
      declinedBookings: 0,
      declinedInvitations: 0,
      closedThreads: 0,
    });
    expect(upsert.update).toEqual({ reason: "HARASSMENT" });
  });

  it("records the run's counts with no report when alsoReport is off", async () => {
    const { repo } = setup();
    const outcome = await repo.block(ARGS);
    expect(reportMock).not.toHaveBeenCalled();
    expect(recordMock).toHaveBeenCalledTimes(1);
    // The row keeps counts: the cancelled bookings as a number, no tapes.
    expect(recordMock).toHaveBeenCalledWith(expect.anything(), {
      talentId: "t1",
      producerId: "p1",
      cascade: {
        withdrawnApplications: CASCADE.withdrawnApplications,
        declinedBookings: CASCADE.declinedBookings,
        declinedInvitations: CASCADE.declinedInvitations,
        closedThreads: CASCADE.closedThreads,
        cancelledBookings: CASCADE.cancelledBookings.length,
      },
      reportId: null,
    });
    expect(outcome).toEqual({
      producerUserId: "u-p",
      cascade: CASCADE,
      reportId: null,
    });
  });

  it("records the report the block filed or matched, after filing it", async () => {
    const { repo, tx } = setup();
    await repo.block({ ...ARGS, alsoReport: true });
    expect(recordMock).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ reportId: "r1" }),
    );
    // Same transaction, after the cascade and the report.
    const [cascadeAt] = cascadeMock.mock.invocationCallOrder;
    const [reportAt] = reportMock.mock.invocationCallOrder;
    const [recordAt] = recordMock.mock.invocationCallOrder;
    expect(cascadeAt).toBeLessThan(reportAt);
    expect(reportAt).toBeLessThan(recordAt);
  });

  it("records nothing when the block fails before the cascade", async () => {
    const { repo, tx } = setup();
    tx.producerProfile.findUnique.mockResolvedValue(null);
    await expect(repo.block(ARGS)).rejects.toThrow("Producer not found");
    expect(recordMock).not.toHaveBeenCalled();
  });
});
