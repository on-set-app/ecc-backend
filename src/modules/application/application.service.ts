import { Injectable, Logger } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import type {
  ApplicationStatus,
  BookingCancelReason,
  MediaAsset,
  ProducerProfile,
  TalentProfile,
} from "@prisma/client";

import {
  BULK_REJECT_OUTCOMES,
  MAX_BULK_REJECT,
  TALENT_MIN_AGE_YEARS,
  countSkillHits,
  Events,
  LIVE_APPLICATION_STATUSES,
  NO_SKILL_HITS,
  type AgeGroupRefusalReason,
  type ApplicationListResult,
  type BulkRejectApplicationsResult,
  type ApplicationStatusChangedPayload,
  type BookingEventPayload,
  type ApplicationSubmittedPayload,
  type ApplicationView,
  type CreateApplicationInput,
  type ListProjectApplicationsQuery,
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
  ApplicationClosedError,
  ApplicationExistsError,
  ApplicationInvalidTransitionError,
  ApplicationNotAllowedError,
  MinorConsentRequiredError,
  OnHoldError,
  RoleNotOpenError,
} from "../../common/errors/domain-errors";
import { isUniqueViolation } from "../../common/errors/prisma-errors";
import { decodeCursor, encodeCursor } from "../../common/pagination/cursor";
import { consentWrite } from "../consent/consent-write";
import { GuardianMinors } from "../guardian/guardian-minors";
import { ageGroupRefusal, isKidRole } from "../guardian/minor-reach";
import { ProducerRepository } from "../producer/producer.repository";
import {
  hiddenFromMember,
  ProjectAccessService,
} from "../project-team/project-access.service";
import { TalentRepository } from "../talent/talent.repository";

import {
  ageFrom,
  toApplicationView,
  type ApplicationWithEmbeds,
} from "./application.mapper";
import { ApplicationNoteRepository } from "./application-note.repository";
import { ApplicationRepository } from "./application.repository";
import { assertProjectOpen } from "./project-open";
import { roleNotOpenReason, type RoleNotOpenReason } from "./role-open";
import { emitSettled } from "../../common/events/emit-settled";

// =============================================================================
// ApplicationService — aggregate root for the application's state machine.
// -----------------------------------------------------------------------------
// Every state transition (apply / shortlist / reject / withdraw) flows
// through this service. Each transition:
//   1. Loads the application + role + project + talent (one query)
//   2. Asserts the actor is allowed (talent owns own; producer owns project;
//      a producer the talent has blocked gets 403 APPLICATION_CLOSED, round
//      4 simplification 02)
//   3. Asserts the source status allows the transition
//   4. Writes + returns the projected view
//
// The state machine (ApplicationStatus enum):
//
//                  apply
//   (none) ──────────────────► SUBMITTED
//                                  │
//             ┌────── shortlist ──┤
//             ▼                   ├── reject ──► REJECTED  (terminal)
//        SHORTLISTED               │
//             │                   └── withdraw (talent) ──► WITHDRAWN  (terminal)
//             ├── reject ────► REJECTED
//             ├── withdraw ──► WITHDRAWN
//             └── (book; Sprint 5) ──► BOOKED
//
// Re-applying after WITHDRAWN/REJECTED is blocked by the @@unique([roleId,
// talentId]) DB constraint — talent must wait for the producer to delete or
// for a future "re-open" affordance. This is intentional UX (single-pair).
// =============================================================================

// Statuses an application can leave the running from (withdraw / reject).
const LEAVABLE: readonly ApplicationStatus[] = ["SUBMITTED", "SHORTLISTED"];

// Moving to one of these takes the application off the shortlist, so any
// ISSUED offer made from it is cancelled in the same transaction, recorded
// as cancelled by whoever made the move (Booking.cancelReasonCode): the
// talent withdraws, the producer rejects or un-shortlists.
const OFFER_CANCELLED_BY: Partial<
  Record<ApplicationStatus, BookingCancelReason>
> = {
  WITHDRAWN: "TALENT",
  REJECTED: "PRODUCER",
  SUBMITTED: "PRODUCER",
};

/**
 * Round 4 simplification 02: params.reason on the 403 APPLICATION_NOT_ALLOWED
 * a talent gets for applying to a role of a producer they have blocked.
 */
export const APPLY_REFUSED_PRODUCER_BLOCKED = "PRODUCER_BLOCKED";

/** UX phase B7: what the age-group refusals say (params.reason is the code). */
const AGE_GROUP_REFUSAL_MESSAGES: Record<AgeGroupRefusalReason, string> = {
  ROLE_FOR_MINORS: "This role is for guardian-managed minor profiles",
  ROLE_FOR_ADULTS: "This role is for adult talent",
};

