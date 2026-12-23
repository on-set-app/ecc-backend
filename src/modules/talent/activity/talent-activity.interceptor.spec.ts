import type { CallHandler, ExecutionContext } from "@nestjs/common";
import { of } from "rxjs";

import { TalentActivityInterceptor } from "./talent-activity.interceptor";
import type { TalentActivityService } from "./talent-activity.service";

function ctx(user: unknown, type = "http"): ExecutionContext {
  return {
    getType: () => type,
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  } as unknown as ExecutionContext;
}

function make() {
  const touch = jest.fn().mockReturnValue(null);
  const interceptor = new TalentActivityInterceptor({
    touch,
  } as unknown as TalentActivityService);
  const next: CallHandler = { handle: jest.fn(() => of("body")) };
  return { interceptor, touch, next };
}

describe("TalentActivityInterceptor", () => {
  it("marks a signed-in talent active and passes the request on", () => {
    const { interceptor, touch, next } = make();
    interceptor.intercept(ctx({ userId: "u1", role: "TALENT" }), next);
    expect(touch).toHaveBeenCalledWith("u1");
    expect(next.handle).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["no principal", undefined],
    ["a producer", { userId: "p1", role: "PRODUCER" }],
    ["an admin", { userId: "a1", role: "ADMIN" }],
    [
      "a talent still choosing a type",
      { userId: "u2", role: "TALENT", typePending: true },
    ],
  ])("leaves %s alone", (_label, user) => {
    const { interceptor, touch, next } = make();
    interceptor.intercept(ctx(user), next);
    expect(touch).not.toHaveBeenCalled();
    expect(next.handle).toHaveBeenCalledTimes(1);
  });

  it("ignores non-HTTP contexts", () => {
    const { interceptor, touch, next } = make();
    interceptor.intercept(ctx({ userId: "u1", role: "TALENT" }, "rpc"), next);
    expect(touch).not.toHaveBeenCalled();
  });
});
