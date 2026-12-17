import type { Prisma } from "@prisma/client";

import { fileBlockReport, type BlockReportArgs } from "./block-report";

interface OpenReport {
  id: string;
  priority: "NORMAL" | "HIGH" | "URGENT";
  blockReason: string | null;
}

function makeTx(opts: { existing?: OpenReport; openCount?: number } = {}) {
  const tx = {
    report: {
      findFirst: jest.fn().mockResolvedValue(opts.existing ?? null),
      count: jest.fn().mockResolvedValue(opts.openCount ?? 0),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      update: jest.fn().mockResolvedValue({}),
      create: jest.fn().mockResolvedValue({ id: "r-new" }),
    },
  };
  return { tx, client: tx as unknown as Prisma.TransactionClient };
}

const OPEN_DIRECT: OpenReport = {
  id: "r-open",
  priority: "NORMAL",
  blockReason: null,
};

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
    const { tx, client } = makeTx({ existing: OPEN_DIRECT });
    await expect(fileBlockReport(client, BASE)).resolves.toBe("r-open");
    expect(tx.report.findFirst).toHaveBeenCalledWith({
      where: {
        reporterId: "u-talent",
        subjectType: "PRODUCER_PROFILE",
        subjectId: "p1",
        status: { in: ["OPEN", "REVIEWING"] },
      },
      select: { id: true, priority: true, blockReason: true },
    });
    expect(tx.report.create).not.toHaveBeenCalled();
    // Nothing to carry over: no reason, so no priority floor or block reason.
    expect(tx.report.update).not.toHaveBeenCalled();
  });

  it.each(["HARASSMENT", "UNSAFE"] as const)(
    "raises a matched report to HIGH and gives it the block reason (%s)",
    async (reason) => {
      const { tx, client } = makeTx({ existing: OPEN_DIRECT });
      await expect(fileBlockReport(client, { ...BASE, reason })).resolves.toBe(
        "r-open",
      );
      expect(tx.report.update).toHaveBeenCalledWith({
        where: { id: "r-open" },
        data: { priority: "HIGH", blockReason: reason },
      });
    },
  );

  it("gives a matched report the block reason without raising it", async () => {
    const { tx, client } = makeTx({ existing: OPEN_DIRECT });
    await fileBlockReport(client, { ...BASE, reason: "SCAM" });
    expect(tx.report.update).toHaveBeenCalledWith({
      where: { id: "r-open" },
      data: { priority: "NORMAL", blockReason: "SCAM" },
    });
  });

  it("never lowers a matched report, and keeps its earlier block reason", async () => {
    const urgent = makeTx({
      existing: { id: "r-open", priority: "URGENT", blockReason: null },
    });
    await fileBlockReport(urgent.client, { ...BASE, reason: "HARASSMENT" });
    expect(urgent.tx.report.update).toHaveBeenCalledWith({
      where: { id: "r-open" },
      data: { priority: "URGENT", blockReason: "HARASSMENT" },
    });

    const earlier = makeTx({
      existing: { id: "r-open", priority: "NORMAL", blockReason: "PAYMENT" },
    });
    await fileBlockReport(earlier.client, { ...BASE, reason: "HARASSMENT" });
    expect(earlier.tx.report.update).toHaveBeenCalledWith({
      where: { id: "r-open" },
      data: { priority: "HIGH", blockReason: "PAYMENT" },
    });

    const settled = makeTx({
      existing: { id: "r-open", priority: "HIGH", blockReason: "UNSAFE" },
    });
    await fileBlockReport(settled.client, { ...BASE, reason: "HARASSMENT" });
    expect(settled.tx.report.update).not.toHaveBeenCalled();
  });

  it("files a stored reason this build does not know as OTHER, keeping it", async () => {
    const { tx, client } = makeTx();
    await fileBlockReport(client, { ...BASE, reason: "RETIRED_REASON" });
    expect(createdData(tx)).toMatchObject({
      reason: "OTHER",
      priority: "NORMAL",
      blockReason: "RETIRED_REASON",
    });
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
