import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
} from "@nestjs/common";

import {
  CreateInvitationInput as CreateInvitationInputSchema,
  ListInvitationsQuery as ListInvitationsQuerySchema,
  ListInviteRolesQuery as ListInviteRolesQuerySchema,
  ListSentInvitationsQuery as ListSentInvitationsQuerySchema,
  type CreateInvitationInput,
  type InvitationListResult,
  type InvitationView,
  type InviteRolesResult,
  type ListInvitationsQuery,
  type ListInviteRolesQuery,
  type ListSentInvitationsQuery,
  type SentInvitationListResult,
} from "@shared";

import {
  CurrentUser,
  type AuthUser,
} from "../../common/decorators/current-user.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";

import { InvitationService } from "./invitation.service";

// =============================================================================
// InvitationController — invite-to-apply routes.
//   POST /v1/invitations            (PRODUCER) create invite
//   GET  /v1/invitations/me         (TALENT)   pending invites inbox
//   GET  /v1/invitations/sent       (PRODUCER) what I sent one talent
//   GET  /v1/invitations/roles      (PRODUCER) my open roles vs one talent
//   POST /v1/invitations/:id/decline (TALENT)  explicit decline
// Acceptance has no route — applying to the role marks it ACCEPTED.
// =============================================================================
@RoleScope("AUTH")
@Controller({ path: "invitations", version: "1" })
export class InvitationController {
  constructor(private readonly invitations: InvitationService) {}

  @Post()
  @Roles("PRODUCER")
  @HttpCode(201)
  create(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(CreateInvitationInputSchema))
    body: CreateInvitationInput,
  ): Promise<InvitationView> {
    return this.invitations.invite(user.userId, body);
  }

  @Get("me")
  @Roles("TALENT")
  listMine(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(ListInvitationsQuerySchema))
    query: ListInvitationsQuery,
  ): Promise<InvitationListResult> {
    return this.invitations.listMine(user.userId, query);
  }

  @Get("sent")
  @Roles("PRODUCER")
  listSent(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(ListSentInvitationsQuerySchema))
    query: ListSentInvitationsQuery,
  ): Promise<SentInvitationListResult> {
    return this.invitations.listSent(user.userId, query);
  }

  @Get("roles")
  @Roles("PRODUCER")
  listInviteRoles(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(ListInviteRolesQuerySchema))
    query: ListInviteRolesQuery,
  ): Promise<InviteRolesResult> {
    return this.invitations.listInviteRoles(user.userId, query);
  }

  @Post(":id/decline")
  @Roles("TALENT")
  decline(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
  ): Promise<InvitationView> {
    return this.invitations.decline(user.userId, id);
  }
}
