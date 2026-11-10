import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
} from "@nestjs/common";

import {
  CreateApplicationNoteInput as CreateApplicationNoteInputSchema,
  type ApplicationNoteListResult,
  type ApplicationNoteView,
  type CreateApplicationNoteInput,
} from "@shared";

import {
  CurrentUser,
  type AuthUser,
} from "../../common/decorators/current-user.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";

import { ApplicationNoteService } from "./application-note.service";

// =============================================================================
// ApplicationNoteController — R-16, the producer's private notes.
// -----------------------------------------------------------------------------
// Same prefix as the producer application surface (`/v1/applications/:id`).
//   GET    /v1/applications/:applicationId/notes           — newest first
//   POST   /v1/applications/:applicationId/notes           — { body }
//   DELETE /v1/applications/:applicationId/notes/:noteId   — 204
// Producer only; 404 unless the caller owns the application's project.
// =============================================================================
@RoleScope("PRODUCER")
@Controller({ path: "applications/:applicationId/notes", version: "1" })
@Roles("PRODUCER")
export class ApplicationNoteController {
  constructor(private readonly notes: ApplicationNoteService) {}

  @Get()
  async list(
    @CurrentUser() user: AuthUser,
    @Param("applicationId") applicationId: string,
  ): Promise<ApplicationNoteListResult> {
    return this.notes.list(user.userId, applicationId);
  }

  @Post()
  async create(
    @CurrentUser() user: AuthUser,
    @Param("applicationId") applicationId: string,
    @Body(new ZodValidationPipe(CreateApplicationNoteInputSchema))
    body: CreateApplicationNoteInput,
  ): Promise<ApplicationNoteView> {
    return this.notes.create(user.userId, applicationId, body);
  }

  @Delete(":noteId")
  @HttpCode(204)
  async remove(
    @CurrentUser() user: AuthUser,
    @Param("applicationId") applicationId: string,
    @Param("noteId") noteId: string,
  ): Promise<void> {
    await this.notes.remove(user.userId, applicationId, noteId);
  }
}
