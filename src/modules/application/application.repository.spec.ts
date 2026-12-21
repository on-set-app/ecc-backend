import type { PrismaService } from "../../infra/prisma/prisma.service";

import { ApplicationRepository } from "./application.repository";

// =============================================================================
// UX phase B5: create. With ticks, the application and its ticks are one
// transaction; without (old builds) it is the plain create of before.
// =============================================================================

function makeRepo() {
  const client = () => ({
    application: { create: jest.fn().mockResolvedValue({ id: "a1" }) },
    user: { findUniqueOrThrow: jest.fn().mockResolvedValue({ locale: "en" }) },
    userConsent: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
  });
  const tx = client();
  const prisma = {
    ...client(),
    $transaction: jest.fn(async (run: (t: typeof tx) => Promise<unknown>) =>
      run(tx),
    ),
  };
  return {
    repo: new ApplicationRepository(prisma as unknown as PrismaService),
    prisma,
    tx,
  };
}

const DATA = {
  talent: { connect: { id: "t1" } },
  role: { connect: { id: "r1" } },
  selectedMediaIds: [],
};

describe("ApplicationRepository.create", () => {
  it("without ticks: the plain create, no transaction", async () => {
    const { repo, prisma, tx } = makeRepo();
    await repo.create(DATA, { userId: "u1", items: [] });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.application.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: DATA }),
    );
    expect(tx.application.create).not.toHaveBeenCalled();
  });

  it("with ticks: the application and its ticks in one transaction", async () => {
    const { repo, prisma, tx } = makeRepo();
    await repo.create(DATA, {
      userId: "u1",
      items: [{ kind: "APPLY_SHARE_PROFILE", version: "2026-12-21" }],
    });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.application.create).not.toHaveBeenCalled();
    expect(tx.application.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: DATA }),
    );
    expect(tx.userConsent.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          userId: "u1",
          doc: "APPLY_SHARE_PROFILE",
          contextType: "APPLICATION",
          contextId: "a1",
        }),
      ],
    });
  });
});
