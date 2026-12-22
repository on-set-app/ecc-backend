import { Injectable } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import type {
  ProducerProfile,
  ProjectStatus,
  RoleAgeGroup,
} from "@prisma/client";
import { ulid } from "ulid";

import {
  Events,
  CreateProjectCoverUrlInput,
  PROJECT_COVER_KEY_SEGMENT,
  ProjectCoverUrlView,
  CLOSE_BLOCKERS_NAMED_MAX,
  CreateProjectInput,
  LIVE_APPLICATION_STATUSES,
  LIVE_BOOKING_STATUSES,
  ListMyProjectsQuery,
  MarkApplicationsSeenInput,
  MarkApplicationsSeenResult,
  ProjectStats,
  ProjectView,
  ReopenApplicationsInput,
  RoleView,
  UpdateProjectInput,
  type SubmitProjectInput,
  type RoleSkillsUpdatedPayload,
  type ProjectDatesChangedPayload,
  ShootModes,
  type ProjectType,
  ROLE_AGE_BELOW_ADULT_MESSAGE,
  roleAgeBelowAdultIssue,
  deriveShootWindow,
  hasApplyDeadlinePassed,
  hasShootEnded,
  isAdultAgeRangeValid,
  isProjectCityValid,
  KID_ROLE_AGE_MAX,
  kidRoleAgeIssue,
  normalizeShootDays,
  ProjectActions,
  type ProjectAction,
  type ProjectPermission,
} from "@shared";