/**
 * UX phase B7, switch on: a role for minors takes guardian-managed profiles
 * whose guardian consent is approved; any other role takes adults only.
 */
function assertAgeGroupMayApply(
  talent: TalentProfile,
  role: { readonly ageGroup: string | null },
): void {
  const refusal = ageGroupRefusal(talent, role);
  if (refusal !== null) {
    throw new ApplicationNotAllowedError(
      AGE_GROUP_REFUSAL_MESSAGES[refusal],
      undefined,
      { reason: refusal },
    );
  }
  if (isKidRole(role) && talent.guardianConsentStatus !== "APPROVED") {
    throw new MinorConsentRequiredError(
      "Guardian consent required",
      "The guardian's ID verification must be approved before applying.",
    );
  }
}

// The talent-facing message per not-open reason. A deleted, suspended or
// hidden producer gets the generic one: their account state is not the
// talent's to learn.
const ROLE_NOT_OPEN_MESSAGES: Record<RoleNotOpenReason, string> = {
  PROJECT_NOT_LIVE: "This role is not currently accepting applications",
  ROLE_CLOSED: "This role is closed",
  DEADLINE_PASSED: "The deadline for this role has passed",
  SHOOT_ENDED: "This role's shoot has already ended",
  OWNER_UNAVAILABLE: "This role is not currently accepting applications",
  AGE_RANGE_NOT_ADULT: "This role is not currently accepting applications",
};

const FOLDER_TO_STATUSES: Record<
  NonNullable<ListProjectApplicationsQuery["folder"]>,
  readonly ApplicationStatus[]
> = {
  to_review: ["SUBMITTED"],
  shortlist: ["SHORTLISTED"],
  booked: ["BOOKED"],
  // "No" surfaces both producer-rejected and talent-withdrawn so the
  // producer's view is complete (withdrawn applications don't disappear,
  // they move to the No folder marked WITHDRAWN).
  no: ["REJECTED", "WITHDRAWN"],
};

@Injectable()
export class ApplicationService {
  private readonly logger = new Logger(ApplicationService.name);

  constructor(
    private readonly repo: ApplicationRepository,
    private readonly talents: TalentRepository,
    private readonly producers: ProducerRepository,
    private readonly events: EventEmitter2,
    private readonly notes: ApplicationNoteRepository,
    // UX phase B6: the owner or a team member whose permission allows it.
    private readonly access: ProjectAccessService,
    // UX phase B7: roles for guardian-managed minors.
    private readonly guardianMinors: GuardianMinors,
  ) {}

  // ===========================================================================
  // Talent surface
  // ===========================================================================

