import type { Prisma } from "@prisma/client";

import { fileBlockReport, type BlockReportArgs } from "./block-report";

function makeTx(opts: { existingId?: string; openCount?: number } = {}) {
  const tx = {
    report: {
      findFirst: jest
        .fn()
        .mockResolvedValue(opts.existingId ? { id: opts.existingId } : null),
      count: jest.fn().mockResolvedValue(opts.openCount ?? 0),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      create: jest.fn().mockResolvedValue({ id: "r-new" }),
    },
  };
  return { tx, client: tx as unknown as Prisma.TransactionClient };
}

const BASE: BlockReportArgs = {
  reporterUserId: "u-talent",
  producerId: "p1",
  reason: null,
  note: null,
};

function createdData(tx: ReturnType<typeof makeTx>["tx"]) {
  return (
    tx.report.create.mock.calls[0][0] as { data: Record<string, unknown> }
  ).data;
}

describe("fileBlockReport", () => {
  it("returns the open report's id instead of filing a second one", async () => {
    const { tx, client } = makeTx({ existingId: "r-open" });
    await expect(fileBlockReport(client, BASE)).resolves.toBe("r-open");
    expect(tx.report.findFirst).toHaveBeenCalledWith({
      where: {
        reporterId: "u-talent",
        subjectType: "PRODUCER_PROFILE",
        subjectId: "p1",
        status: { in: ["OPEN", "REVIEWING"] },
      },
      select: { id: true },
    });
    expect(tx.report.create).not.toHaveBeenCalled();
  });

  it("files a PRODUCER_PROFILE report marked as coming from a block", async () => {
    const { tx, client } = makeTx();
    await expect(
      fileBlockReport(client, { ...BASE, reason: "SCAM", note: "fake brand" }),
    ).resolves.toBe("r-new");
    expect(createdData(tx)).toEqual({
      reporterId: "u-talent",
      subjectType: "PRODUCER_PROFILE",
      subjectId: "p1",
      reason: "FAKE_PROFILE",
      notes: "fake brand",
      flagged: false,
      priority: "NORMAL",
      source: "BLOCK",
      blockReason: "SCAM",
    });
  });

  it.each(["HARASSMENT", "UNSAFE"] as const)(
    "files %s as HIGH even when it is the first report",
    async (reason) => {
      const { tx, client } = makeTx();
      await fileBlockReport(client, { ...BASE, reason });
      expect(createdData(tx).priority).toBe("HIGH");
    },
  );

  it("keeps the usual third-open-report bump", async () => {
    const { tx, client } = makeTx({ openCount: 2 });
    await fileBlockReport(client, { ...BASE, reason: "PAYMENT" });
    expect(createdData(tx).priority).toBe("HIGH");
    expect(tx.report.updateMany).toHaveBeenCalledWith({
      where: {
        subjectType: "PRODUCER_PROFILE",
        subjectId: "p1",
        status: "OPEN",
        priority: "NORMAL",
      },
      data: { priority: "HIGH" },
    });
  });

  it("files a block without a reason as OTHER with no block reason", async () => {
    const { tx, client } = makeTx();
    await fileBlockReport(client, BASE);
    expect(createdData(tx)).toMatchObject({
      reason: "OTHER",
      blockReason: null,
      notes: null,
      priority: "NORMAL",
    });
  });

  it("redacts and flags contact details in the note, like any report", async () => {
    const { tx, client } = makeTx();
    await fileBlockReport(client, {
      ...BASE,
      reason: "OTHER",
      note: "he said call 01012345678",
    });
    const data = createdData(tx);
    expect(data.flagged).toBe(true);
    expect(data.notes).not.toContain("01012345678");
  });
});
