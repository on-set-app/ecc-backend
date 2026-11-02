import {
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
  Logger,
} from "@nestjs/common";
import type { Request } from "express";

import {
  ForbiddenError,
  UnauthorizedError,
} from "../../common/errors/app-error";
import { AppConfigService } from "../../config/config.service";

import { CRON_ID_TOKEN_VERIFIER } from "./cron.tokens";

// =============================================================================
// CronInvokerGuard — only Cloud Scheduler may run a sweep.
// -----------------------------------------------------------------------------
// Each Cloud Scheduler job sends a Google-signed OIDC ID token minted for the
// scheduler-invoker service account, with the Cloud Run URL as audience. The
// guard checks the signature and audience (google-auth-library), then that
// the token belongs to exactly that account with a verified email.
//
// Fail-closed: with CRON_OIDC_AUDIENCE or CRON_INVOKER_EMAIL unset (local
// development, or a misconfigured deploy) every call is refused.
// =============================================================================

const BEARER_PREFIX = "Bearer ";

/** The slice of google-auth-library's OAuth2Client the guard needs. */
export interface IdTokenVerifier {
  verifyIdToken(options: { idToken: string; audience: string }): Promise<{
    getPayload(): { email?: string; email_verified?: boolean } | undefined;
  }>;
}

@Injectable()
export class CronInvokerGuard implements CanActivate {
  private readonly logger = new Logger(CronInvokerGuard.name);

  constructor(
    private readonly config: AppConfigService,
    @Inject(CRON_ID_TOKEN_VERIFIER) private readonly verifier: IdTokenVerifier,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const { oidcAudience, invokerEmail } = this.config.cron;
    if (!oidcAudience || !invokerEmail) {
      throw new ForbiddenError("Cron invocation is not configured");
    }

    const req = ctx.switchToHttp().getRequest<Request>();
    const header = req.headers.authorization;
    if (!header?.startsWith(BEARER_PREFIX)) {
      throw new UnauthorizedError("Missing ID token");
    }
    const idToken = header.slice(BEARER_PREFIX.length).trim();

    let payload: { email?: string; email_verified?: boolean } | undefined;
    try {
      const ticket = await this.verifier.verifyIdToken({
        idToken,
        audience: oidcAudience,
      });
      payload = ticket.getPayload();
    } catch (err) {
      this.logger.warn(
        `Cron ID token rejected: ${err instanceof Error ? err.message : String(err)}`,
      );
      throw new UnauthorizedError("Invalid ID token");
    }

    if (payload?.email !== invokerEmail || payload.email_verified !== true) {
      throw new ForbiddenError("Caller may not run cron jobs");
    }
    return true;
  }
}