  /**
   * Talent applies to a role. Invariants (in actionable order):
   *   1. Talent has a live profile (UX phase B3a: a HIDDEN one may apply:
   *      applying is the talent's own opt-in to this producer, the rule the
   *      legacy APPLICATIONS_ONLY, now HIDDEN, always had)
   *   2. Selected media (if any) belong to this talent
   *   3. Role exists and parent project is PUBLISHED + role not closed
   *   4. No existing application for this (role, talent) pair
   * Throws ApplicationNotAllowedError (403) for 1+3 (recoverable on talent
   * side) and ApplicationExistsError (409) for 4.
   */
  async apply(
    userId: string,
    roleId: string,
    input: CreateApplicationInput,
  ): Promise<ApplicationView> {
    // 1. Load talent profile (with media for the ownership check)
    const talent = await this.talents.findByUserId(userId);
    if (!talent) {
      throw new ForbiddenError("Talent profile required to apply");
    }
    const talentWithMedia = talent as typeof talent & {
      mediaAssets?: MediaAsset[];
    };
    // UX phase B3a: the HIDDEN refusal also kept a self-deleted profile
    // (deleted and HIDDEN together) from applying; that stays.
    if (talentWithMedia.deletedAt) {
      throw new ApplicationNotAllowedError(
        "Publish your profile before applying",
      );
    }

    // 2. Verify selected media ownership — talent can only attach assets
    // they own. We check against the populated mediaAssets[] from the same
    // findByUserId query (no extra round trip).
    // UX phase B3b: gallery media only; the AUDIO voice sample lives on the
    // profile and is refused here like a foreign id.
    const ownedMediaIds = new Set(
      (talentWithMedia.mediaAssets ?? [])
        .filter((m) => m.deletedAt === null && m.kind !== "AUDIO")
        .map((m) => m.id),
    );
    for (const mediaId of input.selectedMediaIds) {
      if (!ownedMediaIds.has(mediaId)) {
        throw new ApplicationNotAllowedError(
          `Selected media ${mediaId} not owned by this talent`,
        );
      }
    }

    // 3. Load role + project for the open-role check. We hit the
    // application repo's prisma instance via a fresh findById — but we
    // don't have an application yet. Use a quick existence check on the
    // role itself.
    const existingPair = await this.repo.findByRoleAndTalent(roleId, talent.id);
    if (existingPair) {
      throw new ApplicationExistsError("You have already applied to this role");
    }

    // 4. Project state check via a side query. Cheap because we already
    // need the role for the Prisma create's `connect` call.
    const switchOn = this.guardianMinors.isOn();
    const role = await this.findOpenRole(roleId, switchOn);

    // Round 4 simplification 02: no applying to a producer the talent has
    // blocked. Only the talent sees this answer, so it can name the block;
    // params.reason lets the app offer the unblock. A block that lands
    // while this apply is in flight is not re-checked: the application then
    // waits in To review, where every producer change answers
    // APPLICATION_CLOSED.
    const blocked = talent.blockedProducers ?? [];
    if (blocked.length > 0) {
      const producerId = await this.repo.findRoleProducerId(role.id);
      if (producerId !== null && blocked.includes(producerId)) {
        throw new ApplicationNotAllowedError(
          "You blocked this producer",
          "Unblock them to apply to their roles.",
          { reason: APPLY_REFUSED_PRODUCER_BLOCKED },
        );
      }
    }

    // Decision F (2026-09-15, QA F-13/T-20/P-27): gender and age stay soft —
    // the producer sees the mismatch — but a minor is hard-blocked. Since
    // 2026-11-02 ON-SET has no minor roles, so a legacy KID row is no
    // exception. UX phase B7: with the switch on, roles for guardian-managed
    // minors take exactly those profiles, with approved guardian consent,
    // and every other role adults only.
    if (switchOn) {
      assertAgeGroupMayApply(talent, role);
    } else {
      const age = ageFrom(talent.dob ?? null);
      const isMinor =
        talent.isMinor === true || (age !== null && age < TALENT_MIN_AGE_YEARS);
      if (isMinor) {
        throw new ApplicationNotAllowedError("This role is for adult talent");
      }
    }

    // Score the application against the role's brief. Frozen here because
    // the trust-first order is a Prisma `orderBy`, which cannot count an
    // array intersection at read time. It never blocks the apply — a missing
    // skill costs rank, not the opportunity.
    const roleSkills = await this.repo.findRoleSkills(role.id);
    const hits = roleSkills
      ? countSkillHits(roleSkills, talent.skills ?? [])
      : NO_SKILL_HITS;

    let created: ApplicationWithEmbeds;
    try {
      created = await this.repo.create(
        {
          role: { connect: { id: role.id } },
          talent: { connect: { id: talent.id } },
          // Q1.3: one contact-leak policy — notes are redacted like chat.
          note: redactContactDetails(input.note) ?? null,
          selectedMediaIds: input.selectedMediaIds,
          ...hits,
        },
        consentWrite(userId, input.consents),
      );
    } catch (err) {
      // Parallel applies all pass the existence check above; the
      // (roleId, talentId) unique key settles it. Same answer as the check.
      if (isUniqueViolation(err)) {
        throw new ApplicationExistsError(
          "You have already applied to this role",
        );
      }
      throw err;
    }

    // Sprint 10: lets the invitation listener flip a PENDING invite for
    // this (role, talent) pair to ACCEPTED without coupling the modules.
    const submittedPayload: ApplicationSubmittedPayload = {
      applicationId: created.id,
      roleId: created.roleId,
      talentId: created.talentId,
      producerId: created.role.project.producerId,
    };
    await emitSettled(
      this.events,
      Events.ApplicationSubmitted,
      submittedPayload,
    );

    return toApplicationView(created, "talent");
  }

  /** Talent: list own applications, newest first, with role embed. */
  async listForTalent(
    userId: string,
    cursor: string | undefined,
    limit: number,
  ): Promise<ApplicationListResult> {
    const talent = await this.talents.findByUserId(userId);
    if (!talent) {
      throw new ForbiddenError("Talent profile required");
    }
    const cursorId = decodeCursor(cursor)?.id;
    const rows = await this.repo.listForTalent(talent.id, cursorId, limit);
    const hasMore = rows.length > limit;
    const items = (hasMore ? rows.slice(0, limit) : rows).map((r) =>
      toApplicationView(r, "talent"),
    );
    const nextCursor =
      hasMore && items.length > 0
        ? encodeCursor({ id: items[items.length - 1].id })
        : null;
    return { items, nextCursor };
  }

