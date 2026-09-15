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
import { PrincipalStatusService } from "../../infra/principal/principal-status.service";
import { IS_PUBLIC_KEY } from "../decorators/public.decorator";
import { UnauthorizedError } from "../errors/app-error";

import type { AuthUser } from "../decorators/current-user.decorator";

export interface AccessTokenClaims {
  sub: string;
  role: AuthUser["role"];
  typ: "access";
  jti: string;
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
    if (isPublic) return true;

    const req = ctx.switchToHttp().getRequest<Request>();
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

    req.user = { userId: claims.sub, role: claims.role };
    return true;
  }

  private extractBearer(req: Request): string | undefined {
    const header = req.header("authorization");
    if (!header) return undefined;
    const [scheme, token] = header.split(" ");
    if (scheme?.toLowerCase() !== "bearer" || !token) return undefined;
    return token;
  }
}
