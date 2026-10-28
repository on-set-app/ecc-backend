import { Injectable } from "@nestjs/common";

import {
  platformDayStartUtc,
  platformMonthStart,
  type HubInvitation,
  type HubNextDeadline,
  type HubNextShoot,
  type HubView,
} from "@shared";

import { NotFoundError } from "../../common/errors/app-error";
import { ConflictService } from "../availability/conflict.service";
import { TalentRepository } from "../talent/talent.repository";

import {
  HubRepository,
  type HubDeadlineRow,
  type HubInvitationRow,
  type HubShootRow,
} from "./hub.repository";

// =============================================================================
// HubService — ON-SET Phase 8.
// -----------------------------------------------------------------------------
// `GET /v1/talents/me/hub` is the first request a talent makes on opening the
// app, and it replaces their home screen. It is one aggregate rather than
// five reads because a home screen that paints in five stages reads as a
// broken app, not a fast one.
//
// Every read fires together in one Promise.all — seven queries, no waterfall
// and no N+1. In particular the conflict check for the invitation cards uses
// ONE pre-loaded schedule rather than one lookup per card. Each query is
// covered by an index named in the Phase 8 migration.
// =============================================================================

@Injectable()
export class HubService {
  constructor(
    private readonly repo: HubRepository,
    private readonly talents: TalentRepository,
    private readonly conflicts: ConflictService,
  ) {}

  async load(userId: string, now: Date = new Date()): Promise<HubView> {
    const talent = await this.talents.findByUserId(userId);
    if (!talent) throw new NotFoundError("Talent profile not found");

    const monthStart = platformDayStartUtc(platformMonthStart(now));

    const [
      shoot,
      deadline,
      invitations,
      pendingApplications,
      savedDrafts,
      tapesRequested,
      completedThisMonth,
      schedule,
    ] = await Promise.all([
      this.repo.findNextShoot(talent.id, now),
      this.repo.findNextDeadline(talent.id, now),
      this.repo.listPendingInvitations(talent.id),
      this.repo.countPendingApplications(talent.id),
      this.repo.countSavedDrafts(talent.id),
      this.repo.countTapesRequested(talent.id),
      this.repo.countCompletedSince(talent.id, monthStart),
      this.conflicts.loadSchedule(talent.id, now),
    ]);

    return {
      nextShoot: shoot ? toNextShoot(shoot) : null,
      nextDeadline: deadline ? toNextDeadline(deadline) : null,
      invitations: invitations.map((inv) =>
        toHubInvitation(
          inv,
          this.conflicts.check(schedule, {
            id: inv.role.project.id,
            shootStart: inv.role.project.shootStart,
            shootEnd: inv.role.project.shootEnd,
            shootMode: inv.role.project.shootMode,
            shootDays: inv.role.project.shootDays,
          }),
        ),
      ),
      counters: {
        pendingApplications,
        savedDrafts,
        tapesRequested,
        completedThisMonth,
      },
    };
  }
}

function toNextShoot(row: HubShootRow): HubNextShoot | null {
  const project = row.role.project;
  // The query already required a non-null shootStart; this narrows the type
  // without asserting, and degrades to "no next shoot" rather than throwing
  // if the predicate ever drifts from the mapper.
  if (!project.shootStart) return null;
  return {
    bookingId: row.id,
    roleId: row.role.id,
    roleTitle: row.role.title,
    projectId: project.id,
    projectTitle: project.title,
    producerName: project.producer.companyName,
    city: project.city,
    governorate: project.governorate,
    // Unconditional here, and legitimately so: every row this query returns
    // is an ACCEPTED booking held by the requesting talent, which is exactly
    // the audience the reveal rule permits.
    addressLine: project.addressLine,
    lat: project.lat,
    lng: project.lng,
    shootStart: project.shootStart.toISOString(),
    shootEnd: project.shootEnd?.toISOString() ?? null,
    shootMode: project.shootMode,
    shootDays: project.shootDays,
  };
}

function toNextDeadline(row: HubDeadlineRow): HubNextDeadline | null {
  const deadline = row.role.project.applyDeadline;
  if (!deadline) return null;
  return {
    roleId: row.role.id,
    roleTitle: row.role.title,
    projectTitle: row.role.project.title,
    applyDeadline: deadline.toISOString(),
  };
}

function toHubInvitation(
  row: HubInvitationRow,
  conflict: HubInvitation["conflict"],
): HubInvitation {
  return {
    id: row.id,
    roleId: row.role.id,
    roleTitle: row.role.title,
    projectId: row.role.project.id,
    projectTitle: row.role.project.title,
    producerName: row.producer.companyName,
    createdAt: row.createdAt.toISOString(),
    conflict,
  };
}