  /**
   * Talent withdraws. Allowed from SUBMITTED or SHORTLISTED only — once
   * BOOKED the booking flow takes over (talent must cancel via the
   * booking module, Sprint 5).
   */
  async withdraw(
    userId: string,
    applicationId: string,
  ): Promise<ApplicationView> {
    const app = await this.expectTalentOwnership(userId, applicationId);
    const updated = await this.transition(
      app,
      LEAVABLE,
      "WITHDRAWN",
      "withdraw",
    );
    // Notify producer that the talent walked away — they need to know so
    // they can re-shortlist or re-pivot. Recipient is the project owner.
    await this.emitStatusEvent(
      Events.ApplicationWithdrawn,
      updated,
      "producer",
    );
    return toApplicationView(updated, "talent");
  }

  // ===========================================================================
  // Producer surface
  // ===========================================================================

  /** Producer: list applications for a project they can open, by folder. */
  async listForProducer(
    userId: string,
    projectId: string,
    query: ListProjectApplicationsQuery,
  ): Promise<ApplicationListResult> {
    const producer = await this.producers.findByUserId(userId);
    if (!producer) {
      throw new ForbiddenError("Producer profile required");
    }
    // Ownership up front, not inferred from the rows.
    //
    // This used to check that every returned row belonged to the caller,
    // which says nothing when the list is empty: any producer could pass any
    // projectId and get an empty 200 rather than a 404 — a cheap way to
    // probe which project ids exist. The old code knew, and said so in a
    // comment that ended "for now, skip the bulletproof check".
    //
    // 404 rather than 403, so a stranger cannot tell an existing project
    // from a made-up one. UX phase B6: the owner or any team member.
    const access = await this.access.checkById(
      userId,
      projectId,
      ProjectActions.APPLICANT_VIEW,
    );
    // Q1.7 (QA F-11): a cursor minted under one sort replayed under another
    // resumes from an arbitrary position — skipped or repeated applicants.
    // Cursors carry their sort; pre-Q1.7 cursors (no sortValue) are TRUST.
    const decoded = decodeCursor(query.cursor);
    if (decoded && (decoded.sortValue ?? "TRUST") !== query.sort) {
      throw new ValidationError("Cursor does not match the requested sort");
    }
    const cursorId = decoded?.id;
    const statuses =
      query.folder === undefined ? [] : FOLDER_TO_STATUSES[query.folder];
    const rows = await this.repo.listForProducer({
      projectId,
      statuses,
      roleId: query.roleId,
      cursorId,
      limit: query.limit,
      sort: query.sort,
      // Round 4 simplification 02: the Booked folder matches the booked
      // count, which leaves out talents who have blocked the project's
      // producer.
      ...(query.folder === "booked"
        ? { excludeBlockedBy: access.ownerProducerId }
        : {}),
      // UX phase B6: a member never sees talents who blocked their own
      // producer profile.
      ...(access.ownerProducerId !== producer.id
        ? { hiddenFromMember: producer.id }
        : {}),
    });
    const hasMore = rows.length > query.limit;
    const page = hasMore ? rows.slice(0, query.limit) : rows;
    // R-16 / UX phase B6: the team's note count per row, one grouped query.
    const noteCounts = await this.notes.countByApplication(
      page.map((r) => r.id),
      userId,
    );
    const items = page.map((r) =>
      toApplicationView(r, "producer", {
        noteCount: noteCounts.get(r.id) ?? 0,
      }),
    );
    const nextCursor =
      hasMore && items.length > 0
        ? encodeCursor({
            id: items[items.length - 1].id,
            sortValue: query.sort,
          })
        : null;
    return { items, nextCursor };
  }

  /** Producer reads a single application detail (for the review screen). */
  async getOneForProducer(
    userId: string,
    applicationId: string,
  ): Promise<ApplicationView> {
    const { app: found } = await this.expectProducerAccess(
      userId,
      applicationId,
      ProjectActions.APPLICANT_VIEW,
    );
    // Update 5: not shown while on hold, as it is not listed.
    if (found.heldAt) throw new NotFoundError("Application not found");
    // Opening the applicant counts as seeing it, the same as the applicant
    // list does (ProjectService.markApplicationsSeen). The talent reads
    // this as "Seen". UX phase B6: any team member's open counts (the stamp
    // is the project's, and every member may mark applicants seen).
    const app = found.producerSeenAt ? found : await this.stampSeen(found);
    // QA 2026-11-02: the producer could not see what the talent attached.
    // Only the detail read resolves the media; list rows stay lean.
    const [media, noteCounts] = await Promise.all([
      this.repo.findSelectedMedia(app.talentId, app.selectedMediaIds),
      this.notes.countByApplication([app.id], userId),
    ]);
    return toApplicationView(app, "producer", {
      selectedMedia: media,
      noteCount: noteCounts.get(app.id) ?? 0,
    });
  }

