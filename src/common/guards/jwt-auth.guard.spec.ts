import { Reflector } from "@nestjs/core";
import { JwtService } from "@nestjs/jwt";

import type { AppConfigService } from "../../config/config.service";
import type { PrincipalStatusService } from "../../infra/principal/principal-status.service";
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
//   6. Deleted / unknown principal → 401 even with a valid token (Q1.2)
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

type StatusRow = {
  deletedAt: string | null;
  suspendedAt: string | null;
  suspensionReason: string | null;
};

function makePrincipals(
  status: StatusRow | null = {
    deletedAt: null,
    suspendedAt: null,
    suspensionReason: null,
  },
) {
  return { getStatus: jest.fn().mockResolvedValue(status) };
}

function activePrincipals(): PrincipalStatusService {
  return makePrincipals() as unknown as PrincipalStatusService;
}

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
      activePrincipals(),
    );

    const result = await guard.canActivate(makeCtx() as never);

    expect(result).toBe(true);
  });

  it("throws UnauthorizedError when the bearer header is missing", async () => {
    const guard = new JwtAuthGuard(
      makeReflector(false),
      makeJwt(async () => ({})),
      config,
      activePrincipals(),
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
      activePrincipals(),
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
      activePrincipals(),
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
      activePrincipals(),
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
      activePrincipals(),
    );

    const result = await guard.canActivate(ctx as never);

    expect(result).toBe(true);
    expect(req.user).toEqual({ userId: "u1", role: "TALENT" });
  });

  describe("principal status (Q1.2 — deleted accounts are locked)", () => {
    const VALID = async () => ({
      sub: "u1",
      role: "TALENT",
      typ: "access",
      jti: "a1",
    });

    it("refuses a valid token whose account has been deleted", async () => {
      const principals = makePrincipals({
        deletedAt: "2026-09-15T10:00:00.000Z",
        suspendedAt: null,
        suspensionReason: null,
      });
      const guard = new JwtAuthGuard(
        makeReflector(false),
        makeJwt(VALID),
        config,
        principals as unknown as PrincipalStatusService,
      );
      await expect(
        guard.canActivate(
          makeCtx({ authorization: "Bearer xxx.yyy.zzz" }) as never,
        ),
      ).rejects.toBeInstanceOf(UnauthorizedError);
      expect(principals.getStatus).toHaveBeenCalledWith("u1");
    });

    it("refuses a valid token whose account no longer exists", async () => {
      const guard = new JwtAuthGuard(
        makeReflector(false),
        makeJwt(VALID),
        config,
        makePrincipals(null) as unknown as PrincipalStatusService,
      );
      await expect(
        guard.canActivate(
          makeCtx({ authorization: "Bearer xxx.yyy.zzz" }) as never,
        ),
      ).rejects.toBeInstanceOf(UnauthorizedError);
    });

    it("does not look the principal up on @Public() routes", async () => {
      const principals = makePrincipals(null);
      const guard = new JwtAuthGuard(
        makeReflector(true),
        makeJwt(VALID),
        config,
        principals as unknown as PrincipalStatusService,
      );
      await expect(guard.canActivate(makeCtx() as never)).resolves.toBe(true);
      expect(principals.getStatus).not.toHaveBeenCalled();
    });

    it("still admits a suspended account (SuspensionGuard decides per write)", async () => {
      const guard = new JwtAuthGuard(
        makeReflector(false),
        makeJwt(VALID),
        config,
        makePrincipals({
          deletedAt: null,
          suspendedAt: "2026-09-15T10:00:00.000Z",
          suspensionReason: "spam",
        }) as unknown as PrincipalStatusService,
      );
      await expect(
        guard.canActivate(
          makeCtx({ authorization: "Bearer xxx.yyy.zzz" }) as never,
        ),
      ).resolves.toBe(true);
    });
  });

  describe("@Public() routes with an optional bearer (Q1.7)", () => {
    const VALID = async () => ({
      sub: "u1",
      role: "PRODUCER",
      typ: "access",
      jti: "a1",
    });

    it("attaches the user when a valid token is sent", async () => {
      const ctx = makeCtx({ authorization: "Bearer xxx.yyy.zzz" });
      const req = ctx.switchToHttp().getRequest() as { user?: unknown };
      const guard = new JwtAuthGuard(
        makeReflector(true),
        makeJwt(VALID),
        config,
        activePrincipals(),
      );
      await expect(guard.canActivate(ctx as never)).resolves.toBe(true);
      expect(req.user).toEqual({ userId: "u1", role: "PRODUCER" });
    });

    it("stays anonymous on an invalid token instead of failing the request", async () => {
      const ctx = makeCtx({ authorization: "Bearer broken" });
      const req = ctx.switchToHttp().getRequest() as { user?: unknown };
      const guard = new JwtAuthGuard(
        makeReflector(true),
        makeJwt(async () => {
          throw new Error("jwt malformed");
        }),
        config,
        activePrincipals(),
      );
      await expect(guard.canActivate(ctx as never)).resolves.toBe(true);
      expect(req.user).toBeUndefined();
    });

    it("stays anonymous for a locked (deleted) account", async () => {
      const ctx = makeCtx({ authorization: "Bearer xxx.yyy.zzz" });
      const req = ctx.switchToHttp().getRequest() as { user?: unknown };
      const guard = new JwtAuthGuard(
        makeReflector(true),
        makeJwt(VALID),
        config,
        makePrincipals({
          deletedAt: "2026-09-15T10:00:00.000Z",
          suspendedAt: null,
          suspensionReason: null,
        }) as unknown as PrincipalStatusService,
      );
      await expect(guard.canActivate(ctx as never)).resolves.toBe(true);
      expect(req.user).toBeUndefined();
    });
  });
});

describe("JwtAuthGuard — revoked session family (QA 2026-11-02)", () => {
  const WITH_FAMILY = async () => ({
    sub: "u1",
    role: "TALENT",
    typ: "access",
    jti: "a1",
    fam: "fam-1",
  });

  function principalsWithRevoked(revoked: boolean) {
    return {
      ...makePrincipals(),
      isFamilyRevoked: jest.fn().mockResolvedValue(revoked),
    };
  }

  it("refuses an access token whose session family was revoked (logout)", async () => {
    const principals = principalsWithRevoked(true);
    const guard = new JwtAuthGuard(
      makeReflector(false),
      makeJwt(WITH_FAMILY),
      config,
      principals as unknown as PrincipalStatusService,
    );
    await expect(
      guard.canActivate(makeCtx({ authorization: "Bearer x.y.z" }) as never),
    ).rejects.toBeInstanceOf(UnauthorizedError);
    expect(principals.isFamilyRevoked).toHaveBeenCalledWith("fam-1");
  });

  it("accepts it while the family is live", async () => {
    const guard = new JwtAuthGuard(
      makeReflector(false),
      makeJwt(WITH_FAMILY),
      config,
      principalsWithRevoked(false) as unknown as PrincipalStatusService,
    );
    await expect(
      guard.canActivate(makeCtx({ authorization: "Bearer x.y.z" }) as never),
    ).resolves.toBe(true);
  });
});
