import { Injectable } from "@nestjs/common";

import {
  nextShootDay,
  platformDayStartUtc,
  platformMonthStart,
  projectDayWindow,
  shootDayToIso,
  toPlatformDay,
  type HubInvitation,
  type HubNextDeadline,
  type HubNextShoot,
  type HubView,
} from "@shared";

import { NotFoundError } from "../../common/errors/app-error";
import { ConflictService } from "../availability/conflict.service";
import { publishedLocation } from "../project/published-location";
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
      shoots,
      deadline,
      invitations,
      pendingApplications,
      savedDrafts,
      tapesRequested,
      completedThisMonth,
      schedule,
    ] = await Promise.all([
      this.repo.findUpcomingShoots(talent.id, now),
      this.repo.findNextDeadline(talent.id, now),
      this.repo.listPendingInvitations(talent.id),
      this.repo.countPendingApplications(talent.id),
      this.repo.countSavedDrafts(talent.id),
      this.repo.countTapesRequested(talent.id),
      this.repo.countCompletedSince(talent.id, monthStart),
      this.conflicts.loadSchedule(talent.id, now),
    ]);

    return {
      nextShoot: pickNextShoot(shoots, toPlatformDay(now)),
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

/**
 * The booking whose next shoot day is soonest. Ties keep the query's
 * shootStart order. A row with no shoot day left (or no dates at all) is
 * skipped rather than reported.
 */
function pickNextShoot(
  rows: readonly HubShootRow[],
  today: string,
): HubNextShoot | null {
  let best: { row: HubShootRow; day: string } | null = null;
  for (const row of rows) {
    const p = row.role.project;
    const day = nextShootDay(
      projectDayWindow(p.shootStart, p.shootEnd, p.shootMode, p.shootDays),
      today,
    );
    if (day && (!best || day < best.day)) best = { row, day };
  }
  return best ? toNextShoot(best.row, best.day) : null;
}

/**
 * `shootStart` on the hub card is the NEXT shoot day: a DAYS project's
 * upcoming listed day, or today for a RANGE shoot already under way — the
 * card's countdown and date span then describe what is left. A shoot that
 * has not started keeps its stored instant. shootEnd/shootDays are the
 * project's own.
 */
function toNextShoot(row: HubShootRow, nextDay: string): HubNextShoot | null {
  const project = row.role.project;
  // A row only gets here with a next shoot day, so it has dates; this
  // narrows the type without asserting.
  if (!project.shootStart) return null;
  const startsNext = toPlatformDay(project.shootStart) === nextDay;
  return {
    bookingId: row.id,
    roleId: row.role.id,
    roleTitle: row.role.title,
    projectId: project.id,
    projectTitle: project.title,
    producerName: project.producer.companyName,
    ...publishedLocation(project),
    // Unconditional here, and legitimately so: every row this query returns
    // is an ACCEPTED booking held by the requesting talent, which is exactly
    // the audience the reveal rule permits.
    addressLine: project.addressLine,
    lat: project.lat,
    lng: project.lng,
    shootStart: startsNext
      ? project.shootStart.toISOString()
      : shootDayToIso(nextDay),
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