  /**
   * R-16: 404 unless `userId` may open the project this application's role
   * belongs to (its owner or, UX phase B6, a team member). The same check
   * (and the same 404 for a stranger's id) as every producer application
   * endpoint; 403 PROJECT_PERMISSION_DENIED when the member's permission
   * does not allow `action`. Returns the caller's permission.
   */
  async assertProducerMay(
    userId: string,
    applicationId: string,
    action: ProjectAction,
  ): Promise<ProjectPermission> {
    const { app, permission } = await this.expectProducerAccess(
      userId,
      applicationId,
      action,
    );
    // Update 5: its notes are not shown while it is on hold either.
    if (app.heldAt) throw new NotFoundError("Application not found");
    return permission;
  }

  /**
   * `assertProducerMay`, and then 403 APPLICATION_CLOSED while the
   * application's talent has blocked the project's producer (round 4
   * simplification 02). For the producer's writes outside this service (a
   * new note).
   */
  async assertProducerMayChangeApplication(
    userId: string,
    applicationId: string,
    action: ProjectAction,
  ): Promise<void> {
    const { app } = await this.expectProducerAccess(
      userId,
      applicationId,
      action,
    );
    assertOpenToProducer(app);
  }

  private async stampSeen(
    app: ApplicationWithEmbeds,
  ): Promise<ApplicationWithEmbeds> {
    const seenAt = new Date();
    await this.repo.markSeen(app.id, seenAt);
    return { ...app, producerSeenAt: seenAt };
  }

  /** Producer transitions: SUBMITTED → SHORTLISTED. */
  async shortlist(
    userId: string,
    applicationId: string,
  ): Promise<ApplicationView> {
    const { app } = await this.expectProducerAccess(
      userId,
      applicationId,
      ProjectActions.APPLICANT_SHORTLIST,
    );
    assertOpenToProducer(app);
    // QA 2026-11-02: shortlisting opens a thread with the talent, so a
    // closed or unpublished call must not start new conversations.
    assertProjectOpen(app.role.project);
    const updated = await this.transition(
      app,
      ["SUBMITTED"],
      "SHORTLISTED",
      "shortlist",
    );
    await this.emitStatusEvent(
      Events.ApplicationShortlisted,
      updated,
      "talent",
    );
    return toApplicationView(updated, "producer");
  }

  /** Producer transitions: SUBMITTED | SHORTLISTED → REJECTED. */
  async reject(
    userId: string,
    applicationId: string,
  ): Promise<ApplicationView> {
    const { app } = await this.expectProducerAccess(
      userId,
      applicationId,
      ProjectActions.APPLICANT_DECIDE,
    );
    assertOpenToProducer(app);
    const updated = await this.transition(app, LEAVABLE, "REJECTED", "reject");
    await this.emitRejected(updated);
    return toApplicationView(updated, "producer");
  }

