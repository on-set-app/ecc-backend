import type { PlanRepository } from "./plan.repository";
import { PlanProStoreOnlyError, PlanService } from "./plan.service";

// UX phase B4: GET / PUT /v1/me/plan. The locked write itself is covered by
// test/integration/ux-plans.spec.ts.
function makeService() {
  const repo = { find: jest.fn(), change: jest.fn() };
  const svc = new PlanService(repo as unknown as PlanRepository);
  return { svc, repo };
}

describe("PlanService", () => {
  it("reads a never-changed plan with a null change time", async () => {
    const { svc, repo } = makeService();
    repo.find.mockResolvedValue({ plan: "FREE", planChangedAt: null });
    await expect(svc.get("u1")).resolves.toEqual({
      plan: "FREE",
      planChangedAt: null,
    });
  });

  it("hands FREE and the tick to the locked write and maps its answer", async () => {
    const { svc, repo } = makeService();
    repo.change.mockResolvedValue({
      plan: "FREE",
      planChangedAt: new Date("2026-12-21T10:00:00.000Z"),
    });
    const consents = [
      { kind: "PLAN_CONFIRMATION", version: "2026-12-21" },
    ] as const;

    const view = await svc.set("u1", { plan: "FREE", consents: [...consents] });

    expect(repo.change).toHaveBeenCalledWith("u1", "FREE", {
      userId: "u1",
      items: consents,
    });
    expect(view).toEqual({
      plan: "FREE",
      planChangedAt: "2026-12-21T10:00:00.000Z",
    });
  });

  it("refuses PRO (403 PLAN_PRO_STORE_ONLY) without reading or writing anything", async () => {
    const { svc, repo } = makeService();
    const consents = [
      { kind: "PLAN_CONFIRMATION", version: "2026-12-21" },
    ] as const;
    for (const input of [
      { plan: "PRO" as const },
      { plan: "PRO" as const, consents: [...consents] },
    ]) {
      const err = await svc.set("u1", input).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PlanProStoreOnlyError);
      expect(err).toMatchObject({ status: 403, code: "PLAN_PRO_STORE_ONLY" });
    }
    expect(repo.change).not.toHaveBeenCalled();
    expect(repo.find).not.toHaveBeenCalled();
  });

  it("sends an empty tick list when the app sent none", async () => {
    const { svc, repo } = makeService();
    repo.change.mockResolvedValue({ plan: "FREE", planChangedAt: null });
    await svc.set("u1", { plan: "FREE" });
    expect(repo.change).toHaveBeenCalledWith("u1", "FREE", {
      userId: "u1",
      items: [],
    });
  });

  it("answers 404 when the account row is gone", async () => {
    const { svc, repo } = makeService();
    repo.find.mockResolvedValue(null);
    repo.change.mockResolvedValue(null);
    await expect(svc.get("u1")).rejects.toMatchObject({ status: 404 });
    await expect(svc.set("u1", { plan: "FREE" })).rejects.toMatchObject({
      status: 404,
    });
  });
});
