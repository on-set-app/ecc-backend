import type { ExecutionContext } from "@nestjs/common";

import { AccountSuspendedError } from "../errors/domain-errors";
import type { AppConfigService } from "../../config/config.service";
import type { PrincipalStatusService } from "../../infra/principal/principal-status.service";

import { SuspensionGuard } from "./suspension.guard";

function mockCtx(
  user: { userId: string; role: string } | undefined,
  method = "POST",
  path = "/v1/projects",
): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => ({ user, method, path }),
      getResponse: () => ({}),
      getNext: () => undefined,
    }),
    getHandler: () => () => undefined,
    getClass: () => class {},
    getType: () => "http",
  } as unknown as ExecutionContext;
}

function makeGuard(
  suspended: { suspendedAt: Date; suspensionReason: string | null } | null,
) {
  const principals = {
    getStatus: jest.fn().mockResolvedValue({
      deletedAt: null,
      suspendedAt: suspended?.suspendedAt.toISOString() ?? null,
      suspensionReason: suspended?.suspensionReason ?? null,
    }),
  };
  const config = { support: { contactEmail: "support@test.local" } };
  const guard = new SuspensionGuard(
    principals as unknown as PrincipalStatusService,
    config as unknown as AppConfigService,
  );
  return { guard, principals };
}

const TALENT = { userId: "u1", role: "TALENT" };

describe("SuspensionGuard", () => {
  it("lets anonymous requests through without a lookup", async () => {
    const { guard, principals } = makeGuard(null);
    await expect(guard.canActivate(mockCtx(undefined))).resolves.toBe(true);
    expect(principals.getStatus).not.toHaveBeenCalled();
  });

  it("lets reads through without a lookup, even for a suspended user", async () => {
    const { guard, principals } = makeGuard({
      suspendedAt: new Date(),
      suspensionReason: "spam",
    });
    await expect(
      guard.canActivate(mockCtx(TALENT, "GET", "/v1/projects")),
    ).resolves.toBe(true);
    expect(principals.getStatus).not.toHaveBeenCalled();
  });

  it("lets an active user write", async () => {
    const { guard } = makeGuard(null);
    await expect(
      guard.canActivate(mockCtx(TALENT, "POST", "/v1/applications")),
    ).resolves.toBe(true);
  });

  it("refuses a write from a suspended user with the reason and appeal contact", async () => {
    const { guard } = makeGuard({
      suspendedAt: new Date("2026-08-21T10:00:00Z"),
      suspensionReason: "Repeated off-platform payment requests",
    });

    const err = await guard
      .canActivate(mockCtx(TALENT, "POST", "/v1/applications"))
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AccountSuspendedError);
    const suspended = err as AccountSuspendedError;
    expect(suspended.params).toEqual({
      reason: "Repeated off-platform payment requests",
      suspendedAt: "2026-08-21T10:00:00.000Z",
      appealContact: "support@test.local",
    });
    expect(suspended.message).toContain("support@test.local");
  });

  it("refuses a suspended user's self-delete (QA 2026-11-02 decision)", async () => {
    // Deleting would lock the account and hide the suspension from the
    // admin user page; a suspended user goes through support instead.
    const { guard } = makeGuard({
      suspendedAt: new Date(),
      suspensionReason: "x",
    });
    await expect(
      guard.canActivate(mockCtx(TALENT, "DELETE", "/v1/me")),
    ).rejects.toBeInstanceOf(AccountSuspendedError);
  });

  it("never blocks admins (they are suspended through provisioning, not here)", async () => {
    const { guard, principals } = makeGuard({
      suspendedAt: new Date(),
      suspensionReason: "x",
    });
    await expect(
      guard.canActivate(
        mockCtx(
          { userId: "adm", role: "ADMIN" },
          "POST",
          "/v1/admin/projects/p/approve",
        ),
      ),
    ).resolves.toBe(true);
    expect(principals.getStatus).not.toHaveBeenCalled();
  });
});