  /**
   * ON-SET 2 (R-17) — bulk "Not this time" from the applicant list's Select
   * mode.
   *
   * All or nothing on access: if any id is unknown or belongs to a project
   * the caller cannot open, the request fails with the same 404 a single
   * reject gives and nothing is written (no partial batch, no leak of which
   * id was the foreign one); a team member whose permission does not allow
   * deciding on one of the projects gets 403 PROJECT_PERMISSION_DENIED, also
   * before anything is written (UX phase B6). Ids already out of the
   * running are SKIPPED rather than failing the batch, so a retry after a
   * dropped response is safe.
   * The rest move in one transaction; each then fires the same event a
   * single reject fires, so the talent gets the same kind, final message.
   */
  async rejectMany(
    userId: string,
    applicationIds: readonly string[],
  ): Promise<BulkRejectApplicationsResult> {
    const ids = [...new Set(applicationIds)];
    if (ids.length === 0 || ids.length > MAX_BULK_REJECT) {
      throw new ValidationError(
        "Too many applications",
        `Choose between 1 and ${MAX_BULK_REJECT} applications.`,
        { max: MAX_BULK_REJECT },
      );
    }
    const producer = await this.producers.findByUserId(userId);
    if (!producer) {
      throw new ForbiddenError("Producer profile required");
    }
    const found = await this.repo.findManyByIds(ids);
    const byId = new Map(found.map((app) => [app.id, app]));
    if (!ids.every((id) => byId.has(id))) {
      throw new NotFoundError("Application not found");
    }
    // One access check per project in the batch: every 404 before any 403,
    // so a refusal never says which id was the foreign one.
    const projects = new Map(found.map((app) => [app.role.project.id, app]));
    const permissions = await Promise.all(
      [...projects.values()].map((app) =>
        this.access.permissionOn(userId, producer.id, app.role.project),
      ),
    );
    // UX phase B6: an application a member may not see (its talent blocked
    // the member's own producer profile) is as unknown as a foreign one.
    if (
      permissions.includes(null) ||
      found.some((app) =>
        hiddenFromMember(
          app.talent.blockedProducers,
          producer.id,
          app.role.project.producerId,
        ),
      )
    ) {
      throw new NotFoundError("Application not found");
    }
    for (const permission of permissions) {
      this.access.require(
        permission,
        ProjectActions.APPLICANT_DECIDE,
        "Application not found",
      );
    }

    // An application whose talent has blocked the project's producer is
    // closed: SKIPPED, like one already out of the running, never a failed
    // batch (round 4 simplification 02).
    // Update 5: one on hold is SKIPPED the same way.
    const rejectable = ids.filter((id) => {
      const app = byId.get(id) as ApplicationWithEmbeds;
      return (
        LEAVABLE.includes(app.status) && !isClosedToProducer(app) && !app.heldAt
      );
    });
    const moved =
      rejectable.length > 0
        ? await this.repo.transitionMany(rejectable, LEAVABLE, "REJECTED", {
            offersCancelledBy: "PRODUCER",
          })
        : [];
    const movedById = new Map(
      moved.map(({ application }) => [application.id, application]),
    );
    // Events after the commit, never inside it (see emitSettled), and in
    // request order so notifications arrive in the order the producer chose.
    // The writes are committed: one bad emit must neither turn this into a
    // 500 nor cost the people after it their message. The talent hears from
    // each project's producer (UX phase B6: a team member's batch can span
    // several owners), each looked up once.
    const owners = new Map<string, Promise<ProducerProfile | null>>([
      [producer.id, Promise.resolve(producer)],
    ]);
    for (const id of ids) {
      const updated = movedById.get(id);
      if (!updated) continue;
      try {
        const ownerId = updated.role.project.producerId;
        if (!owners.has(ownerId)) {
          owners.set(ownerId, this.producers.findById(ownerId));
        }
        const owner = await owners.get(ownerId);
        if (!owner) continue;
        await this.emitStatusEventFor(
          Events.ApplicationRejected,
          updated,
          "talent",
          owner,
        );
      } catch (err) {
        this.logger.error(
          `Bulk reject: event for application ${id} failed: ${err instanceof Error ? err.message : String(err)}`,
          err instanceof Error ? err.stack : undefined,
        );
      }
    }

    return {
      results: ids.map((id) => {
        const updated = movedById.get(id);
        return updated
          ? {
              applicationId: id,
              outcome: BULK_REJECT_OUTCOMES.REJECTED,
              status: updated.status,
            }
          : {
              // Final already, or lost a race (a withdraw or an accept)
              // between the read and the write: left as it was.
              applicationId: id,
              outcome: BULK_REJECT_OUTCOMES.SKIPPED,
              status: (byId.get(id) as ApplicationWithEmbeds).status,
            };
      }),
    };
  }

  /** What a reject tells the world, shared by the single and bulk paths. */
  private async emitRejected(updated: ApplicationWithEmbeds): Promise<void> {
    await this.emitStatusEvent(Events.ApplicationRejected, updated, "talent");
  }

  /**
   * ON-SET Phase 9 — producer takes an applicant back off the shortlist:
   * SHORTLISTED → SUBMITTED.
   *
   * There was no way back before this. Shortlist was a one-way door, so the
   * only correction available for a mis-tapped row was Reject — which
   * notifies the talent that they are out of a job they were never
   * considered for.
   *
   * This emits NOTHING, and that is the design. Un-shortlisting is a
   * correction tool: the producer tapped the wrong row, and the kindest fix
   * for a talent who has already been told they are shortlisted is silence,
   * not a second notification retracting the first. A producer who has
   * genuinely changed their mind should reject, which does notify, and says
   * so honestly.
   *
   * The thread that shortlisting opened is left alone. A conversation both
   * sides have had is not the producer's to delete, and messages already
   * sent do not become un-sent because the folder changed. An ISSUED offer
   * is NOT left alone: it was made from the shortlist, so it is cancelled.
   */
  async unshortlist(
    userId: string,
    applicationId: string,
  ): Promise<ApplicationView> {
    const { app } = await this.expectProducerAccess(
      userId,
      applicationId,
      ProjectActions.APPLICANT_DECIDE,
    );
    assertOpenToProducer(app);
    const { application: updated, cancelledBookingIds } =
      await this.transitionCancellingOffers(
        app,
        ["SHORTLISTED"],
        "SUBMITTED",
        "unshortlist",
      );
    await this.emitOfferCancelled(updated, cancelledBookingIds);
    return toApplicationView(updated, "producer");
  }

