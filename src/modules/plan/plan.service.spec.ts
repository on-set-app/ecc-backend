import type { PlanRepository } from "./plan.repository";
import { PlanService } from "./plan.service";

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

  it("hands the plan and the tick to the locked write and maps its answer", async () => {
    const { svc, repo } = makeService();
    repo.change.mockResolvedValue({
      plan: "PRO",
      planChangedAt: new Date("2026-12-21T10:00:00.000Z"),
    });
    const consents = [
      { kind: "PLAN_CONFIRMATION", version: "2026-12-21" },
    ] as const;

    const view = await svc.set("u1", { plan: "PRO", consents: [...consents] });

    expect(repo.change).toHaveBeenCalledWith("u1", "PRO", {
      userId: "u1",
      items: consents,
    });
    expect(view).toEqual({
      plan: "PRO",
      planChangedAt: "2026-12-21T10:00:00.000Z",
    });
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
    await expect(svc.set("u1", { plan: "PRO" })).rejects.toMatchObject({
      status: 404,
    });
  });
});
