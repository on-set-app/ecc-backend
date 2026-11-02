import type { ExecutionContext } from "@nestjs/common";

import {
  ForbiddenError,
  UnauthorizedError,
} from "../../common/errors/app-error";
import type { AppConfigService } from "../../config/config.service";

import { CronInvokerGuard, type IdTokenVerifier } from "./cron-invoker.guard";

const AUDIENCE = "https://api-xyz.a.run.app";
const INVOKER = "scheduler@proj.iam.gserviceaccount.com";

function config(
  cron: { oidcAudience?: string; invokerEmail?: string } = {
    oidcAudience: AUDIENCE,
    invokerEmail: INVOKER,
  },
): AppConfigService {
  return { cron: { mode: "http", ...cron } } as unknown as AppConfigService;
}

function verifierReturning(
  payload: Record<string, unknown> | undefined | Error,
): IdTokenVerifier & { verifyIdToken: jest.Mock } {
  return {
    verifyIdToken: jest.fn(async () => {
      if (payload instanceof Error) throw payload;
      return { getPayload: () => payload };
    }),
  };
}

function ctx(authorization?: string): ExecutionContext {
  const req = { headers: authorization ? { authorization } : {} };
  return {
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
}

describe("CronInvokerGuard", () => {
  it("lets the scheduler's service account in", async () => {
    const verifier = verifierReturning({
      email: INVOKER,
      email_verified: true,
    });
    const guard = new CronInvokerGuard(config(), verifier);
    await expect(guard.canActivate(ctx("Bearer tok"))).resolves.toBe(true);
    expect(verifier.verifyIdToken).toHaveBeenCalledWith({
      idToken: "tok",
      audience: AUDIENCE,
    });
  });

  it("refuses a request without a bearer token (401)", async () => {
    const guard = new CronInvokerGuard(config(), verifierReturning({}));
    await expect(guard.canActivate(ctx())).rejects.toBeInstanceOf(
      UnauthorizedError,
    );
  });

  it("refuses a token Google does not vouch for (401)", async () => {
    const guard = new CronInvokerGuard(
      config(),
      verifierReturning(new Error("Wrong recipient")),
    );
    await expect(guard.canActivate(ctx("Bearer bad"))).rejects.toBeInstanceOf(
      UnauthorizedError,
    );
  });

  it("refuses a valid token from another account (403)", async () => {
    const guard = new CronInvokerGuard(
      config(),
      verifierReturning({
        email: "intruder@x.iam.gserviceaccount.com",
        email_verified: true,
      }),
    );
    await expect(guard.canActivate(ctx("Bearer tok"))).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });

  it("refuses an unverified email (403)", async () => {
    const guard = new CronInvokerGuard(
      config(),
      verifierReturning({ email: INVOKER, email_verified: false }),
    );
    await expect(guard.canActivate(ctx("Bearer tok"))).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });

  it("refuses everything when the audience or invoker is not configured", async () => {
    const verifier = verifierReturning({
      email: INVOKER,
      email_verified: true,
    });
    const guard = new CronInvokerGuard(config({}), verifier);
    await expect(guard.canActivate(ctx("Bearer tok"))).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    expect(verifier.verifyIdToken).not.toHaveBeenCalled();
  });
});
