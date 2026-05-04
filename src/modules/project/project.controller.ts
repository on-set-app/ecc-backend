import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';

import {
  CreateProjectInput as CreateProjectInputSchema,
  ListMyProjectsQuery as ListMyProjectsQuerySchema,
  UpdateProjectInput as UpdateProjectInputSchema,
  type CreateProjectInput,
  type ListMyProjectsQuery,
  type ProjectView,
  type UpdateProjectInput,
} from '@shared';

import { CurrentUser, type AuthUser } from '../../common/decorators/current-user.decorator';
import { RoleScope } from '../../common/decorators/role-scope.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';

import { ProjectService } from './project.service';

// =============================================================================
// Producer-side project endpoints. Sprint 1 surface only — submit / close /
// admin moderation land in Sprint 3.
// =============================================================================
@RoleScope('PRODUCER')
@Controller({ path: 'projects', version: '1' })
@Roles('PRODUCER')
export class ProjectController {
  constructor(private readonly projects: ProjectService) {}

  @Post()
  async create(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(CreateProjectInputSchema)) body: CreateProjectInput,
  ): Promise<ProjectView> {
    return this.projects.createForUser(user.userId, body);
  }

  @Get('me')
  async listMine(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(ListMyProjectsQuerySchema)) query: ListMyProjectsQuery,
  ): Promise<ProjectView[]> {
    return this.projects.listMine(user.userId, query);
  }

  @Get(':id')
  async getOne(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
  ): Promise<ProjectView> {
    return this.projects.getOne(user.userId, id);
  }

  @Patch(':id')
  async update(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(UpdateProjectInputSchema)) body: UpdateProjectInput,
  ): Promise<ProjectView> {
    return this.projects.update(user.userId, id, body);
  }
}
