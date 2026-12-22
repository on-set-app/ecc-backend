import {
  Body,
  Delete,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
} from "@nestjs/common";

import {
  CreateProjectCoverUrlInput as CreateProjectCoverUrlInputSchema,
  CreateProjectInput as CreateProjectInputSchema,
  ListMyProjectsQuery as ListMyProjectsQuerySchema,
  MarkApplicationsSeenInput as MarkApplicationsSeenInputSchema,
  ReopenApplicationsInput as ReopenApplicationsInputSchema,
  SubmitProjectInput as SubmitProjectInputSchema,
  UpdateProjectInput as UpdateProjectInputSchema,
  type CreateProjectCoverUrlInput,
  type CreateProjectInput,
  type ListMyProjectsQuery,
  type MarkApplicationsSeenInput,
  type MarkApplicationsSeenResult,
  type ProjectCoverUrlView,
  type ProjectStats,
  type ProjectView,
  type ReopenApplicationsInput,
  type RoleView,
  type SubmitProjectInput,
  type UpdateProjectInput,
} from "@shared";

import {
  CurrentUser,
  type AuthUser,
} from "../../common/decorators/current-user.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";

import { ProjectService } from "./project.service";
import { AddRoleBodyPipe, type AddRoleWrite } from "./role-body.pipe";

// =============================================================================
// Producer-side project endpoints. Sprint 1 surface only — submit / close /
// admin moderation land in Sprint 3.
// =============================================================================
@RoleScope("PRODUCER")
@Controller({ path: "projects", version: "1" })
@Roles("PRODUCER")
export class ProjectController {
  constructor(private readonly projects: ProjectService) {}