import { redactContactDetails } from "../../common/anti-leakage/anti-leakage";
import {
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "../../common/errors/app-error";
import {
  MediaUploadMissingError,
  ProducerProfileRequiredError,
  ProjectCityInvalidError,
  ProjectCoverKeyInvalidError,
  ProjectHasLiveBookingsError,
  ProjectLocationRequiredError,
  ProjectShootDatesRequiredError,
  ProjectInvalidTransitionError,
  ProjectNotEditableError,
  ProjectNothingToReopenError,
  ProjectNotDeletableError,
  ProjectRequiresRoleError,
  ProjectRoleDeadlinePassedError,
  RoleAgeBelowAdultError,
  RoleKidAgeRangeError,
  RoleNotClosableError,
  RoleNotDeletableError,
  RoleNotEditableError,
  RoleNotReopenableError,
} from "../../common/errors/domain-errors";
import { R2Service } from "../../infra/media/r2.service";
import { consentWrite } from "../consent/consent-write";
import { GuardianMinors } from "../guardian/guardian-minors";
import { kidRoleOwnerNotVerified } from "../guardian/kid-role-owner";
import { isKidRole, producerVerifiedNow } from "../guardian/minor-reach";
import { ProducerRepository } from "../producer/producer.repository";
import {
  permissionOf,
  ProjectAccessService,
} from "../project-team/project-access.service";
import { ProjectTypeInvalidError } from "../project-type-taxonomy/project-type.errors";
import { ProjectTypeTaxonomyService } from "../project-type-taxonomy/project-type-taxonomy.service";

import { acceptsNewRoles, isRoleDeadlinePassed } from "./add-role.rules";
import {
  assertDeadlineChange,
  assertDeadlineForSubmit,
  assertDeadlineIfSet,
} from "./apply-deadline.rules";
import { ProjectPermissionDeniedError } from "../project-team/project-team.errors";
import { isArchivedDraft, isClosable } from "./project-lifecycle.rules";
import {
  toProjectView,
  toRoleView,
  type ProjectWithRoles,
} from "./project.mapper";
import {
  plannedTypeOnCreate,
  plannedTypeOnUpdate,
  type PlannedProjectType,
} from "./project-type-choice";
import {
  ProjectRepository,
  type LiveBookingBlocker,
} from "./project.repository";
import { roleCriteriaChanged, roleCriteriaColumns } from "./role-criteria";
import type { AddRoleWrite, UpdateRoleWrite } from "./role-body.pipe";
import { RoleRepository, type RoleWithProject } from "./role.repository";
import { emitSettled } from "../../common/events/emit-settled";

/** Mirrors MEDIA_ALLOWED_IMAGE_TYPES, which the cover input already enums. */
const COVER_EXTENSIONS: Record<
  CreateProjectCoverUrlInput["contentType"],
  string
> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

// =============================================================================
// ProjectService — Sprint 1 + 2 + 3 scope.
//   Sprint 1: create / list / read / update DRAFT.
//   Sprint 2: nested role CRUD with state-machine guards (DRAFT-only for
//             ADD/PATCH/DELETE; close-role lands in Sprint 4).
//   Sprint 3: submit (producer) + approve / reject (admin) + REJECTED→DRAFT
//             auto-bump on update. Approve atomically flips the producer's
//             canSearchTalent + firstProjectApprovedAt flags inside the same
//             transaction as the project status update.
// =============================================================================
@Injectable()
export class ProjectService {
  constructor(
    private readonly repo: ProjectRepository,
    private readonly roles: RoleRepository,
    private readonly producers: ProducerRepository,
    private readonly events: EventEmitter2,
    // ON-SET Phase 9 — cover images. The producer's presign path lives here
    // rather than in MediaService: that controller is @Roles('TALENT') at
    // the controller level and mints `talent/{talentId}/…` keys, and
    // widening it to a second actor class would put two ownership models
    // behind one route. A cover is part of the project aggregate, so its
    // presign is guarded by the same ownership check as every other write
    // to that project.
    private readonly r2: R2Service,
    // Round 4 set 3: the admin-managed project types a project is checked
    // against (contract §3.3).
    private readonly projectTypes: ProjectTypeTaxonomyService,
    // UX phase B6: the owner or a team member whose permission allows it.
    private readonly access: ProjectAccessService,
    // UX phase B7: roles for guardian-managed minors.
    private readonly guardianMinors: GuardianMinors,
  ) {}

  /**
   * Mint a one-shot upload URL for this project's cover.
   *
   * Editable-state gated exactly like the patch that will store the key —
   * a producer cannot even begin uploading a cover onto a project that is
   * already under review or published, which is what makes "the admin who
   * approved it saw this image" a fact rather than a hope.
   */
  async createCoverUploadUrl(
    userId: string,
    projectId: string,
    input: CreateProjectCoverUrlInput,
  ): Promise<ProjectCoverUrlView> {
    const { project } = await this.expectProjectAccess(
      userId,
      projectId,
      ProjectActions.PROJECT_EDIT,
    );
    this.assertCoverEditable(project.status);
    const ext = COVER_EXTENSIONS[input.contentType];
    const key = `project/${project.id}/${PROJECT_COVER_KEY_SEGMENT}/${ulid()}.${ext}`;
    const presigned = await this.r2.createPresignedPut({
      key,
      contentType: input.contentType,
      contentLength: input.sizeBytes,
    });
    // publicUrl is deliberately dropped here — see ProjectCoverUrlView.
    return {
      key: presigned.key,
      uploadUrl: presigned.uploadUrl,
      headers: presigned.headers,
      expiresAt: presigned.expiresAt.toISOString(),
    };
  }

  /**
   * The states `update()` accepts. PUBLISHED included (QA 2026-11-02): the
   * presign used to refuse a live project while PATCH coverKey accepted one,
   * so the cover changed without review. Now both accept it and the PATCH
   * sends the project back to review.
   */
  private assertCoverEditable(status: ProjectStatus): void {
    if (status !== "DRAFT" && status !== "REJECTED" && status !== "PUBLISHED") {
      throw new ProjectNotEditableError(
        `Cover not editable while project is ${status.toLowerCase()}`,
      );
    }
  }

  /**
   * Turn a presigned key back into the stored public URL, refusing anything
   * that is not this project's own cover prefix. The client only ever hands
   * back a key it was given; a key naming another project — or naming a
   * talent's media — is a request to publish an object this producer does
   * not own.
   */
  private async coverUrlFromKey(
    projectId: string,
    key: string,
  ): Promise<string> {
    const prefix = `project/${projectId}/${PROJECT_COVER_KEY_SEGMENT}/`;
    // `startsWith` alone would accept a traversal-ish suffix, so the
    // remainder must also be a single flat segment.
    const rest = key.startsWith(prefix) ? key.slice(prefix.length) : null;
    if (
      rest === null ||
      rest.length === 0 ||
      rest.includes("/") ||
      rest.startsWith(".")
    ) {
      throw new ProjectCoverKeyInvalidError(
        "Cover key does not belong to this project",
      );
    }
    // QA 2026-11-02: an arbitrary key under the prefix stored a cover URL
    // that 404s. The object must actually have been uploaded.
    const head = await this.r2.headObject(key);
    if (!head.exists) {
      throw new MediaUploadMissingError(
        "Upload not found",
        "Upload the cover to the presigned URL before saving it.",
      );
    }
    return this.r2.publicUrlFor(key);
  }

  /**
   * Open a DRAFT project for the actor. Requires the actor to have a
   * producer profile; verification is NOT required at create-time so
   * onboarding stays frictionless. Submit-time check enforces verification.
   */
  async createForUser(
    userId: string,
    rawInput: CreateProjectInput,
  ): Promise<ProjectView> {
    // Idempotent re-derivation — the schema already ran it, but the service
    // is the write path and must not depend on which caller parsed the body.
    const input = deriveShootWindow(rawInput);
    const producer = await this.producers.findByUserId(userId);
    if (!producer) {
      throw new ProducerProfileRequiredError(
        "Producer profile required to create projects",
      );
    }
    const planned = plannedTypeOnCreate(input);
    if (!planned) {
      // The schema refuses this already; the service is the write path.
      throw new ValidationError(
        "Request validation failed",
        "typeKey (or the legacy type) is required",
      );
    }
    const projectType = await this.resolveProjectType(planned);
    // Round 4 (G): a draft may open without a deadline (submit requires
    // one), but a deadline that is sent obeys the Cairo-day rules at once.
    assertDeadlineIfSet(
      {
        applyDeadline: toDateOrNull(input.applyDeadline),
        shootStart: toDateOrNull(input.shootStart),
      },
      new Date(),
    );
    const created = await this.repo.create({
      producer: { connect: { id: producer.id } },
      // Q1.3: a public casting call must not be a side door for contact
      // details — same redaction as chat, on create and on every patch.
      title: redactContactDetails(input.title),
      // Round 4 set 3: the key, and its legacyType for set-2 builds.
      type: projectType.type,
      typeEntry: { connect: { key: projectType.typeKey } },
      description: redactContactDetails(input.description),
      // Production round 2 (decision 6): optional until submit.
      city: input.city ?? null,
      governorate: input.governorate ?? null,
      // Accepted by the schema since Phase 8 and read by schedule, hub, the
      // booking reveal and the shoot-day notification — but never once
      // written. A producer typing the address got a silent no-op, and every
      // talent with an ACCEPTED booking got a blank where the app promised
      // the address. Fixed here and in toPatchData.
      addressLine: input.addressLine ?? null,
      shootStart: input.shootStart ? new Date(input.shootStart) : null,
      shootEnd: input.shootEnd ? new Date(input.shootEnd) : null,
      applyDeadline: input.applyDeadline ? new Date(input.applyDeadline) : null,
      shootMode: input.shootMode ?? ShootModes.Range,
      shootDays:
        input.shootMode === ShootModes.Days
          ? normalizeShootDays(input.shootDays ?? [])
          : [],
      lat: input.lat ?? null,
      lng: input.lng ?? null,
    });
    // Repo returns ProjectWithRoles (empty array) — no cast needed.
    return toProjectView(created);
  }

  /**
   * Patch a project body.
   *   - DRAFT      → patch applied directly.
   *   - REJECTED   → auto-bump to DRAFT, clear moderation metadata
   *                  (moderatedAt/By, rejectionReason), unfreeze roles, then
   *                  apply the patch in the same write. The producer can
   *                  start fixing whatever the moderator flagged without
   *                  needing a separate "resubmit" call.
   *   - PENDING_REVIEW / PUBLISHED / CLOSED → 409 ProjectNotEditableError;
   *                  the producer must wait for moderation, edit through
   *                  close-role (Sprint 4), or open a fresh project.
   */
  async update(
    userId: string,
    projectId: string,
    rawInput: UpdateProjectInput,
  ): Promise<ProjectView> {
    const input = deriveShootWindow(rawInput);
    const { project } = await this.expectProjectAccess(
      userId,
      projectId,
      ProjectActions.PROJECT_EDIT,
    );
    const isResubmittingFromRejection = project.status === "REJECTED";
    // Decision G (2026-09-15, QA P-44): a live casting call is editable.
    // Text goes back through moderation; dates, deadline, address and cover
    // apply at once, and applicants hear about a moved shoot.
    const isLive = project.status === "PUBLISHED";
    if (project.status !== "DRAFT" && !isResubmittingFromRejection && !isLive) {
      throw new ProjectNotEditableError(
        `Project not editable while ${project.status.toLowerCase()}`,
      );
    }
    // Re-validate shoot dates against merged DB state — the Zod refine on
    // UpdateProjectInput only catches mismatches when both fields appear in
    // the same patch. A producer could otherwise smuggle an invalid pair
    // across two patches (set start, then set end < existing start).
    this.assertShootModePatch(project, input);
    this.assertMergedShootDates(project, input);
    this.assertMergedCity(project, input);
    // Round 4 (G): the deadline rules run only when the deadline or the shoot
    // start moves (Cairo days), so a live project with a past or missing
    // legacy deadline keeps taking every other edit. Live → it is required.
    assertDeadlineChange(
      {
        applyDeadline: project.applyDeadline ?? null,
        shootStart: project.shootStart,
      },
      {
        applyDeadline: mergedDate(input.applyDeadline, project.applyDeadline),
        shootStart: mergedDate(input.shootStart, project.shootStart),
      },
      { required: isLive },
      new Date(),
    );
    const patch = this.toPatchData(input);
    // Round 4 set 3: the type moves only when the patch really changes it.
    const plannedType = plannedTypeOnUpdate(project, input);
    if (plannedType) {
      const next = await this.resolveProjectType(plannedType);
      patch.typeKey = next.typeKey;
      patch.type = next.type;
    }
    // Key → URL happens here, not in toPatchData, because it needs the
    // project id to check the prefix against.
    let nextCoverUrl: string | null | undefined;
    if (input.coverKey !== undefined) {
      nextCoverUrl =
        input.coverKey === null
          ? null
          : await this.coverUrlFromKey(project.id, input.coverKey);
      patch.coverUrl = nextCoverUrl;
    }
    if (isResubmittingFromRejection) {
      // Auto-bump: clear moderation metadata + return to DRAFT in the same
      // write. Roles are also unfrozen so the producer can patch role
      // composition before resubmitting.
      patch.status = "DRAFT";
      patch.rolesFrozen = false;
      patch.moderatedAt = null;
      patch.moderatedBy = null;
      patch.rejectionReason = null;
    }
    let datesMoved = false;
    if (isLive) {
      if (
        this.textChanged(project, input) ||
        plannedType !== null ||
        this.liveContentChanged(project, input, nextCoverUrl)
      ) {
        patch.status = "PENDING_REVIEW";
        patch.submittedAt = new Date();
        patch.moderatedAt = null;
        patch.moderatedBy = null;
        patch.rejectionReason = null;
      }
      datesMoved = this.shootDatesMoved(project, input);
    }
    // UX phase B3b: an archived draft still has its applicants; a moved
    // shoot reaches them as it would on the live call.
    if (isArchivedDraft(project)) {
      datesMoved = this.shootDatesMoved(project, input);
    }
    // Guarded on the status every decision above was made from: a close or
    // reject landing since the read turns into a 409, not a stale write.
    const updated = await this.repo.update(project.id, patch, {
      expectStatus: project.status,
    });
    if (datesMoved) await this.notifyApplicantsOfDateMove(updated);
    return toProjectView(updated);
  }

  /** Decision G: title or description differs from what is live (both stored redacted). */
  private textChanged(
    current: { title: string; description: string },
    input: { title?: string; description?: string },
  ): boolean {
    return (
      (input.title !== undefined &&
        redactContactDetails(input.title) !== current.title) ||
      (input.description !== undefined &&
        redactContactDetails(input.description) !== current.description)
    );
  }

  /**
   * QA 2026-11-02: the rest of what a live casting call publishes — its
   * cover (swapped or removed) and where it shoots. Any change goes back
   * through moderation like a text change. What kind of production it is
   * (round 4 set 3: its type key) is checked by the caller.
   */
  private liveContentChanged(
    current: ProjectWithRoles,
    input: UpdateProjectInput,
    nextCoverUrl: string | null | undefined,
  ): boolean {
    const differs = <T>(next: T | undefined, prev: T): boolean =>
      next !== undefined && next !== prev;
    return (
      differs(nextCoverUrl, current.coverUrl) ||
      differs(input.city, current.city) ||
      differs(input.governorate, current.governorate)
    );
  }

  /**
   * Round 4 set 3: the key to store, and its legacyType. A key the client
   * named must be live (PROJECT_TYPE_INVALID otherwise); a legacy value's
   * mapped key is taken whatever its state.
   */
  private async resolveProjectType(
    planned: PlannedProjectType,
  ): Promise<{ typeKey: string; type: ProjectType }> {
    const entry = planned.checked
      ? await this.projectTypes.settable(planned.key)
      : await this.projectTypes.entry(planned.key);
    if (!entry) throw new ProjectTypeInvalidError(planned.key, false);
    return { typeKey: entry.key, type: entry.legacyType };
  }

  /**
   * City and governorate can move in separate patches; check the pair.
   * Decision 6: either may still be unset on a draft. No city → nothing to
   * check; a city with no governorate yet → taxonomy membership only.
   */
  private assertMergedCity(
    project: ProjectWithRoles,
    input: UpdateProjectInput,
  ): void {
    if (input.city === undefined && input.governorate === undefined) return;
    const city = input.city ?? project.city;
    const governorate = input.governorate ?? project.governorate;
    if (city !== null && !isProjectCityValid(city, governorate)) {
      throw new ProjectCityInvalidError(
        "city must be a city of the project's governorate",
      );
    }
  }

  private shootDatesMoved(
    project: ProjectWithRoles,
    input: UpdateProjectInput,
  ): boolean {
    const moved = (field: "shootStart" | "shootEnd"): boolean => {
      const value = input[field];
      if (value === undefined) return false;
      const next = value === null ? null : new Date(value).getTime();
      const prev = project[field]?.getTime() ?? null;
      return next !== prev;
    };
    // A DAYS project can move a middle day without touching either bound —
    // the applicant's plans changed all the same.
    const daysMoved =
      input.shootDays !== undefined &&
      normalizeShootDays(input.shootDays).join(",") !==
        project.shootDays.join(",");
    return moved("shootStart") || moved("shootEnd") || daysMoved;
  }

  /**
   * Production round 1: on a DAYS project the window is derived from the
   * days, so a patch that moves shootStart/shootEnd without restating the
   * mode would leave the two out of step. The client must either send the
   * days (shootMode DAYS) or switch the project to RANGE.
   */
  private assertShootModePatch(
    project: ProjectWithRoles,
    input: UpdateProjectInput,
  ): void {
    const touchesWindow =
      input.shootStart !== undefined || input.shootEnd !== undefined;
    if (
      project.shootMode === ShootModes.Days &&
      input.shootMode === undefined &&
      touchesWindow
    ) {
      throw new ValidationError(
        "Request validation failed",
        "shootStart/shootEnd are derived from shootDays — send shootMode with the patch",
      );
    }
  }

  private async notifyApplicantsOfDateMove(
    project: ProjectWithRoles,
  ): Promise<void> {
    const recipients = await this.repo.findLiveApplicants(project.id);
    if (recipients.length === 0) return;
    // UX phase B6: the project's company, whoever on its team moved the dates.
    const producer = await this.producers.findById(project.producerId);
    const payload: ProjectDatesChangedPayload = {
      projectId: project.id,
      projectTitle: project.title,
      producerCompanyName: producer?.companyName ?? "",
      shootStart: project.shootStart?.toISOString() ?? null,
      shootEnd: project.shootEnd?.toISOString() ?? null,
      recipients,
    };
    await emitSettled(this.events, Events.ProjectDatesChanged, payload);
  }

  /**
   * Q2.7 (QA P-24): discard a draft. Only DRAFT and REJECTED — anything that
   * reached moderation or went live keeps its record (close it instead).
   */
  async deleteDraft(userId: string, projectId: string): Promise<void> {
    const { project } = await this.expectProjectAccess(
      userId,
      projectId,
      ProjectActions.PROJECT_DELETE,
    );
    if (project.status !== "DRAFT" && project.status !== "REJECTED") {
      throw new ProjectNotEditableError(
        `Only drafts can be deleted (project is ${project.status.toLowerCase()})`,
      );
    }
    // QA 2026-11-02 (P0): a draft that was once live, or that holds any
    // application, carries other people's history. Close it instead.
    if (project.firstPublishedAt !== null) {
      throw this.notDeletable("EVER_PUBLISHED");
    }
    const deleted = await this.repo.softDeleteDraft(project.id);
    if (!deleted) throw this.notDeletable("HAS_APPLICATIONS");
  }

  private notDeletable(
    reason: "EVER_PUBLISHED" | "HAS_APPLICATIONS",
  ): ProjectNotDeletableError {
    return new ProjectNotDeletableError(
      "Project cannot be deleted",
      "This project was published or has applications — close it instead",
      { reason },
    );
  }

  /**
   * Producer dashboard list — own projects and, since UX phase B6, the
   * projects the caller is a team member of. Newest first; each row says what
   * the caller holds on it.
   */
  async listMine(
    userId: string,
    query: ListMyProjectsQuery,
  ): Promise<ProjectView[]> {
    const producer = await this.producers.findByUserId(userId);
    if (!producer) {
      throw new ProducerProfileRequiredError("Producer profile required");
    }
    const memberIds = (
      await this.access.memberProjects(userId, ProjectActions.PROJECT_VIEW)
    ).map((p) => p.id);
    const rows = await this.repo.listForUser(
      userId,
      memberIds.length > 0
        ? { OR: [{ producerId: producer.id }, { id: { in: memberIds } }] }
        : { producerId: producer.id },
      { status: query.status },
    );
    return rows.flatMap((row) => {
      const myPermission = permissionOf(userId, row);
      return myPermission === null
        ? []
        : [
            {
              ...toProjectView(row),
              myPermission,
              ownerName: row.producer.companyName,
            },
          ];
    });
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
    const { project, permission, producer } = await this.expectProjectAccess(
      userId,
      projectId,
      ProjectActions.PROJECT_VIEW,
    );
    const owner =
      project.producerId === producer.id
        ? producer
        : await this.producers.findById(project.producerId);
    return {
      ...toProjectView(project),
      myPermission: permission,
      ...(owner ? { ownerName: owner.companyName } : {}),
    };
  }

  // ===========================================================================
  // Sprint 3 — submit + admin moderation + auto-bump
  // ---------------------------------------------------------------------------
  // State machine (DRAFT is the only mutable state for the producer; all
  // other transitions go through these methods):
  //
  //              ┌─── submit ────────►  PENDING_REVIEW
  //              │                            │
  //   DRAFT ────┤                          approve   reject
  //     ▲       │                            │         │
  //     │       │                            ▼         ▼
  //     └─ update (REJECTED auto-bump) ◄ REJECTED ◄ PUBLISHED ─► CLOSED
  //                                              ▲
  //                                              └─ close-role (Sprint 4)
  //
  // The moderator never operates on DRAFT — every admin endpoint expects the
  // project to be in PENDING_REVIEW.
  // ===========================================================================

  /**
   * Producer-side: send a DRAFT project to the moderation queue.
   *
   * Invariants enforced (in order so the most actionable error surfaces first):
   *   1. Producer profile exists. NOT that it is verified: since round 4
   *      set 2 an unverified producer may submit (owner Q4, 2026-12-12); the
   *      business verification gates going live instead — see
   *      ProjectModerationService.approve (409 PRODUCER_VERIFICATION_REQUIRED).
   *   2. Project is owned by the actor and is in DRAFT (other states are
   *      already in / past moderation — ProjectInvalidTransitionError).
   *   3. Project has at least one role (ProjectRequiresRoleError) — empty
   *      submissions waste moderator time and never publish productively.
   *
   * Side effects:
   *   - status: DRAFT → PENDING_REVIEW
   *   - rolesFrozen: false → true   (no more role edits while in queue)
   *
   * Idempotency: the status guard makes a second submit on the same project
   * a 409, which is the correct semantic — re-submitting the same body
   * should not silently duplicate the queue entry.
   */
  async submit(
    userId: string,
    projectId: string,
    input: SubmitProjectInput,
  ): Promise<ProjectView> {
    const { project, permission } = await this.expectProjectAccess(
      userId,
      projectId,
      ProjectActions.PROJECT_SUBMIT,
    );
    // UX phase B6 with B3b (decided 2026-12-22): bringing back a project the
    // owner archived is the owner's call, like archiving it. An editor may
    // submit a draft that was never archived; an archived one is a 403.
    const isOwner = permission === "OWNER";
    if (!isOwner && isArchivedDraft(project)) {
      throw new ProjectPermissionDeniedError(
        permission,
        ProjectActions.PROJECT_SUBMIT,
      );
    }
    const producer = await this.producers.findByUserId(userId);
    if (!producer) {
      throw new ProducerProfileRequiredError(
        "Producer profile required to submit",
      );
    }
    if (project.status !== "DRAFT") {
      throw new ProjectInvalidTransitionError(
        `Cannot submit project in ${project.status.toLowerCase()} state`,
      );
    }
    if (project.roles.length === 0) {
      throw new ProjectRequiresRoleError(
        "Project must have at least one role to submit",
      );
    }
    // A draft saved before the no-minor-roles decision can still hold one.
    // UX phase B7: with the switch on, a role for guardian-managed minors
    // follows its own rule instead (and needs a verified owner).
    for (const role of project.roles) this.assertRoleAges(role);
    for (const role of project.roles) {
      await this.assertKidRoleOwner(
        role,
        project.producerId,
        async () => producer,
      );
    }
    // ON-SET Phase 8 (D2): shoot dates required at SUBMIT, not at create.
    // The T-2 reminder, the shoot-day notification, the hub's next shoot and
    // the shoot-ended rules all key off Project.shootStart; a published
    // project without one is invisible to every one of them.
    //
    // Existing PUBLISHED projects are deliberately NOT backfilled — inventing
    // dates for live casting calls would be worse than the gap. From here on
    // new submits carry them.
    //
    // Production round 2 (decision 6): the location follows the same rule.
    // A draft opens without one (the wizard asks on step 2); past this point
    // the project is talent-facing, and every public read is typed non-null
    // on the strength of this check (see published-location.ts).
    //
    // Production round 4 (G): so does the apply deadline — required here,
    // then the Cairo-day rules (not before today, not after the shoot-start
    // day). A draft can sit for weeks, and a stored deadline drifting into
    // the past is not re-judged on its patches; at submit the date becomes a
    // promise to talent, so this is where it has to hold. Live projects
    // published without one keep running (decision 5).
    if (!project.city || !project.governorate) {
      throw new ProjectLocationRequiredError(
        "Set the shoot's governorate and city before submitting — talent check whether they can get there",
      );
    }
    if (!project.shootStart) {
      throw new ProjectShootDatesRequiredError(
        "Set a shoot start date before submitting — talent plan their time around it",
      );
    }
    assertDeadlineForSubmit(
      { applyDeadline: project.applyDeadline, shootStart: project.shootStart },
      new Date(),
    );
    const updated = await this.repo.submit(
      project.id,
      {
        status: "PENDING_REVIEW",
        submittedAt: new Date(),
        rolesFrozen: true,
        archivedAt: null,
      },
      consentWrite(userId, input.consents),
      // A member's write also requires the row still unarchived, so an
      // archive that lands after the check above still wins (409).
      { unarchivedOnly: !isOwner },
    );
    if (!updated) {
      throw new ProjectInvalidTransitionError(
        "Cannot submit project: it changed state while submitting",
      );
    }
    return toProjectView(updated);
  }

  /**
   * ON-SET Phase 7 — bring back the roles the apply-deadline sweep closed.
   *
   * This exists as its own route rather than as a PATCH because `update` is
   * gated to DRAFT/REJECTED, and extending a deadline is by definition
   * something you do to a LIVE casting call.
   *
   * Only roles carrying `autoClosedAt` come back. A role the producer
   * closed deliberately stays closed — that distinction is the entire
   * reason the column exists.
   *
   * UX phase B7, switch on: a KID role among them needs the project owner
   * verified now (403 PRODUCER_NOT_VERIFIED, nothing reopened).
   */
  async reopenApplications(
    userId: string,
    projectId: string,
    input: ReopenApplicationsInput,
  ): Promise<ProjectView> {
    const { project, producer } = await this.expectProjectAccess(
      userId,
      projectId,
      ProjectActions.PROJECT_EDIT,
    );
    if (project.status !== "PUBLISHED") {
      throw new ProjectInvalidTransitionError(
        `Cannot reopen applications while project is ${project.status.toLowerCase()}`,
      );
    }
    const deadline = new Date(input.applyDeadline);
    // Reopening onto a past day hands the roles straight back to the hourly
    // sweep — a "fixed it" that silently un-fixes itself is worse than a
    // rejection the producer can act on. Round 4 (G): the same Cairo-day
    // rules as every other deadline write; today is fine, the sweep keeps it
    // open until the day ends.
    assertDeadlineIfSet(
      { applyDeadline: deadline, shootStart: project.shootStart },
      new Date(),
    );
    // UX phase B7 (review): the owner check single-role reopen applies. A
    // KID role (ages that meet the KID rule, minor-reach.ts) among the roles
    // this would bring back needs the project owner verified now; otherwise
    // nothing is reopened (403 PRODUCER_NOT_VERIFIED), as POST
    // /v1/roles/:id/reopen answers. A legacy KID role is not one: it
    // reopens for adults as with the switch off. The open-role rule
    // (role-open.ts) reads the badge again at every apply and offer.
    const kidRole = this.guardianMinors.isOn()
      ? project.roles.find((role) => role.autoClosedAt && isKidRole(role))
      : undefined;
    if (kidRole) {
      await this.assertKidRoleOwner(
        kidRole,
        project.producerId,
        async () => producer,
      );
    }
    const { reopened, project: updated } =
      await this.repo.reopenAutoClosedRoles(project.id, deadline);
    if (reopened === 0) {
      throw new ProjectNothingToReopenError(
        "No roles were closed by the application deadline",
      );
    }
    return toProjectView(updated);
  }

  /**
   * ON-SET Phase 9 — the producer wraps a project.
   *
   * `ProjectStatus.CLOSED` has sat unreachable in the enum since Sprint 1;
   * this is the only thing that assigns it.
   *
   * Close REFUSES while any booking is ISSUED or ACCEPTED. It does not
   * cascade through them, and that asymmetry is deliberate: what close does
   * touch (open roles) costs a talent an opportunity, while cancelling an ACCEPTED booking costs them a day they
   * already cleared and turned other work down for. The producer cancels
   * those one at a time through the booking state machine, which notifies
   * the talent — the path they would take if they had thought about it.
   *
   * What it does cascade to:
   *   - every still-open role → closed (no `autoClosedAt`, so a later
   *     deadline extension cannot resurrect a project the producer wrapped)
   *
   * Applications keep their own status. There is no "project ended"
   * application state, and inventing one mid-phase would fork a vocabulary
   * three screens read; a SUBMITTED application on a closed role behaves the
   * same as one on a deadline-swept role, which is already the case today.
   *
   * UX phase B3b (Finish): a DRAFT or REJECTED project that was live once
   * (archived, or a live edit review rejected) closes too, and a CLOSED
   * project answers 200 unchanged, so a repeated tap or a retry is not an
   * error.
   */
  async close(userId: string, projectId: string): Promise<ProjectView> {
    const project = await this.expectLifecycleAccess(userId, projectId);
    if (project.status === "CLOSED") return toProjectView(project);
    if (!isClosable(project)) {
      // A never-published DRAFT or REJECTED project is deleted, not closed;
      // PENDING_REVIEW belongs to the moderation queue until it leaves it.
      // UX phase B3b: one that was live once is closed (isClosable).
      throw new ProjectInvalidTransitionError(
        `Only a published project can be closed (this one is ${project.status.toLowerCase()})`,
      );
    }

    const blockers = await this.repo.findLiveBookings(
      project.id,
      LIVE_BOOKING_STATUSES,
    );
    if (blockers.length > 0) {
      throw this.liveBookingsError(blockers);
    }

    const result = await this.repo.closeProject(
      project.id,
      new Date(),
      LIVE_BOOKING_STATUSES,
    );
    if (result.raced) {
      // A booking was issued between the check and the transaction. Re-read
      // so the producer gets the same named list they would have got a
      // moment earlier, rather than a bare "try again".
      const raced = await this.repo.findLiveBookings(
        project.id,
        LIVE_BOOKING_STATUSES,
      );
      throw this.liveBookingsError(raced);
    }
    if (result.stale) {
      // UX phase B3b: something else moved the project first. Closed by a
      // concurrent close → the same 200; anything else → 409.
      const fresh = await this.repo.findById(project.id);
      if (!fresh) throw new NotFoundError("Project not found");
      if (fresh.status === "CLOSED") return toProjectView(fresh);
      throw new ProjectInvalidTransitionError(
        `Project changed state while closing (it is ${fresh.status.toLowerCase()})`,
      );
    }

    return toProjectView(result.project);
  }

  /**
   * UX phase B3b: archive a live project back to the producer's drafts.
   *
   * PUBLISHED → DRAFT, `archivedAt` set, roles unfrozen. It leaves every
   * talent-facing surface at once (they read PUBLISHED only), and it comes
   * back through the normal submit and review. Like close, it refuses while
   * a booking is ISSUED or ACCEPTED: an offer or a confirmed day on a call
   * that is no longer live would leave the talent holding a date nobody is
   * shooting. Roles, applications, invitations and threads keep their state.
   *
   * Archiving an archived draft answers 200 unchanged; any other state 409.
   */
  async archive(userId: string, projectId: string): Promise<ProjectView> {
    const project = await this.expectLifecycleAccess(userId, projectId);
    if (isArchivedDraft(project)) return toProjectView(project);
    if (project.status !== "PUBLISHED") {
      throw new ProjectInvalidTransitionError(
        `Only a published project can be archived (this one is ${project.status.toLowerCase()})`,
      );
    }

    const blockers = await this.repo.findLiveBookings(
      project.id,
      LIVE_BOOKING_STATUSES,
    );
    if (blockers.length > 0) {
      throw this.liveBookingsError(blockers, "archiving");
    }

    const result = await this.repo.archiveProject(
      project.id,
      new Date(),
      LIVE_BOOKING_STATUSES,
    );
    if (result.outcome === "LIVE_BOOKINGS") {
      const raced = await this.repo.findLiveBookings(
        project.id,
        LIVE_BOOKING_STATUSES,
      );
      throw this.liveBookingsError(raced, "archiving");
    }
    if (result.outcome === "STALE") {
      // A concurrent archive → the same 200; a close or a live edit → 409.
      const fresh = await this.repo.findById(project.id);
      if (!fresh) throw new NotFoundError("Project not found");
      if (isArchivedDraft(fresh)) return toProjectView(fresh);
      throw new ProjectInvalidTransitionError(
        `Project changed state while archiving (it is ${fresh.status.toLowerCase()})`,
      );
    }
    return toProjectView(result.project);
  }

  /**
   * The close refusal, with enough detail for the client to name the work.
   *
   * The list is capped: past a handful the producer is reading a wall of
   * text instead of a to-do list, and `liveBookingCount` still carries the
   * total. `blockers` is the named prefix, not the whole set.
   */
  private liveBookingsError(
    blockers: LiveBookingBlocker[],
    action: "closing" | "archiving" = "closing",
  ): ProjectHasLiveBookingsError {
    return new ProjectHasLiveBookingsError(
      "Project has live bookings",
      `Cancel or complete ${blockers.length} booking(s) before ${action} this project`,
      {
        liveBookingCount: blockers.length,
        blockers: blockers.slice(0, CLOSE_BLOCKERS_NAMED_MAX).map((b) => ({
          bookingId: b.id,
          status: b.status,
          roleTitle: b.role.title,
          talentDisplayName: b.talent.displayName,
        })),
      },
    );
  }

  // ===========================================================================
  // Dashboard stats (ON-SET Phase 9)
  // ===========================================================================

  /**
   * Every number the producer dashboard shows, for all of their projects.
   *
   * One call rather than one per project: the projects tab badges each card
   * with the same figures the dashboard tiles, and two code paths computing
   * "applied" is how a card that says 12 opens onto a screen that says 11.
   *
   * Projects with no roles are absent from the result — they have nothing to
   * count. Clients treat a missing entry as all-zeroes rather than as an
   * error; a brand-new project genuinely has no numbers yet.
   */
  async statsForOwnProjects(userId: string): Promise<ProjectStats[]> {
    const producer = await this.expectProducer(userId);
    const own = await this.repo.statsForProducer(
      producer.id,
      LIVE_APPLICATION_STATUSES,
    );
    // UX phase B6: the projects the caller is a team member of, counted per
    // owner (the booked figure reads the owner's blocks, as for the owner).
    const byOwner = new Map<string, string[]>();
    for (const ref of await this.access.memberProjects(
      userId,
      ProjectActions.PROJECT_VIEW,
    )) {
      byOwner.set(ref.producerId, [
        ...(byOwner.get(ref.producerId) ?? []),
        ref.id,
      ]);
    }
    const shared = await Promise.all(
      [...byOwner].map(([ownerId, projectIds]) =>
        this.repo.statsForProducer(
          ownerId,
          LIVE_APPLICATION_STATUSES,
          projectIds,
        ),
      ),
    );
    return [...own, ...shared.flat()];
  }

  /** The same numbers, scoped to one project the caller may open. */
  async statsForProject(
    userId: string,
    projectId: string,
  ): Promise<ProjectStats> {
    await this.expectProducer(userId);
    // 404 without access, so a probe cannot learn which project ids exist.
    const access = await this.access.checkById(
      userId,
      projectId,
      ProjectActions.PROJECT_VIEW,
    );
    const rows = await this.repo.statsForProducer(
      access.ownerProducerId,
      LIVE_APPLICATION_STATUSES,
      [projectId],
    );
    // A project with no roles yet aggregates to nothing. Zeroes are the
    // honest answer; an error would make an empty dashboard look broken.
    return (
      rows[0] ?? {
        projectId,
        submitted: 0,
        shortlisted: 0,
        booked: 0,
        rejected: 0,
        newCount: 0,
        roles: [],
      }
    );
  }

  /**
   * Clear "N new" for a project, or for one role on it.
   *
   * An explicit POST rather than a side effect of reading the applicant
   * list: a GET that writes cannot be retried, prefetched or cached, and the
   * client is the only thing that knows whether the applicants actually
   * reached the screen.
   */
  async markApplicationsSeen(
    userId: string,
    projectId: string,
    input: MarkApplicationsSeenInput,
  ): Promise<MarkApplicationsSeenResult> {
    await this.expectProducer(userId);
    const access = await this.access.checkById(
      userId,
      projectId,
      ProjectActions.APPLICATIONS_MARK_SEEN,
    );
    const marked = await this.repo.markApplicationsSeen(
      access.ownerProducerId,
      projectId,
      new Date(),
      input.roleId,
    );
    return { marked };
  }

  /** The producer behind an actor, or 403. Ownership checks build on this. */
  private async expectProducer(userId: string): Promise<{ id: string }> {
    const producer = await this.producers.findByUserId(userId);
    if (!producer) throw new ForbiddenError("Producer profile required");
    return producer;
  }

  /**
   * Close every open role whose project's apply deadline has passed.
   * Driven by ProjectDeadlineCron; returns the count for its log line.
   */
  closeRolesPastDeadline(now: Date, limit: number): Promise<number> {
    return this.repo.closeRolesPastDeadline(now, limit);
  }

  // ===========================================================================
  // Helpers
  // ===========================================================================

  /**
   * Loads the project and asserts the actor may take `action` on it: the
   * owner, or (UX phase B6) a team member whose permission allows it.
   * ForbiddenError without a producer profile; NotFoundError when missing or
   * without access (we don't leak existence to strangers — same status code
   * as missing); 403 PROJECT_PERMISSION_DENIED for a member the matrix
   * refuses.
   */
  private async expectProjectAccess(
    userId: string,
    projectId: string,
    action: ProjectAction,
  ): Promise<{
    project: ProjectWithRoles;
    permission: ProjectPermission;
    producer: ProducerProfile;
  }> {
    const producer = await this.producers.findByUserId(userId);
    if (!producer) {
      throw new ForbiddenError("Producer profile required");
    }
    const project = await this.repo.findById(projectId);
    if (!project) throw new NotFoundError("Project not found");
    const permission = await this.access.check(
      userId,
      producer.id,
      project,
      action,
      "Project not found",
    );
    return { project, permission, producer };
  }

  /**
   * UX phase B3b: who may finish or archive a project. UX phase B6: the
   * PROJECT_CLOSE permission, the owner's alone; a team member gets 403
   * PROJECT_PERMISSION_DENIED, anyone else the stranger's 404.
   */
  private async expectLifecycleAccess(
    userId: string,
    projectId: string,
  ): Promise<ProjectWithRoles> {
    const { project } = await this.expectProjectAccess(
      userId,
      projectId,
      ProjectActions.PROJECT_CLOSE,
    );
    return project;
  }

  private toPatchData(
    input: UpdateProjectInput,
  ): Parameters<ProjectRepository["update"]>[1] {
    const data: Parameters<ProjectRepository["update"]>[1] = {};
    if (input.title !== undefined)
      data.title = redactContactDetails(input.title);
    // type / typeKey: see plannedTypeOnUpdate in update().
    if (input.description !== undefined)
      data.description = redactContactDetails(input.description);
    if (input.city !== undefined) data.city = input.city;
    if (input.governorate !== undefined) data.governorate = input.governorate;
    if (input.addressLine !== undefined) data.addressLine = input.addressLine;
    if (input.shootStart !== undefined) {
      data.shootStart =
        input.shootStart === null ? null : new Date(input.shootStart);
    }
    if (input.shootEnd !== undefined) {
      data.shootEnd = input.shootEnd === null ? null : new Date(input.shootEnd);
    }
    if (input.applyDeadline !== undefined) {
      data.applyDeadline =
        input.applyDeadline === null ? null : new Date(input.applyDeadline);
    }
    if (input.shootMode !== undefined) {
      data.shootMode = input.shootMode;
      // RANGE clears the list; DAYS stores it canonical (sorted, unique).
      data.shootDays =
        input.shootMode === ShootModes.Days
          ? normalizeShootDays(input.shootDays ?? [])
          : [];
    }
    // The refine guarantees lat and lng arrive together.
    if (input.lat !== undefined) data.lat = input.lat;
    if (input.lng !== undefined) data.lng = input.lng;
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
    const mergedStart = mergedDate(input.shootStart, project.shootStart);
    const mergedEnd = mergedDate(input.shootEnd, project.shootEnd);
    if (
      mergedStart &&
      mergedEnd &&
      mergedEnd.getTime() < mergedStart.getTime()
    ) {
      throw new ProjectNotEditableError(
        "shootEnd must be on or after shootStart (merged with existing values)",
      );
    }
    // The same smuggling route exists for the deadline (set shootStart in one
    // patch, applyDeadline after it in another). Round 4 (G) closes it on
    // merged state in assertDeadlineChange, by Cairo day.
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
   * Attach a new role to a DRAFT (roles not frozen) or PUBLISHED project.
   * Adding a role is a structural edit to the project body, so the project
   * status guard applies first; then the apply deadline (owner rule
   * 2026-12-17). Refusals in order: ownership (404/403), status (409
   * PROJECT_NOT_EDITABLE), deadline (409 PROJECT_ROLE_DEADLINE_PASSED).
   * toProjectView's canAddRoles is the same two checks.
   */
  async addRole(
    userId: string,
    projectId: string,
    input: AddRoleWrite,
  ): Promise<RoleView> {
    const { project, producer } = await this.expectProjectAccess(
      userId,
      projectId,
      ProjectActions.ROLE_EDIT,
    );
    // Decision G: a live call can grow a role (and goes back to review).
    if (!acceptsNewRoles(project)) {
      throw new ProjectNotEditableError(
        `Cannot add role while project is ${project.status.toLowerCase()}`,
      );
    }
    // Owner rule 2026-12-17: roles only until the deadline — the whole Cairo
    // day of it, by the one shared rule. Drafts too: a draft moves its
    // deadline with PATCH, a live call with PATCH or reopen-applications,
    // and either re-allows this. No deadline (legacy rows) means no limit.
    if (isRoleDeadlinePassed(project, new Date())) {
      throw new ProjectRoleDeadlinePassedError(
        "The project's deadline has passed",
        "The deadline for this project has passed. Move the deadline to add roles.",
        { applyDeadline: project.applyDeadline.toISOString() },
      );
    }
    // UX phase B7: the schema checked an adult role's ages; a role for
    // guardian-managed minors (switch on) is checked here.
    if (input.ageGroup === "KID") {
      const kidRole = {
        ageGroup: input.ageGroup,
        ageMin: input.ageMin ?? null,
        ageMax: input.ageMax ?? null,
      };
      this.assertRoleAges(kidRole);
      await this.assertKidRoleOwner(
        kidRole,
        project.producerId,
        async () => producer,
      );
    }
    // QA 2026-11-02: a new role on a live call is new public content, so the
    // project goes back to review with it (one transaction, guarded).
    const isLive = project.status === "PUBLISHED";
    const created = await this.roles.create(
      {
        project: { connect: { id: project.id } },
        title: redactContactDetails(input.title),
        headcount: input.headcount,
        gender: input.gender ?? null,
        ageMin: input.ageMin ?? null,
        ageMax: input.ageMax ?? null,
        heightMinCm: input.heightMinCm ?? null,
        heightMaxCm: input.heightMaxCm ?? null,
        weightMinKg: input.weightMinKg ?? null,
        weightMaxKg: input.weightMaxKg ?? null,
        // UX phase B3a: look and level criteria (absent = any).
        ...roleCriteriaColumns(input),
        category: input.category,
        // ON-SET Phase 2: categories[] is the canonical targeting field; the
        // scalar stays in lockstep (= categories[0]) for shipped clients.
        // Multi-category role composition arrives in Phase 9.
        categories: [input.category],
        requiredSkills: input.requiredSkills,
        preferredSkills: input.preferredSkills,
        // ADULT, or (UX phase B7, switch on) KID. Undefined stays NULL —
        // "the producer did not say".
        ageGroup: input.ageGroup ?? null,
        dialects: input.dialects,
        payStatus: input.payStatus,
        payAmountEgp: input.payAmountEgp ?? null,
        description: redactContactDetails(input.description),
      },
      isLive ? { sendProjectToReview: project.id } : {},
    );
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
    input: UpdateRoleWrite,
  ): Promise<RoleView> {
    // RoleWithProject is the role row with the parent project joined on
    // `.project` — fields are flat, not nested under `role`.
    const role = await this.expectRoleAccess(userId, roleId);
    // Decision G: live roles are editable; a text change sends the project
    // back through moderation like a project text change does.
    const isLive = role.project.status === "PUBLISHED";
    if (
      !isLive &&
      (role.project.status !== "DRAFT" || role.project.rolesFrozen)
    ) {
      throw new RoleNotEditableError(
        `Role not editable while project is ${role.project.status.toLowerCase()}`,
      );
    }
    this.assertMergedRoleInvariants(role, input);
    // UX phase B7: any edit of a role for guardian-managed minors (as it
    // will be) needs a verified owner.
    await this.assertKidRoleOwner(
      {
        ageGroup: input.ageGroup === undefined ? role.ageGroup : input.ageGroup,
      },
      role.project.producerId,
      () => this.producers.findByUserId(userId),
    );
    const patch = this.toRolePatchData(input);
    const updated =
      isLive &&
      (this.textChanged(role, input) || this.roleTermsChanged(role, input))
        ? await this.roles.update(role.id, patch, {
            sendProjectToReview: role.project.id,
          })
        : await this.roles.update(role.id, patch);
    if (
      input.requiredSkills !== undefined ||
      input.preferredSkills !== undefined
    ) {
      // Q2.8 (QA P-26): stored hit counts are sort keys; re-score them
      // against the new lists so no row reads "3/1 must-have".
      const payload: RoleSkillsUpdatedPayload = {
        roleId: updated.id,
        requiredSkills: updated.requiredSkills,
        preferredSkills: updated.preferredSkills,
      };
      await emitSettled(this.events, Events.RoleSkillsUpdated, payload);
    }
    return toRoleView(updated);
  }

  /**
   * QA 2026-11-02: who a live role is for and what it pays are as public as
   * its text — pay, gender and age changes go back to review too.
   * Production round 2 (decision 14): so are the height and weight ranges —
   * the same rule that gates age gates them. UX phase B3a: and the look and
   * level criteria.
   */
  private roleTermsChanged(
    role: RoleWithProject,
    input: UpdateRoleWrite,
  ): boolean {
    const differs = <T>(next: T | undefined, prev: T): boolean =>
      next !== undefined && next !== prev;
    return (
      differs(input.payStatus, role.payStatus) ||
      differs(input.payAmountEgp, role.payAmountEgp) ||
      differs(input.gender, role.gender) ||
      differs(input.ageMin, role.ageMin) ||
      differs(input.ageMax, role.ageMax) ||
      differs(input.heightMinCm, role.heightMinCm) ||
      differs(input.heightMaxCm, role.heightMaxCm) ||
      differs(input.weightMinKg, role.weightMinKg) ||
      differs(input.weightMaxKg, role.weightMaxKg) ||
      differs(input.ageGroup, role.ageGroup) ||
      roleCriteriaChanged(role, input)
    );
  }

  /**
   * Hard-delete a role. Allowed only on DRAFT projects — once a project
   * has been submitted or published, role removal must use close-role
   * (Sprint 4) so applicants see a closedAt rather than a 404.
   */
  async deleteRole(userId: string, roleId: string): Promise<void> {
    const role = await this.expectRoleAccess(userId, roleId);
    if (role.project.status !== "DRAFT" || role.project.rolesFrozen) {
      throw new RoleNotDeletableError(
        `Role cannot be deleted while project is ${role.project.status.toLowerCase()} — close it instead`,
      );
    }
    // QA 2026-11-02 (P0): the role row is what applications, threads and
    // bookings hang off — deleting it cascades through all of them. A role
    // on a project that was ever live is history, whatever the status now.
    if (role.project.firstPublishedAt !== null) {
      throw new RoleNotDeletableError(
        "Role cannot be deleted — the project was published; close it instead",
        undefined,
        { reason: "EVER_PUBLISHED" },
      );
    }
    await this.roles.delete(role.id);
  }

  /**
   * The producer stops casting one role on a live project. Only `closedAt`
   * is set — no review (nothing public changed except that it stopped
   * taking work), and applications keep their status, the same as a
   * project close: a SUBMITTED applicant on a closed role stays SUBMITTED
   * and can still be reviewed, while apply, invite and new booking offers
   * all refuse a closed role. Idempotent.
   */
  async closeRole(userId: string, roleId: string): Promise<RoleView> {
    const role = await this.expectRoleAccess(userId, roleId);
    if (role.closedAt !== null) return toRoleView(role);
    if (role.project.status !== "PUBLISHED") {
      // DRAFT roles are deleted, not closed; PENDING_REVIEW/REJECTED are
      // already off discovery and belong to moderation until they return.
      throw new RoleNotClosableError(
        `Only a role on a published project can be closed (this one is ${role.project.status.toLowerCase()})`,
      );
    }
    return toRoleView(await this.roles.close(role.id, new Date()));
  }

  /**
   * Undo closeRole. Allowed only where the role could actually take
   * applications again — otherwise a "reopened" role would be listed
   * nowhere and refuse every apply. A lapsed deadline is the project's to
   * fix (POST /projects/:id/reopen-applications), so it is refused here.
   * Idempotent; no review, for the same reason as close.
   */
  async reopenRole(userId: string, roleId: string): Promise<RoleView> {
    const role = await this.expectRoleAccess(userId, roleId);
    if (role.closedAt === null) return toRoleView(role);
    const { project } = role;
    const now = new Date();
    const refuse = (reason: string, detail: string): never => {
      throw new RoleNotReopenableError("Role cannot be reopened", detail, {
        reason,
      });
    };
    if (project.status !== "PUBLISHED") {
      refuse(
        "PROJECT_NOT_PUBLISHED",
        `Only a role on a published project can be reopened (this one is ${project.status.toLowerCase()})`,
      );
    }
    if (project.shootEnd && hasShootEnded(project.shootEnd, now)) {
      refuse("SHOOT_ENDED", "This project's shoot has already ended");
    }
    if (
      project.applyDeadline &&
      hasApplyDeadlinePassed(project.applyDeadline, now)
    ) {
      refuse(
        "DEADLINE_PASSED",
        "The application deadline has passed — extend it to reopen roles",
      );
    }
    // A legacy role closed for targeting minors stays closed until its
    // range is fixed (decision 2026-11-02: no minor roles). UX phase B7: a
    // role for guardian-managed minors follows its own rule (switch on).
    this.assertRoleAges(role);
    await this.assertKidRoleOwner(role, project.producerId, () =>
      this.producers.findByUserId(userId),
    );
    return toRoleView(await this.roles.reopen(role.id, now));
  }

  // ===========================================================================
  // Role helpers
  // ===========================================================================

  /**
   * The age rule a role must meet to be stored, published or reopened, on
   * its ages as they will be. Decision 2026-11-02: every role targets 18+.
   * UX phase B7, switch on: a role for guardian-managed minors instead needs
   * an upper age and both bounds under 18.
   */
  private assertRoleAges(role: {
    readonly ageGroup: RoleAgeGroup | null;
    readonly ageMin: number | null;
    readonly ageMax: number | null;
  }): void {
    if (!this.isKidRoleNow(role)) {
      if (!isAdultAgeRangeValid(role)) {
        // Switch on, a role body's ages are checked here rather than by its
        // schema, so the answer names the field, and carries the issue, as
        // the schema's would (B7 review: a PATCH answered without `issues`).
        throw new RoleAgeBelowAdultError(
          ROLE_AGE_BELOW_ADULT_MESSAGE,
          undefined,
          this.guardianMinors.isOn()
            ? { field: "ageMin", issues: [roleAgeBelowAdultIssue()] }
            : undefined,
        );
      }
      return;
    }
    const field = kidRoleAgeIssue(role);
    if (field !== null) {
      throw new RoleKidAgeRangeError(
        `A role for guardian-managed minors needs an upper age, and ages up to ${KID_ROLE_AGE_MAX}`,
        undefined,
        { field },
      );
    }
  }

  /**
   * UX phase B7: a role for guardian-managed minors is created, edited,
   * submitted and reopened only on a project whose owner's producer
   * verification is approved now. With UX phase B6 a team member acts for
   * the project's producer, so the owner's badge is the one read (B7
   * decision 6), never the member's own. `caller` (the acting producer) and
   * the owner are read only for such a role.
   */
  private async assertKidRoleOwner(
    role: { readonly ageGroup: RoleAgeGroup | null },
    projectProducerId: string,
    caller: () => Promise<ProducerProfile | null>,
  ): Promise<void> {
    if (!this.isKidRoleNow(role)) return;
    const acting = await caller();
    const isOwner = acting !== null && acting.id === projectProducerId;
    const owner = isOwner
      ? acting
      : await this.producers.findById(projectProducerId);
    if (!owner || !producerVerifiedNow(owner)) {
      throw kidRoleOwnerNotVerified(isOwner);
    }
  }

  /** UX phase B7: a role for guardian-managed minors, with the switch on. */
  private isKidRoleNow(role: {
    readonly ageGroup: RoleAgeGroup | null;
  }): boolean {
    return this.guardianMinors.isOn() && role.ageGroup === "KID";
  }

  /**
   * Loads a role + parent project and asserts the actor may edit the
   * project's roles (owner, or a UX phase B6 team member allowed ROLE_EDIT).
   * 404 (not 403) without access so we don't leak the existence of other
   * producers' role ids — same tactic used for project access.
   */
  private async expectRoleAccess(
    userId: string,
    roleId: string,
  ): Promise<RoleWithProject> {
    const producer = await this.producers.findByUserId(userId);
    if (!producer) {
      throw new ForbiddenError("Producer profile required");
    }
    const role = await this.roles.findByIdWithProject(roleId);
    if (!role) throw new NotFoundError("Role not found");
    await this.access.check(
      userId,
      producer.id,
      role.project,
      ProjectActions.ROLE_EDIT,
      "Role not found",
    );
    return role;
  }

  /**
   * Build the Prisma update payload from a role patch. Mirrors the shape of
   * the Zod schema — null clears, undefined leaves alone.
   */
  private toRolePatchData(
    input: UpdateRoleWrite,
  ): Parameters<RoleRepository["update"]>[1] {
    const data: Parameters<RoleRepository["update"]>[1] = {};
    if (input.title !== undefined)
      data.title = redactContactDetails(input.title);
    if (input.headcount !== undefined) data.headcount = input.headcount;
    if (input.gender !== undefined) data.gender = input.gender;
    if (input.ageMin !== undefined) data.ageMin = input.ageMin;
    if (input.ageMax !== undefined) data.ageMax = input.ageMax;
    if (input.heightMinCm !== undefined) data.heightMinCm = input.heightMinCm;
    if (input.heightMaxCm !== undefined) data.heightMaxCm = input.heightMaxCm;
    if (input.weightMinKg !== undefined) data.weightMinKg = input.weightMinKg;
    if (input.weightMaxKg !== undefined) data.weightMaxKg = input.weightMaxKg;
    // UX phase B3a.
    Object.assign(data, roleCriteriaColumns(input));
    if (input.category !== undefined) {
      data.category = input.category;
      // Keep categories[] in lockstep with the scalar (see addRole).
      data.categories = { set: [input.category] };
    }
    if (input.requiredSkills !== undefined)
      data.requiredSkills = { set: input.requiredSkills };
    if (input.preferredSkills !== undefined)
      data.preferredSkills = { set: input.preferredSkills };
    if (input.ageGroup !== undefined) data.ageGroup = input.ageGroup;
    if (input.dialects !== undefined) data.dialects = { set: input.dialects };
    if (input.payStatus !== undefined) data.payStatus = input.payStatus;
    if (input.payAmountEgp !== undefined)
      data.payAmountEgp = input.payAmountEgp;
    if (input.description !== undefined)
      data.description = redactContactDetails(input.description);
    return data;
  }

  /** min <= max for one look range across (DB ⊕ patch); null sides are open. */
  private assertMergedRange(
    role: RoleWithProject,
    input: UpdateRoleWrite,
    minKey: "heightMinCm" | "weightMinKg",
    maxKey: "heightMaxCm" | "weightMaxKg",
  ): void {
    const min = input[minKey] === undefined ? role[minKey] : input[minKey];
    const max = input[maxKey] === undefined ? role[maxKey] : input[maxKey];
    if (min !== null && max !== null && min > max) {
      throw new RoleNotEditableError(`${maxKey} must be on or after ${minKey}`);
    }
  }

  /**
   * Cross-state role invariant check. The Zod refines on UpdateRoleInput
   * only see the patch — invariants that span (DB ⊕ patch) live here:
   *
   *   1. ageMin <= ageMax across merged values (and, decision 14, the
   *      height and weight ranges the same way)
   *   2. payAmountEgp must be cleared when payStatus is non-PAID across
   *      merged values (i.e. flipping payStatus alone is rejected if the DB
   *      still has a payAmountEgp).
   *
   * Surface as RoleNotEditableError (409) — same severity as the within-patch
   * Zod failures, but caught at runtime instead of at schema-parse time.
   */
  private assertMergedRoleInvariants(
    role: RoleWithProject,
    input: UpdateRoleWrite,
  ): void {
    // Both branches resolve to `Int | null` (never undefined): DB columns
    // are non-undefined by Prisma's type, and the patch-side null/value
    // path drops `undefined` via the input.x === undefined branch.
    const mergedAgeMin =
      input.ageMin === undefined ? role.ageMin : input.ageMin;
    const mergedAgeMax =
      input.ageMax === undefined ? role.ageMax : input.ageMax;
    if (
      mergedAgeMin !== null &&
      mergedAgeMax !== null &&
      mergedAgeMin > mergedAgeMax
    ) {
      throw new RoleNotEditableError("ageMax must be on or after ageMin");
    }
    // Decision 14: the look ranges follow the age rule — a patch moving one
    // side is checked against the stored other side.
    this.assertMergedRange(role, input, "heightMinCm", "heightMaxCm");
    this.assertMergedRange(role, input, "weightMinKg", "weightMaxKg");
    // An under-18 bound can arrive in a patch that does not repeat the other
    // bound; the merged range is what must meet the age rule (UX phase B7:
    // for the group the role will have).
    this.assertRoleAges({
      ageGroup: input.ageGroup === undefined ? role.ageGroup : input.ageGroup,
      ageMin: mergedAgeMin,
      ageMax: mergedAgeMax,
    });
    const mergedPayStatus =
      input.payStatus === undefined ? role.payStatus : input.payStatus;
    const mergedPayAmount =
      input.payAmountEgp === undefined ? role.payAmountEgp : input.payAmountEgp;
    if (mergedPayStatus !== "PAID" && mergedPayAmount !== null) {
      throw new RoleNotEditableError(
        "payAmountEgp must be cleared when payStatus is not PAID",
      );
    }
    // ON-SET Phase 9. Patching one skill list alone can put a skill in both
    // — which double-counts in the applicant ranking (requiredSkillHits AND
    // preferredSkillHits both increment for the same skill), quietly
    // inflating whoever happens to list it.
    const mergedRequired =
      input.requiredSkills === undefined
        ? role.requiredSkills
        : input.requiredSkills;
    const mergedPreferred =
      input.preferredSkills === undefined
        ? role.preferredSkills
        : input.preferredSkills;
    if (mergedRequired.some((skill) => mergedPreferred.includes(skill))) {
      throw new RoleNotEditableError(
        "A skill cannot be both required and preferred",
      );
    }
  }
}

/** An optional ISO string from a create body as a Date, or null. */
function toDateOrNull(iso: string | null | undefined): Date | null {
  return iso ? new Date(iso) : null;
}

/**
 * The value a patch leaves a date column at: undefined keeps the stored one,
 * null clears it, a string sets it.
 */
function mergedDate(
  patch: string | null | undefined,
  stored: Date | null | undefined,
): Date | null {
  if (patch === undefined) return stored ?? null;
  return patch === null ? null : new Date(patch);
}