  /**
   * A talent edited their own skills — re-score their live applications.
   *
   * Driven by the ProfileUpdated event rather than called directly, so the
   * talent module never has to know the application module exists. Returns
   * the number of rows corrected, for the listener's log line.
   */
  async rescoreForTalent(
    talentId: string,
    skills: readonly string[],
  ): Promise<number> {
    return this.repo.recomputeSkillHitsForTalent(
      talentId,
      skills,
      LIVE_APPLICATION_STATUSES,
    );
  }

  /**
   * Q2.8 (QA P-26): the role's skill lists changed. Same contract as
   * rescoreForTalent, driven by the RoleSkillsUpdated event.
   */
  async rescoreForRole(roleId: string): Promise<number> {
    return this.repo.recomputeSkillHitsForRole(
      roleId,
      LIVE_APPLICATION_STATUSES,
    );
  }

  // ===========================================================================
  // Helpers
  // ===========================================================================

  /**
   * Load + verify the role is open for applications (roleNotOpenReason in
   * role-open.ts, the rule invitations share). The repository's
   * `findRoleForApply` returns the minimum projection needed — no full
   * role/project hydration.
   */
  private async findOpenRole(
    roleId: string,
    guardianMinors: boolean,
  ): Promise<{ id: string; ageGroup: string | null }> {
    const role = await this.repo.findRoleForApply(roleId);
    if (!role) {
      throw new NotFoundError("Role not found");
    }
    const reason = roleNotOpenReason(role, new Date(), { guardianMinors });
    if (reason !== null) {
      throw new RoleNotOpenError(ROLE_NOT_OPEN_MESSAGES[reason]);
    }
    return { id: role.id, ageGroup: role.ageGroup };
  }

  /**
   * Run a status-guarded transition and turn "lost the race / wrong state"
   * into a 409. `from` is checked again inside the write, so the read in
   * the caller is only the fast path.
   */
  private async transition(
    app: ApplicationWithEmbeds,
    from: readonly ApplicationStatus[],
    to: ApplicationStatus,
    verb: string,
  ): Promise<ApplicationWithEmbeds> {
    const { application } = await this.transitionCancellingOffers(
      app,
      from,
      to,
      verb,
    );
    return application;
  }

  /**
   * `transition`, also returning the ids of the ISSUED offers it cancelled.
   * Withdraw and reject need no booking event for those: their own status
   * event already notifies and closes the thread. Unshortlist does.
   */
  private async transitionCancellingOffers(
    app: ApplicationWithEmbeds,
    from: readonly ApplicationStatus[],
    to: ApplicationStatus,
    verb: string,
  ): Promise<{
    application: ApplicationWithEmbeds;
    cancelledBookingIds: string[];
  }> {
    const updated = from.includes(app.status)
      ? await this.repo.transition(app.id, from, to, {
          offersCancelledBy: OFFER_CANCELLED_BY[to] ?? null,
        })
      : null;
    if (!updated) {
      throw new ApplicationInvalidTransitionError(
        `Cannot ${verb} this application`,
        `Cannot ${verb} an application that is ${app.status.toLowerCase()}.`,
        { status: app.status },
      );
    }
    return updated;
  }

  /** Talent ownership check — application's talentId === actor's talent.id. */
  private async expectTalentOwnership(
    userId: string,
    applicationId: string,
  ): Promise<ApplicationWithEmbeds> {
    const talent = await this.talents.findByUserId(userId);
    if (!talent) {
      throw new ForbiddenError("Talent profile required");
    }
    const app = await this.repo.findById(applicationId);
    if (!app) throw new NotFoundError("Application not found");
    if (app.talentId !== talent.id) {
      // 404 not 403 — don't leak the existence of another talent's
      // application id.
      throw new NotFoundError("Application not found");
    }
    return app;
  }

