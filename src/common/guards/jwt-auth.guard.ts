import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  Inject,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { JwtService } from "@nestjs/jwt";
import type { Request } from "express";

import { AppConfigService } from "../../config/config.service";
import {
  type PrincipalStatus,
  PrincipalStatusService,
} from "../../infra/principal/principal-status.service";
import { IS_PUBLIC_KEY } from "../decorators/public.decorator";
import { UnauthorizedError } from "../errors/app-error";

import type { AuthUser } from "../decorators/current-user.decorator";

export interface AccessTokenClaims {
  sub: string;
  role: AuthUser["role"];
  typ: "access";
  jti: string;
  /** Session family (QA 2026-11-02); absent on tokens minted before it. */
  fam?: string;
  /** User.sessionVersion when minted (round 4); absent reads as 0. */
  sv?: number;
  /** UX phase B1: the account had no type yet when minted. */
  tp?: true;
  iat?: number;
  exp?: number;
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(JwtService) private readonly jwt: JwtService,
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(PrincipalStatusService)
    private readonly principals: PrincipalStatusService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    const req = ctx.switchToHttp().getRequest<Request>();
    if (isPublic) {
      // Public routes still want to know who is asking when a token is
      // present (owner-vs-visitor rendering, producer gating on talent
      // profiles). Best effort: a bad or locked token means "anonymous".
      req.user = await this.optionalUser(req);
      return true;
    }

    const token = this.extractBearer(req);
    if (!token) {
      throw new UnauthorizedError("Missing access token");
    }

    let claims: AccessTokenClaims;
    try {
      claims = await this.jwt.verifyAsync<AccessTokenClaims>(token, {
        secret: this.config.auth.accessSecret,
      });
    } catch {
      throw new UnauthorizedError("Invalid or expired access token");
    }

    if (claims.typ !== "access") {
      throw new UnauthorizedError("Token is not an access token");
    }

    // The token is stateless; the account behind it is not. A deleted
    // (locked) or vanished principal is refused with 401 so the client
    // drops its session instead of retrying (QA F-03, decision H).
    const status = await this.principals.getStatus(claims.sub);
    if (!status || status.deletedAt) {
      throw new UnauthorizedError(
        "Account is locked",
        "This account has been deleted. Contact support to restore it.",
      );
    }

    // A logged-out (or reuse-revoked) session's access token stops here
    // rather than at expiry; so does one minted before the account's
    // sessions were ended (a reset, the takeover guard).
    if (sessionEnded(claims, status)) {
      throw new UnauthorizedError("Session has been revoked");
    }
    if (claims.fam && (await this.principals.isFamilyRevoked(claims.fam))) {
      throw new UnauthorizedError("Session has been revoked");
    }

    req.user = {
      userId: claims.sub,
      role: claims.role,
      ...(claims.tp ? { typePending: true as const } : {}),
    };
    return true;
  }

  private async optionalUser(req: Request): Promise<AuthUser | undefined> {
    const token = this.extractBearer(req);
    if (!token) return undefined;
    try {
      const claims = await this.jwt.verifyAsync<AccessTokenClaims>(token, {
        secret: this.config.auth.accessSecret,
      });
      if (claims.typ !== "access") return undefined;
      const status = await this.principals.getStatus(claims.sub);
      if (!status || status.deletedAt) return undefined;
      if (sessionEnded(claims, status)) return undefined;
      if (claims.fam && (await this.principals.isFamilyRevoked(claims.fam))) {
        return undefined;
      }
      // UX phase B1: an account with no type yet browses as a visitor; its
      // placeholder role must not unlock what a talent would see.
      if (claims.tp) return undefined;
      return { userId: claims.sub, role: claims.role };
    } catch {
      return undefined;
    }
  }

  private extractBearer(req: Request): string | undefined {
    const header = req.header("authorization");
    if (!header) return undefined;
    const [scheme, token] = header.split(" ");
    if (scheme?.toLowerCase() !== "bearer" || !token) return undefined;
    return token;
  }
}

/**
 * Minted at a session version the account has moved past. Only "behind"
 * counts: a pair issued right after the move carries a version newer than
 * a status this instance cached a moment before, and is fine.
 */
function sessionEnded(
  claims: AccessTokenClaims,
  status: PrincipalStatus,
): boolean {
  return (claims.sv ?? 0) < status.sessionVersion;
}
