import type { Prisma } from "@prisma/client";

import { consentWrite, recordActionConsents } from "./consent-write";

// UX phase B5: the writer the four action repositories call inside their own
// transaction.
function makeTx(locale = "ar") {
  return {
    user: {
      findUniqueOrThrow: jest.fn().mockResolvedValue({ locale }),
    },
    userConsent: { createMany: jest.fn().mockResolvedValue({ count: 0 }) },
  };
}
const asTx = (tx: ReturnType<typeof makeTx>) =>
  tx as unknown as Prisma.TransactionClient;

describe("consentWrite", () => {
  it("turns a missing list into an empty one", () => {
    expect(consentWrite("u1", undefined)).toEqual({ userId: "u1", items: [] });
  });
});

describe("recordActionConsents", () => {
  it("writes nothing, and reads nothing, for an empty list", async () => {
    const tx = makeTx();
    await recordActionConsents(asTx(tx), consentWrite("u1", []), {
      type: "APPLICATION",
      id: "a1",
    });
    expect(tx.user.findUniqueOrThrow).not.toHaveBeenCalled();
    expect(tx.userConsent.createMany).not.toHaveBeenCalled();
  });

  it("stores one row per tick with the context and the account language", async () => {
    const tx = makeTx("en");
    await recordActionConsents(
      asTx(tx),
      consentWrite("u1", [
        { kind: "APPLY_AVAILABLE_FOR_DATES", version: "2026-12-21" },
        { kind: "APPLY_SHARE_PROFILE", version: "2026-12-21" },
      ]),
      { type: "APPLICATION", id: "a1" },
    );
    expect(tx.user.findUniqueOrThrow).toHaveBeenCalledWith({
      where: { id: "u1" },
      select: { locale: true },
    });
    expect(tx.userConsent.createMany).toHaveBeenCalledWith({
      data: [
        {
          userId: "u1",
          doc: "APPLY_AVAILABLE_FOR_DATES",
          version: "2026-12-21",
          locale: "en",
          contextType: "APPLICATION",
          contextId: "a1",
        },
        {
          userId: "u1",
          doc: "APPLY_SHARE_PROFILE",
          version: "2026-12-21",
          locale: "en",
          contextType: "APPLICATION",
          contextId: "a1",
        },
      ],
    });
  });

  it("lets a failed write reject, so the caller's transaction rolls back", async () => {
    const tx = makeTx();
    tx.userConsent.createMany.mockRejectedValue(new Error("db down"));
    await expect(
      recordActionConsents(
        asTx(tx),
        consentWrite("u1", [
          { kind: "REPORT_GOOD_FAITH", version: "2026-12-21" },
        ]),
        { type: "REPORT", id: "r1" },
      ),
    ).rejects.toThrow("db down");
  });
});
