import type { PrismaService } from "../../../infra/prisma/prisma.service";

import {
  TalentBlockAdminService,
  toAdminTalentBlockRow,
} from "./talent-block-admin.service";

// GET /v1/admin/talent-blocks rows. Set 3 follow-up: each row carries what
// the block did (`cascade`) and the report it filed or matched (`reportId`),
// both null on a block from before that change. The list's filters, order
// and paging run end to end in test/integration/talent-block-report.spec.

const CREATED = new Date("2026-12-16T10:00:00.000Z");
const UPDATED = new Date("2026-12-16T11:00:00.000Z");

type Row = Parameters<typeof toAdminTalentBlockRow>[0];

function row(overrides: Partial<Row> = {}): Row {
  return {
    talentId: "t1",
    producerId: "p1",
    reason: "HARASSMENT",
    note: "kept calling at night",
    withdrawnApplications: 2,
    declinedBookings: 1,
    declinedInvitations: 1,
    closedThreads: 2,
    cancelledBookings: 1,
    reportId: "r1",
    createdAt: CREATED,
    updatedAt: UPDATED,
    talent: { id: "t1", userId: "u-t", displayName: "Sara Test" },
    producer: { id: "p1", userId: "u-p", companyName: "Mizan Studios" },
    ...overrides,
  };
}

describe("toAdminTalentBlockRow", () => {
  it("gives the block's counts and its report", () => {
    expect(toAdminTalentBlockRow(row())).toEqual({
      talent: { id: "t1", userId: "u-t", displayName: "Sara Test" },
      producer: { id: "p1", userId: "u-p", companyName: "Mizan Studios" },
      reason: "HARASSMENT",
      note: "kept calling at night",
      cascade: {
        withdrawnApplications: 2,
        declinedBookings: 1,
        declinedInvitations: 1,
        closedThreads: 2,
        cancelledBookings: 1,
      },
      reportId: "r1",
      createdAt: CREATED.toISOString(),
      updatedAt: UPDATED.toISOString(),
    });
  });

  it("gives a block with nothing to undo zero counts and no report", () => {
    const mapped = toAdminTalentBlockRow(
      row({
        withdrawnApplications: 0,
        declinedBookings: 0,
        declinedInvitations: 0,
        closedThreads: 0,
        cancelledBookings: 0,
        reportId: null,
      }),
    );
    expect(mapped.cascade).toEqual({
      withdrawnApplications: 0,
      declinedBookings: 0,
      declinedInvitations: 0,
      closedThreads: 0,
      cancelledBookings: 0,
    });
    expect(mapped.reportId).toBeNull();
  });

  it("gives null for both on a block from before the change", () => {
    const mapped = toAdminTalentBlockRow(
      row({
        reason: null,
        note: null,
        withdrawnApplications: null,
        declinedBookings: null,
        declinedInvitations: null,
        closedThreads: null,
        cancelledBookings: null,
        reportId: null,
      }),
    );
    expect(mapped).toMatchObject({
      reason: null,
      note: null,
      cascade: null,
      reportId: null,
    });
  });

  it("keeps a report link a repeat block made on an older block", () => {
    const mapped = toAdminTalentBlockRow(
      row({
        withdrawnApplications: null,
        declinedBookings: null,
        declinedInvitations: null,
        closedThreads: null,
        cancelledBookings: null,
        reportId: "r2",
      }),
    );
    expect(mapped).toMatchObject({ cascade: null, reportId: "r2" });
  });
});

describe("TalentBlockAdminService.list", () => {
  it("maps every row with its counts and report", async () => {
    const findMany = jest
      .fn()
      .mockResolvedValue([row(), row({ reportId: null })]);
    const count = jest.fn().mockResolvedValue(2);
    const svc = new TalentBlockAdminService({
      talentProducerBlock: { findMany, count },
    } as unknown as PrismaService);
    const list = await svc.list({ page: 1, pageSize: 20 });
    expect(list.total).toBe(2);
    expect(list.items.map((i) => i.reportId)).toEqual(["r1", null]);
    expect(list.items[0].cascade).not.toBeNull();
  });
});