  @Post()
  async create(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(CreateProjectInputSchema))
    body: CreateProjectInput,
  ): Promise<ProjectView> {
    return this.projects.createForUser(user.userId, body);
  }

  @Get("me")
  async listMine(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(ListMyProjectsQuerySchema))
    query: ListMyProjectsQuery,
  ): Promise<ProjectView[]> {
    return this.projects.listMine(user.userId, query);
  }

  /**
   * ON-SET Phase 9 — every dashboard number for every project the caller
   * owns, in one round trip.
   *
   * The projects tab badges each card from this and a project's dashboard
   * tiles the same figures. One endpoint because two implementations of
   * "applied" is how a card that says 12 opens onto a screen that says 11.
   *
   * Projects with no roles are simply absent — treat a missing entry as
   * all-zeroes, not as an error.
   */
  @Get("me/stats")
  async statsForMine(@CurrentUser() user: AuthUser): Promise<ProjectStats[]> {
    return this.projects.statsForOwnProjects(user.userId);
  }

  @Get(":id")
  async getOne(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
  ): Promise<ProjectView> {
    return this.projects.getOne(user.userId, id);
  }

  /** The same numbers for one project. 404 when the caller does not own it. */
  @Get(":id/stats")
  async statsForOne(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
  ): Promise<ProjectStats> {
    return this.projects.statsForProject(user.userId, id);
  }

  /**
   * ON-SET Phase 9 — clear "N new", for the whole project or one role.
   *
   * A POST rather than a side effect of reading the applicant list: a GET
   * that writes cannot be retried, prefetched or cached, and only the client
   * knows whether the applicants actually reached the screen. Idempotent —
   * a repeat marks nothing and the original timestamps survive.
   */
  @Post(":id/applications/seen")
  @HttpCode(200)
  async markApplicationsSeen(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
    @Body(new ZodValidationPipe(MarkApplicationsSeenInputSchema))
    body: MarkApplicationsSeenInput,
  ): Promise<MarkApplicationsSeenResult> {
    return this.projects.markApplicationsSeen(user.userId, id, body);
  }

  @Patch(":id")
  async update(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
    @Body(new ZodValidationPipe(UpdateProjectInputSchema))
    body: UpdateProjectInput,
  ): Promise<ProjectView> {
    return this.projects.update(user.userId, id, body);
  }

  // ===========================================================================
  // Nested role create — Sprint 2.
  // The nested path keeps the project context explicit at write-time. Flat
  // PATCH/DELETE endpoints live in RoleController so we don't need a path
  // param for the parent on every role mutation.
  //
  // 409 PROJECT_NOT_EDITABLE when the project takes no roles in its status;
  // 409 PROJECT_ROLE_DEADLINE_PASSED (params.applyDeadline) once its apply
  // deadline has passed. ProjectView.canAddRoles says both up front.
  // ===========================================================================
  @Post(":projectId/roles")
  async addRole(
    @CurrentUser() user: AuthUser,
    @Param("projectId") projectId: string,
    // UX phase B7: ageGroup KID with the switch on (role-body.pipe.ts).
    @Body(AddRoleBodyPipe) body: AddRoleWrite,
  ): Promise<RoleView> {
    return this.projects.addRole(user.userId, projectId, body);
  }

  // ===========================================================================
  // Submit for review — Sprint 3.
  // POST is correct REST semantics for a state transition: idempotency is
  // enforced server-side (a second submit on the same DRAFT throws 409,
  // a submit on PENDING_REVIEW throws 409 — clients never see a partial
  // success). The path is verb-shaped because submit is an action, not a
  // resource — same convention used by /verifications/:id/approve.
  //
  // UX phase B5: an optional body carries the publish screen's tick; no body
  // (old builds) is still accepted.
  // ===========================================================================
  @Post(":id/submit")
  async submit(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
    @Body(new ZodValidationPipe(SubmitProjectInputSchema))
    body: SubmitProjectInput,
  ): Promise<ProjectView> {
    return this.projects.submit(user.userId, id, body);
  }

  /**
   * ON-SET Phase 7 — bring back the roles the apply-deadline sweep closed,
   * against a new future deadline.
   *
   * Its own route rather than a PATCH because PATCH is gated to
   * DRAFT/REJECTED, and extending a deadline is by definition something you
   * do to a live casting call.
   */
  /** Q2.7 (QA P-24): discard a DRAFT or REJECTED project. 409 otherwise. */
  @Delete(":id")
  @HttpCode(204)
  async remove(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
  ): Promise<void> {
    await this.projects.deleteDraft(user.userId, id);
  }

  /**
   * ON-SET Phase 9 — wrap a published project.
   *
   * A POST rather than a PATCH for the same reason as submit: PATCH is gated
   * to DRAFT/REJECTED, and closing is by definition something you do to a
   * live casting call. 200 rather than the Nest default 201 — nothing is
   * created, the project comes back mutated.
   *
   * 409 PROJECT_HAS_LIVE_BOOKINGS when an ISSUED or ACCEPTED booking is in
   * the way, carrying the blocking bookings in `params` so the client names
   * them instead of saying "something".
   */
  @Post(":id/close")
  @HttpCode(200)
  async close(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
  ): Promise<ProjectView> {
    return this.projects.close(user.userId, id);
  }

  /**
   * UX phase B3b — archive a live project back to drafts (off discovery,
   * re-published through submit). 200 with the project; an archived draft
   * answers 200 unchanged. 409 PROJECT_HAS_LIVE_BOOKINGS as for close, 409
   * PROJECT_INVALID_TRANSITION from any other state.
   */
  @Post(":id/archive")
  @HttpCode(200)
  async archive(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
  ): Promise<ProjectView> {
    return this.projects.archive(user.userId, id);
  }

  /**
   * ON-SET Phase 9 — one-shot upload URL for this project's cover.
   *
   * The response deliberately carries no public URL: the client uploads to
   * `uploadUrl`, then hands `key` back through PATCH /projects/:id, and the
   * server is the only thing that ever turns a key into a stored link.
   */
  @Post(":id/cover-url")
  @HttpCode(200)
  async createCoverUrl(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
    @Body(new ZodValidationPipe(CreateProjectCoverUrlInputSchema))
    body: CreateProjectCoverUrlInput,
  ): Promise<ProjectCoverUrlView> {
    return this.projects.createCoverUploadUrl(user.userId, id, body);
  }

  @Post(":id/reopen-applications")
  // 200, not the Nest default 201: nothing is created here. Matches the
  // approve/reject convention on the admin controllers — a POST-as-action
  // that mutates an existing resource and returns it.
  @HttpCode(200)
  async reopenApplications(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
    @Body(new ZodValidationPipe(ReopenApplicationsInputSchema))
    body: ReopenApplicationsInput,
  ): Promise<ProjectView> {
    return this.projects.reopenApplications(user.userId, id, body);
  }
}
