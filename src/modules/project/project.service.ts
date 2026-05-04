import { Injectable } from '@nestjs/common';

import type {
  CreateProjectInput,
  ListMyProjectsQuery,
  ProjectView,
  UpdateProjectInput,
} from '@shared';

import { ForbiddenError, NotFoundError } from '../../common/errors/app-error';
import {
  ProducerProfileRequiredError,
  ProjectNotEditableError,
  ProjectNotVisibleError,
} from '../../common/errors/domain-errors';
import { ProducerRepository } from '../producer/producer.repository';

import { toProjectView, type ProjectWithRoles } from './project.mapper';
import { ProjectRepository } from './project.repository';

// =============================================================================
// ProjectService — Sprint 1 scope: create / list / read / update DRAFT.
// State-machine guards (submit, approve, reject, role frozen-fields) land
// in Sprint 2/3, at which point we'll re-inject PrismaService for the
// transactional approve flow.
// =============================================================================
@Injectable()
export class ProjectService {
  constructor(
    private readonly repo: ProjectRepository,
    private readonly producers: ProducerRepository,
  ) {}

  /**
   * Open a DRAFT project for the actor. Requires the actor to have a
   * producer profile; verification is NOT required at create-time so
   * onboarding stays frictionless. Submit-time check enforces verification.
   */
  async createForUser(userId: string, input: CreateProjectInput): Promise<ProjectView> {
    const producer = await this.producers.findByUserId(userId);
    if (!producer) {
      throw new ProducerProfileRequiredError('Producer profile required to create projects');
    }
    const created = await this.repo.create({
      producer: { connect: { id: producer.id } },
      titleAr: input.titleAr,
      titleEn: input.titleEn ?? null,
      type: input.type,
      descriptionAr: input.descriptionAr,
      descriptionEn: input.descriptionEn ?? null,
      city: input.city,
      governorate: input.governorate,
      shootStart: input.shootStart ? new Date(input.shootStart) : null,
      shootEnd: input.shootEnd ? new Date(input.shootEnd) : null,
    });
    // Roles are loaded post-create as []; toProjectView handles the empty array.
    return toProjectView(created as ProjectWithRoles);
  }

  /**
   * Patch a project. Allowed only on DRAFT. PENDING_REVIEW is locked
   * (admin must act); PUBLISHED freezes the body; CLOSED is terminal.
   * REJECTED → DRAFT auto-bump + apply patch lands in Sprint 3.
   */
  async update(
    userId: string,
    projectId: string,
    input: UpdateProjectInput,
  ): Promise<ProjectView> {
    const project = await this.expectOwnership(userId, projectId);
    if (project.status !== 'DRAFT') {
      throw new ProjectNotEditableError(
        `Project not editable while ${project.status.toLowerCase()}`,
      );
    }
    const updated = await this.repo.update(project.id, this.toPatchData(input));
    return toProjectView(updated);
  }

  /** Producer dashboard list — own projects, newest first. */
  async listMine(userId: string, query: ListMyProjectsQuery): Promise<ProjectView[]> {
    const producer = await this.producers.findByUserId(userId);
    if (!producer) {
      throw new ProducerProfileRequiredError('Producer profile required');
    }
    const rows = await this.repo.listForProducer(producer.id, { status: query.status });
    return rows.map(toProjectView);
  }

  /**
   * Read one. Owner sees any status; non-owner only sees PUBLISHED or
   * CLOSED (CLOSED stays visible so applicants see what happened).
   */
  async getOne(userId: string | undefined, projectId: string): Promise<ProjectView> {
    const project = await this.repo.findById(projectId);
    if (!project) throw new NotFoundError('Project not found');

    const ownerProducer = userId ? await this.producers.findByUserId(userId) : null;
    const isOwner = ownerProducer !== null && ownerProducer.id === project.producerId;

    if (!isOwner && project.status !== 'PUBLISHED' && project.status !== 'CLOSED') {
      throw new ProjectNotVisibleError('Project is not yet public');
    }
    return toProjectView(project);
  }

  // ===========================================================================
  // Helpers
  // ===========================================================================

  /**
   * Loads + asserts ownership in one round trip. Throws NotFoundError
   * when missing, ForbiddenError when the actor isn't the producer.
   * (We don't leak existence to non-owners — same status-code as missing.)
   */
  protected async expectOwnership(
    userId: string,
    projectId: string,
  ): Promise<ProjectWithRoles> {
    const producer = await this.producers.findByUserId(userId);
    if (!producer) {
      throw new ForbiddenError('Producer profile required');
    }
    const project = await this.repo.findById(projectId);
    if (!project) throw new NotFoundError('Project not found');
    if (project.producerId !== producer.id) {
      // Surface as 404 so we don't leak existence of other producers' drafts.
      throw new NotFoundError('Project not found');
    }
    return project;
  }

  private toPatchData(input: UpdateProjectInput): Parameters<ProjectRepository['update']>[1] {
    const data: Parameters<ProjectRepository['update']>[1] = {};
    if (input.titleAr !== undefined) data.titleAr = input.titleAr;
    if (input.titleEn !== undefined) data.titleEn = input.titleEn ?? null;
    if (input.type !== undefined) data.type = input.type;
    if (input.descriptionAr !== undefined) data.descriptionAr = input.descriptionAr;
    if (input.descriptionEn !== undefined) data.descriptionEn = input.descriptionEn ?? null;
    if (input.city !== undefined) data.city = input.city;
    if (input.governorate !== undefined) data.governorate = input.governorate;
    if (input.shootStart !== undefined) {
      data.shootStart = input.shootStart === null ? null : new Date(input.shootStart);
    }
    if (input.shootEnd !== undefined) {
      data.shootEnd = input.shootEnd === null ? null : new Date(input.shootEnd);
    }
    return data;
  }

}
