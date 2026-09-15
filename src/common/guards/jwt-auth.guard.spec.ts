import { Reflector } from "@nestjs/core";
import { JwtService } from "@nestjs/jwt";

import type { AppConfigService } from "../../config/config.service";
import { UnauthorizedError } from "../errors/app-error";

import { JwtAuthGuard } from "./jwt-auth.guard";

// =============================================================================
// JwtAuthGuard — every protected endpoint depends on this.
// Branches under test:
//   1. @Public() handler   → bypasses verification
//   2. Missing bearer       → 401 UnauthorizedError "Missing access token"
//   3. Invalid token        → 401 UnauthorizedError "Invalid or expired"
//   4. typ !== 'access'     → 401 UnauthorizedError "not an access token"
//                              (rejects refresh tokens used as access)
//   5. Valid access token   → returns true + sets req.user
// =============================================================================

function makeReflector(isPublic: boolean): Reflector {
  return {
    getAllAndOverride: jest.fn().mockReturnValue(isPublic),
  } as unknown as Reflector;
}

function makeJwt(verifyImpl: (t: string) => Promise<unknown>): JwtService {
  return {
    verifyAsync: jest.fn(verifyImpl),
  } as unknown as JwtService;
}

const config = {
  auth: { accessSecret: "test-secret" },
} as unknown as AppConfigService;

function makeCtx(headers: Record<string, string | undefined> = {}): {
  switchToHttp: () => { getRequest: () => unknown };
  getHandler: () => unknown;
  getClass: () => unknown;
} {
  const req = {
    header: (name: string) => headers[name.toLowerCase()],
    user: undefined,
  } as Record<string, unknown>;
  return {
    switchToHttp: () => ({ getRequest: () => req }),
    getHandler: () => undefined,
    getClass: () => undefined,
  };
}

describe("JwtAuthGuard", () => {
  it("bypasses verification on @Public() handlers", async () => {
    const guard = new JwtAuthGuard(
      makeReflector(true),
      makeJwt(async () => ({})),
      config,
    );

    const result = await guard.canActivate(makeCtx() as never);

    expect(result).toBe(true);
  });

  it("throws UnauthorizedError when the bearer header is missing", async () => {
    const guard = new JwtAuthGuard(
      makeReflector(false),
      makeJwt(async () => ({})),
      config,
    );

    await expect(guard.canActivate(makeCtx() as never)).rejects.toBeInstanceOf(
      UnauthorizedError,
    );
  });

  it("throws UnauthorizedError when bearer scheme is missing or wrong", async () => {
    const guard = new JwtAuthGuard(
      makeReflector(false),
      makeJwt(async () => ({})),
      config,
    );

    // No scheme — just the token alone.
    await expect(
      guard.canActivate(makeCtx({ authorization: "sometoken" }) as never),
    ).rejects.toBeInstanceOf(UnauthorizedError);

    // Wrong scheme.
    await expect(
      guard.canActivate(
        makeCtx({ authorization: "Basic dXNlcjpwYXNz" }) as never,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedError);
  });

  it("throws UnauthorizedError when verifyAsync rejects (invalid/expired token)", async () => {
    const guard = new JwtAuthGuard(
      makeReflector(false),
      makeJwt(async () => {
        throw new Error("jwt expired");
      }),
      config,
    );

    await expect(
      guard.canActivate(
        makeCtx({ authorization: "Bearer xxx.yyy.zzz" }) as never,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedError);
  });

  it('rejects tokens whose typ is not "access" (e.g. refresh tokens used as access)', async () => {
    const guard = new JwtAuthGuard(
      makeReflector(false),
      makeJwt(async () => ({
        sub: "u1",
        role: "PRODUCER",
        typ: "refresh", // wrong type
        jti: "r1",
      })),
      config,
    );

    await expect(
      guard.canActivate(
        makeCtx({ authorization: "Bearer xxx.yyy.zzz" }) as never,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedError);
  });

  it("accepts a valid access token and attaches { userId, role } to req.user", async () => {
    const ctx = makeCtx({ authorization: "Bearer xxx.yyy.zzz" });
    // Capture the request reference so we can assert req.user.
    const req = ctx.switchToHttp().getRequest() as { user?: unknown };
    const guard = new JwtAuthGuard(
      makeReflector(false),
      makeJwt(async () => ({
        sub: "u1",
        role: "TALENT",
        typ: "access",
        jti: "a1",
      })),
      config,
    );

    const result = await guard.canActivate(ctx as never);

    expect(result).toBe(true);
    expect(req.user).toEqual({ userId: "u1", role: "TALENT" });
  });
});
