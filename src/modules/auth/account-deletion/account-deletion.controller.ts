import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Ip,
  Post,
} from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";

import {
  DeleteAccountInput as DeleteAccountInputSchema,
  type AccountDeletionMethodsResult,
  type DeleteAccountInput,
  type DeleteAccountResult,
} from "@shared";

import { AuditCtx } from "../../../common/decorators/audit-context.decorator";
import {
  CurrentUser,
  type AuthUser,
} from "../../../common/decorators/current-user.decorator";
import { RoleScope } from "../../../common/decorators/role-scope.decorator";
import { ZodValidationPipe } from "../../../common/pipes/zod-validation.pipe";
import {
  AuditService,
  type AuditRequestContext,
} from "../../../infra/audit/audit.service";

import { AccountDeletionService } from "./account-deletion.service";

// Update 5: deleting an account with a confirmation (account-deletion
// .service.ts). The older DELETE /v1/me stays in UsersController.
@RoleScope("AUTH")
@Controller({ path: "me/deletion", version: "1" })
export class AccountDeletionController {
  constructor(
    private readonly deletion: AccountDeletionService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  async methods(
    @CurrentUser() user: AuthUser,
  ): Promise<AccountDeletionMethodsResult> {
    return { methods: await this.deletion.methods(user.userId) };
  }

  @Post("code")
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 60, ttl: 3600_000 } })
  async sendCode(
    @CurrentUser() user: AuthUser,
    @Ip() ip: string,
  ): Promise<void> {
    await this.deletion.sendCode(user.userId, { ip });
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 60, ttl: 3600_000 } })
  async confirm(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(DeleteAccountInputSchema))
    body: DeleteAccountInput,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<DeleteAccountResult> {
    const result = await this.deletion.confirm(user.userId, body);
    // Q1.9 (QA F-23): locking an account is a moderation-grade event.
    await this.audit.log(
      user.userId,
      "user.self_delete",
      "user",
      user.userId,
      { method: body.method },
      ctx,
    );
    return result;
  }
}
