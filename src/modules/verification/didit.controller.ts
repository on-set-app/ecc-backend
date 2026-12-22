import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Param,
  Post,
  Req,
  type RawBodyRequest,
} from "@nestjs/common";
import { SkipThrottle, Throttle } from "@nestjs/throttler";
import type { Request } from "express";
import {
  StartIdentityVerificationInput,
  type IdentityConfigView,
} from "@shared";
import {
  CurrentUser,
  type AuthUser,
} from "../../common/decorators/current-user.decorator";
import { Public } from "../../common/decorators/public.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { DiditService } from "./didit.service";

// UX phase B1: @Roles refuses only an account with no type yet
// (ACCOUNT_TYPE_REQUIRED); AUTH already means talent or producer.
@RoleScope("AUTH")
@Controller({ path: "verifications/identity", version: "1" })
@Roles("TALENT", "PRODUCER")
export class DiditController {
  constructor(private readonly didit: DiditService) {}
  /**
   * Whether Didit is on, and (round 4 set 2) which path an individual
   * producer's ID takes: `producerIdMethod` DIDIT only while Didit is live.
   */
  @Get("config")
  config(): IdentityConfigView {
    return this.didit.settings();
  }
  @Post("session")
  @Header("Cache-Control", "no-store")
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  start(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(StartIdentityVerificationInput))
    body: StartIdentityVerificationInput,
  ) {
    return this.didit.start(user.userId, body.language);
  }
  @Post(":id/refresh")
  @HttpCode(200)
  @Throttle({ default: { limit: 15, ttl: 60_000 } })
  refresh(@CurrentUser() user: AuthUser, @Param("id") id: string) {
    return this.didit.refresh(user.userId, id);
  }
}

@Public()
@RoleScope("PUBLIC")
@SkipThrottle()
@Controller({ path: "verifications/didit", version: "1" })
export class DiditWebhookController {
  constructor(private readonly didit: DiditService) {}
  @Post("webhook")
  @HttpCode(200)
  async webhook(
    @Req() req: RawBodyRequest<Request>,
    @Headers("x-signature") signature?: string,
    @Headers("x-timestamp") timestamp?: string,
  ) {
    await this.didit.webhook(req.rawBody, signature, timestamp);
    return { received: true };
  }
}
