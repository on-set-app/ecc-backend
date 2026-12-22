import { Reflector } from "@nestjs/core";
import type { ExecutionContext } from "@nestjs/common";

import { ForbiddenError } from "../errors/app-error";
import { AccountTypeRequiredError } from "../errors/domain-errors";
import { ROLES_KEY } from "../decorators/roles.decorator";

import { RolesGuard } from "./roles.guard";

function mockCtx(
  user: { userId: string; role: string; typePending?: true } | undefined,
): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => ({ user }),
      getResponse: () => ({}),
      getNext: () => undefined,
    }),
    getHandler: () => () => undefined,
    getClass: () => class {},
    getArgs: () => [],
    getArgByIndex: () => undefined,
    getType: () => "http",
    switchToRpc: () => ({}) as never,
    switchToWs: () => ({}) as never,
  } as unknown as ExecutionContext;
}

describe("RolesGuard", () => {
  function makeGuard(required: string[] | undefined): RolesGuard {
    const reflector = new Reflector();
    jest.spyOn(reflector, "getAllAndOverride").mockImplementation((key) => {
      if (key === ROLES_KEY) return required;
      return undefined;
    });
    return new RolesGuard(reflector);
  }

  it("allows when no roles are required", () => {
    const guard = makeGuard(undefined);
    expect(guard.canActivate(mockCtx({ userId: "u1", role: "TALENT" }))).toBe(
      true,
    );
  });

  it("allows when user role is in the required list", () => {
    const guard = makeGuard(["PRODUCER", "ADMIN"]);
    expect(guard.canActivate(mockCtx({ userId: "u1", role: "PRODUCER" }))).toBe(
      true,
    );
  });

  it("throws ForbiddenError when user is missing", () => {
    const guard = makeGuard(["PRODUCER"]);
    expect(() => guard.canActivate(mockCtx(undefined))).toThrow(ForbiddenError);
  });

  it("throws ForbiddenError when role does not match", () => {
    const guard = makeGuard(["PRODUCER"]);
    expect(() =>
      guard.canActivate(mockCtx({ userId: "u1", role: "TALENT" })),
    ).toThrow(ForbiddenError);
  });

  it("UX phase B1: asks an account with no type yet for its type before the role check", () => {
    const typeless = {
      userId: "u1",
      role: "TALENT",
      typePending: true as const,
    };
    for (const required of [["TALENT"], ["PRODUCER"], ["TALENT", "PRODUCER"]]) {
      expect(() => makeGuard(required).canActivate(mockCtx(typeless))).toThrow(
        AccountTypeRequiredError,
      );
    }
    expect(makeGuard(undefined).canActivate(mockCtx(typeless))).toBe(true);
    expect(() => makeGuard(["ADMIN"]).canActivate(mockCtx(typeless))).toThrow(
      ForbiddenError,
    );
  });
});
