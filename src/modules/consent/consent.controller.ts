import { Controller, Get, Query } from "@nestjs/common";

import {
  CursorQuery as CursorQuerySchema,
  type ConsentListResult,
  type CursorQuery,
} from "@shared";

import {
  CurrentUser,
  type AuthUser,
} from "../../common/decorators/current-user.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";

import { ConsentService } from "./consent.service";

// =============================================================================
// ConsentController — UX phase B5 (docs/ux-phase/B5-consents.md).
// -----------------------------------------------------------------------------
//   GET /v1/me/consents?cursor&limit — the caller's stored ticks and legal
//                                       acceptances, newest first
// TALENT or PRODUCER (AUTH scope); an admin token is 403, no token 401. A
// read, so a suspended account may call it. The writes ride the actions
// (apply, submit, send offer, report); POST /v1/me/consents (Terms and
// Privacy re-acceptance) stays on UsersController.
// =============================================================================
@RoleScope("AUTH")
@Controller({ path: "me/consents", version: "1" })
export class ConsentController {
  constructor(private readonly consents: ConsentService) {}

  @Get()
  listMine(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(CursorQuerySchema)) query: CursorQuery,
  ): Promise<ConsentListResult> {
    return this.consents.listMine(user.userId, query);
  }
}
