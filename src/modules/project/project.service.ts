import { Injectable } from '@nestjs/common';

import type {
  AddRoleInput,
  CreateProjectInput,
  ListMyProjectsQuery,
  ProjectView,
  RoleView,
  UpdateProjectInput,
  UpdateRoleInput,
} from '@shared';

import { ForbiddenError, NotFoundError } from '../../common/errors/app-error';
import {
  ProducerProfileRequiredError,
  ProjectNotEditableError,
  RoleNotDeletableError,
  RoleNotEditableError,
} from '../../common/errors/domain-errors';
import { ProducerRepository } from '../producer/producer.repository';

import { toProjectView, toRoleView, type ProjectWithRoles } from './project.mapper';
import { ProjectRepository } from './project.repository';
import { RoleRepository, type RoleWithProject } from './role.repository';

// =============================================================================
// ProjectService — Sprint 1 + 2 scope.
//   Sprint 1: create / list / read / update DRAFT.
//   Sprint 2: nested role CRUD with state-machine guards (DRAFT-only for
//             ADD/PATCH/DELETE; close-role lands in Sprint 4).
// State machine for submit / approve / reject / role-frozen lands in Sprint 3,
// at which point we'll re-inject PrismaService for the transactional approve.
// =============================================================================
@Injectable()
export class ProjectService {
  constructor(
    private readonly repo: ProjectRepository,
    private readonly roles: RoleRepository,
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
    // Repo returns ProjectWithRoles (empty array) — no cast needed.
    return toProjectView(created);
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
    // Re-validate shoot dates against merged DB state — the Zod refine on
    // UpdateProjectInput only catches mismatches when both fields appear in
    // the same patch. A producer could otherwise smuggle an invalid pair
    // across two patches (set start, then set end < existing start).
    this.assertMergedShootDates(project, input);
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
   * Read one — Sprint 1 surface is producer-only. Owner sees any status.
   *
   * Non-owner reads of PUBLISHED projects are NOT exposed here. When Sprint 3
   * adds a talent feed, a separate PublicProjectController will handle the
   * "anyone can read PUBLISHED + CLOSED" path with its own dedicated service
   * method so the visibility logic is exercised by real production traffic
   * rather than living as dead branches behind a producer-only gate.
   */
  async getOne(userId: string, projectId: string): Promise<ProjectView> {
    const project = await this.expectOwnership(userId, projectId);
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

  /**
   * Cross-state shoot-date check. Computes the merged (DB ⊕ patch) values
   * and rejects pairs where end < start. We surface this as
   * ProjectNotEditableError (409) since it's a logical-state conflict, not a
   * shape-level validation failure (those return 400 via Zod).
   */
  private assertMergedShootDates(
    project: ProjectWithRoles,
    input: UpdateProjectInput,
  ): void {
    const mergedStart =
      input.shootStart === undefined
        ? project.shootStart
        : input.shootStart === null
          ? null
          : new Date(input.shootStart);
    const mergedEnd =
      input.shootEnd === undefined
        ? project.shootEnd
        : input.shootEnd === null
          ? null
          : new Date(input.shootEnd);
    if (mergedStart && mergedEnd && mergedEnd.getTime() < mergedStart.getTime()) {
      throw new ProjectNotEditableError(
        'shootEnd must be on or after shootStart (merged with existing values)',
      );
    }
  }

  // ===========================================================================
  // Role mutations — Sprint 2
  // ---------------------------------------------------------------------------
  // Roles are part of the Project aggregate. Every mutation:
  //   1. Loads the role + parent project in one query (RoleRepository)
  //   2. Asserts the actor owns the parent project
  //   3. Asserts the parent project is in a state that allows the mutation
  //      (Sprint 2: DRAFT only)
  //   4. Performs the write and returns the fresh row
  //
  // Sprint 4 adds close-role (closedAt set on PUBLISHED) which has its own
  // dedicated method — this keeps the gating per-action, not per-field.
  // ===========================================================================

  /**
   * Attach a new role to a DRAFT project. Adding a role is a structural
   * edit to the project body, so the project status guard (DRAFT) applies.
   */
  async addRole(
    userId: string,
    projectId: string,
    input: AddRoleInput,
  ): Promise<RoleView> {
    const project = await this.expectOwnership(userId, projectId);
    if (project.status !== 'DRAFT' || project.rolesFrozen) {
      throw new ProjectNotEditableError(
        `Cannot add role while project is ${project.status.toLowerCase()}`,
      );
    }
    const created = await this.roles.create({
      project: { connect: { id: project.id } },
      titleAr: input.titleAr,
      titleEn: input.titleEn ?? null,
      headcount: input.headcount,
      gender: input.gender ?? null,
      ageMin: input.ageMin ?? null,
      ageMax: input.ageMax ?? null,
      category: input.category,
      requiredSkills: input.requiredSkills,
      dialects: input.dialects,
      payStatus: input.payStatus,
      payAmountEgp: input.payAmountEgp ?? null,
      descriptionAr: input.descriptionAr,
      descriptionEn: input.descriptionEn ?? null,
    });
    return toRoleView(created);
  }

  /**
   * Patch a role. Allowed only when the parent project is DRAFT and not
   * rolesFrozen. Cross-field invariants (ageMin/ageMax, payStatus/amount)
   * are re-validated against merged DB state — see assertMergedRoleInvariants.
   */
  async updateRole(
    userId: string,
    roleId: string,
    input: UpdateRoleInput,
  ): Promise<RoleView> {
    // RoleWithProject is the role row with the parent project joined on
    // `.project` — fields are flat, not nested under `role`.
    const role = await this.expectRoleOwnership(userId, roleId);
    if (role.project.status !== 'DRAFT' || role.project.rolesFrozen) {
      throw new RoleNotEditableError(
        `Role not editable while project is ${role.project.status.toLowerCase()}`,
      );
    }
    this.assertMergedRoleInvariants(role, input);
    const updated = await this.roles.update(role.id, this.toRolePatchData(input));
    return toRoleView(updated);
  }

  /**
   * Hard-delete a role. Allowed only on DRAFT projects — once a project
   * has been submitted or published, role removal must use close-role
   * (Sprint 4) so applicants see a closedAt rather than a 404.
   */
  async deleteRole(userId: string, roleId: string): Promise<void> {
    const role = await this.expectRoleOwnership(userId, roleId);
    if (role.project.status !== 'DRAFT' || role.project.rolesFrozen) {
      throw new RoleNotDeletableError(
        `Role cannot be deleted while project is ${role.project.status.toLowerCase()} — close it instead`,
      );
    }
    await this.roles.delete(role.id);
  }

  // ===========================================================================
  // Role helpers
  // ===========================================================================

  /**
   * Loads a role + parent project and asserts the actor is the owning
   * producer. 404 (not 403) on non-owner so we don't leak the existence of
   * other producers' role ids — same tactic used for project ownership.
   */
  private async expectRoleOwnership(
    userId: string,
    roleId: string,
  ): Promise<RoleWithProject> {
    const producer = await this.producers.findByUserId(userId);
    if (!producer) {
      throw new ForbiddenError('Producer profile required');
    }
    const role = await this.roles.findByIdWithProject(roleId);
    if (!role) throw new NotFoundError('Role not found');
    if (role.project.producerId !== producer.id) {
      throw new NotFoundError('Role not found');
    }
    return role;
  }

  /**
   * Build the Prisma update payload from a role patch. Mirrors the shape of
   * the Zod schema — null clears, undefined leaves alone.
   */
  private toRolePatchData(input: UpdateRoleInput): Parameters<RoleRepository['update']>[1] {
    const data: Parameters<RoleRepository['update']>[1] = {};
    if (input.titleAr !== undefined) data.titleAr = input.titleAr;
    if (input.titleEn !== undefined) data.titleEn = input.titleEn ?? null;
    if (input.headcount !== undefined) data.headcount = input.headcount;
    if (input.gender !== undefined) data.gender = input.gender;
    if (input.ageMin !== undefined) data.ageMin = input.ageMin;
    if (input.ageMax !== undefined) data.ageMax = input.ageMax;
    if (input.category !== undefined) data.category = input.category;
    if (input.requiredSkills !== undefined) data.requiredSkills = { set: input.requiredSkills };
    if (input.dialects !== undefined) data.dialects = { set: input.dialects };
    if (input.payStatus !== undefined) data.payStatus = input.payStatus;
    if (input.payAmountEgp !== undefined) data.payAmountEgp = input.payAmountEgp;
    if (input.descriptionAr !== undefined) data.descriptionAr = input.descriptionAr;
    if (input.descriptionEn !== undefined) data.descriptionEn = input.descriptionEn ?? null;
    return data;
  }

  /**
   * Cross-state role invariant check. The Zod refines on UpdateRoleInput
   * only see the patch — invariants that span (DB ⊕ patch) live here:
   *
   *   1. ageMin <= ageMax across merged values
   *   2. payAmountEgp must be cleared when payStatus is non-PAID across
   *      merged values (i.e. flipping payStatus alone is rejected if the DB
   *      still has a payAmountEgp).
   *
   * Surface as RoleNotEditableError (409) — same severity as the within-patch
   * Zod failures, but caught at runtime instead of at schema-parse time.
   */
  private assertMergedRoleInvariants(
    role: RoleWithProject,
    input: UpdateRoleInput,
  ): void {
    // Both branches resolve to `Int | null` (never undefined): DB columns
    // are non-undefined by Prisma's type, and the patch-side null/value
    // path drops `undefined` via the input.x === undefined branch.
    const mergedAgeMin = input.ageMin === undefined ? role.ageMin : input.ageMin;
    const mergedAgeMax = input.ageMax === undefined ? role.ageMax : input.ageMax;
    if (mergedAgeMin !== null && mergedAgeMax !== null && mergedAgeMin > mergedAgeMax) {
      throw new RoleNotEditableError('ageMax must be on or after ageMin');
    }
    const mergedPayStatus =
      input.payStatus === undefined ? role.payStatus : input.payStatus;
    const mergedPayAmount =
      input.payAmountEgp === undefined ? role.payAmountEgp : input.payAmountEgp;
    if (mergedPayStatus !== 'PAID' && mergedPayAmount !== null) {
      throw new RoleNotEditableError(
        'payAmountEgp must be cleared when payStatus is not PAID',
      );
    }
  }
}
