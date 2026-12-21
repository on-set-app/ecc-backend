import { TokenPair } from "./auth";
import { PlanView, SetPlanInput } from "./plan";

// UX phase B4: PUT /v1/me/plan and the plan keys on TokenPair.user.

// The coded answer rides the first issue's params.appCode (see consent.spec.ts).
function firstAppCode(body: unknown): string | undefined {
  const result = SetPlanInput.safeParse(body);
  expect(result.success).toBe(false);
  const issue = result.error?.issues[0] as
    | { params?: { appCode?: string } }
    | undefined;
  return issue?.params?.appCode;
}

describe("SetPlanInput", () => {
  it.each(["FREE", "PRO"])("takes %s with or without the tick", (plan) => {
    expect(SetPlanInput.parse({ plan })).toEqual({ plan });
    expect(
      SetPlanInput.parse({
        plan,
        consents: [{ kind: "PLAN_CONFIRMATION", version: "2026-12-21" }],
      }).consents,
    ).toEqual([{ kind: "PLAN_CONFIRMATION", version: "2026-12-21" }]);
  });

  it.each([
    ["no plan", {}],
    ["an unknown plan", { plan: "GOLD" }],
    ["a lower-case plan", { plan: "pro" }],
  ])("refuses %s", (_label, body) => {
    expect(SetPlanInput.safeParse(body).success).toBe(false);
  });

  it.each([
    [
      "another action's tick",
      "APPLY_SHARE_PROFILE",
      "CONSENT_KIND_NOT_ALLOWED",
    ],
    ["a legal document", "TERMS", "CONSENT_KIND_NOT_ALLOWED"],
  ])("refuses %s as a consent", (_label, kind, code) => {
    expect(
      firstAppCode({
        plan: "PRO",
        consents: [{ kind, version: "2026-12-21" }],
      }),
    ).toBe(code);
  });

  it("refuses an unknown version of the plan tick", () => {
    expect(
      firstAppCode({
        plan: "PRO",
        consents: [{ kind: "PLAN_CONFIRMATION", version: "1999-01-01" }],
      }),
    ).toBe("CONSENT_VERSION_UNKNOWN");
  });
});

describe("plan on the wire", () => {
  it("PlanView takes a never-changed plan", () => {
    expect(PlanView.parse({ plan: "FREE", planChangedAt: null })).toEqual({
      plan: "FREE",
      planChangedAt: null,
    });
  });

  it("TokenPair.user parses with and without the plan keys (old servers, admin answers)", () => {
    const user = {
      id: "u1",
      role: "TALENT",
      roleConfirmed: true,
      locale: "ar",
      fullName: null,
      email: null,
    };
    const pair = { accessToken: "a", refreshToken: "r", expiresIn: 900 };
    expect(TokenPair.parse({ ...pair, user }).user.plan).toBeUndefined();
    expect(
      TokenPair.parse({
        ...pair,
        user: { ...user, plan: "PRO", planChangedAt: "2026-12-21T10:00:00Z" },
      }).user,
    ).toMatchObject({ plan: "PRO", planChangedAt: "2026-12-21T10:00:00Z" });
  });
});