  /**
   * Producer access check: the actor owns the application's project or
   * (UX phase B6) is on its team with a permission that allows `action`.
   * 404 without access, and for a member whose own producer profile the
   * talent blocked; 403 PROJECT_PERMISSION_DENIED for a member the matrix
   * refuses.
   */
  private async expectProducerAccess(
    userId: string,
    applicationId: string,
    action: ProjectAction,
  ): Promise<{ app: ApplicationWithEmbeds; permission: ProjectPermission }> {
    const producer = await this.producers.findByUserId(userId);
    if (!producer) {
      throw new ForbiddenError("Producer profile required");
    }
    const app = await this.repo.findById(applicationId);
    if (!app) throw new NotFoundError("Application not found");
    const permission = await this.access.check(
      userId,
      producer.id,
      app.role.project,
      action,
      "Application not found",
    );
    if (
      hiddenFromMember(
        app.talent.blockedProducers,
        producer.id,
        app.role.project.producerId,
      )
    ) {
      throw new NotFoundError("Application not found");
    }
    return { app, permission };
  }

  // ---------------------------------------------------------------------------
  // Event emission
  // ---------------------------------------------------------------------------
  // Sprint 5: every successful state transition fires a domain event so the
  // notification listener (and any future subscribers — push delivery,
  // analytics, audit log) can react. The recipient parameter resolves to a
  // userId synchronously here so the listener doesn't need a second look-up
  // pass.

  private async emitStatusEvent(
    event: (typeof Events)[keyof typeof Events],
    app: ApplicationWithEmbeds,
    recipientSide: "talent" | "producer",
  ): Promise<void> {
    const producer = await this.producers.findById(app.role.project.producerId);
    if (!producer) {
      // Should never happen — producer must exist for the project to exist.
      // Skip emission rather than break the original write.
      return;
    }
    await this.emitStatusEventFor(event, app, recipientSide, producer);
  }

  /** `emitStatusEvent` with the project's producer already in hand. */
  private async emitStatusEventFor(
    event: (typeof Events)[keyof typeof Events],
    app: ApplicationWithEmbeds,
    recipientSide: "talent" | "producer",
    producer: Pick<ProducerProfile, "id" | "userId" | "companyName">,
  ): Promise<void> {
    const project = app.role.project;
    let recipientUserId: string | null;
    if (recipientSide === "talent") {
      recipientUserId = app.talent.userId ?? null;
    } else {
      recipientUserId = producer.userId;
    }
    if (!recipientUserId) return;

    const talentUserId = app.talent.userId;
    const payload: ApplicationStatusChangedPayload = {
      applicationId: app.id,
      roleId: app.roleId,
      talentId: app.talentId,
      producerId: producer.id,
      // Sprint 6: messaging listener needs both user ids for thread create
      talentUserId,
      producerUserId: producer.userId,
      recipientUserId,
      roleTitle: app.role.title,
      projectTitle: project.title,
      producerCompanyName: producer.companyName,
      talentDisplayName: app.talent.displayName,
    };
    await emitSettled(this.events, event, payload);
  }

  /** Tells the talent an offer went away with the shortlist it came from. */
  private async emitOfferCancelled(
    app: ApplicationWithEmbeds,
    bookingIds: readonly string[],
  ): Promise<void> {
    if (bookingIds.length === 0 || !app.talent.userId) return;
    const producer = await this.producers.findById(app.role.project.producerId);
    if (!producer) return;
    for (const bookingId of bookingIds) {
      const payload: BookingEventPayload = {
        bookingId,
        applicationId: app.id,
        roleId: app.roleId,
        talentId: app.talentId,
        producerId: producer.id,
        recipientUserId: app.talent.userId,
        roleTitle: app.role.title,
        projectTitle: app.role.project.title,
        producerCompanyName: producer.companyName,
        talentDisplayName: app.talent.displayName,
      };
      await emitSettled(this.events, Events.BookingCancelled, payload);
    }
  }
}

/**
 * Round 4 simplification 02: has the application's talent blocked the
 * producer who owns it? The producer can still read it; every change they
 * try answers 403 APPLICATION_CLOSED. The block's own cascade withdrew what
 * was open (SUBMITTED / SHORTLISTED), so this is for what it left (BOOKED,
 * REJECTED, WITHDRAWN) and anything the talent sends the producer after.
 */
function isClosedToProducer(app: ApplicationWithEmbeds): boolean {
  return app.talent.blockedProducers.includes(app.role.project.producerId);
}

function assertOpenToProducer(app: ApplicationWithEmbeds): void {
  // Update 5: its talent deleted their account less than 7 days ago;
  // nothing changes on it until they are back or the day-7 release
  // withdraws it.
  if (app.heldAt) throw new OnHoldError();
  if (isClosedToProducer(app)) throw new ApplicationClosedError();
}
