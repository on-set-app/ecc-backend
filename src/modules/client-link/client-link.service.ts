import { randomInt } from "node:crypto";

import { Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";

import {
  CLIENT_LINK_MAX_ENTRIES,
  CLIENT_LINKS_MAX_ACTIVE_PER_PROJECT,
  ClientLinkStatuses,
  ProjectActions,
  type ClientLinkDetail,
  type ClientLinkListResult,
  type ClientLinkView,
  type CreateClientLinkInput,
  type UpdateClientLinkInput,
} from "@shared";

import { NotFoundError } from "../../common/errors/app-error";
import { ProjectAccessService } from "../project-team/project-access.service";

import { CLIENT_LINK_PIN_DIGITS, DAY_MS } from "./client-link.constants";
import { linkStatus } from "./client-link.eligibility";
import {
  ClientLinkApplicationsInvalidError,
  ClientLinkEntryLimitError,
  ClientLinkLimitError,
  ClientLinkProjectNotLiveError,
} from "./client-link.errors";
import { toClientLinkDetail, toClientLinkView } from "./client-link.mapper";
import {
  ClientLinkRepository,
  type CappedResult,
  type ClientLinkViewRow,
} from "./client-link.repository";
import { ClientLinkSigner } from "./client-link.signer";

/** A 4-digit PIN from the CSPRNG, zero-padded. */
export function generatePin(): string {
  return randomInt(0, 10 ** CLIENT_LINK_PIN_DIGITS)
    .toString()
    .padStart(CLIENT_LINK_PIN_DIGITS, "0");
}

/** Extensions count from the later of now and the current expiry. */
export function extendedExpiry(current: Date, days: number, now: Date): Date {
  const from = Math.max(current.getTime(), now.getTime());
  return new Date(from + days * DAY_MS);
}

// =============================================================================
// ClientLinkService — R-18, the producer's side of client links.
// -----------------------------------------------------------------------------
// Every route proves access first: a project or link the caller cannot open
// (not the owner, not on its team: UX phase B6) is a 404, exactly like the
// project endpoints, so ids cannot be probed; a team member without
// CLIENT_LINK_MANAGE gets 403 PROJECT_PERMISSION_DENIED. Applications must
// all be on the chosen role of that project.
// =============================================================================
@Injectable()
export class ClientLinkService {
  constructor(
    private readonly links: ClientLinkRepository,
    private readonly signer: ClientLinkSigner,
    private readonly access: ProjectAccessService,
  ) {}

  async list(userId: string, projectId: string): Promise<ClientLinkListResult> {
    await this.expectProject(userId, projectId);
    const now = new Date();
    const rows = await this.links.listForProject(projectId);
    return { items: rows.map((row) => this.view(row, now)) };
  }

  async create(
    userId: string,
    projectId: string,
    input: CreateClientLinkInput,
  ): Promise<ClientLinkView> {
    const project = await this.expectProject(userId, projectId);
    if (input.applicationIds.length > CLIENT_LINK_MAX_ENTRIES) {
      throw new ClientLinkEntryLimitError(
        "Too many people on one link",
        `A client link can show up to ${CLIENT_LINK_MAX_ENTRIES} people.`,
        { max: CLIENT_LINK_MAX_ENTRIES },
      );
    }
    if (!project.firstPublishedAt || project.hiddenAt) {
      throw new ClientLinkProjectNotLiveError(
        "Project is not live",
        "Client links can be made once the project has been published.",
      );
    }
    const role = await this.links.findRoleInProject(input.roleId, projectId);
    if (!role) throw new NotFoundError("Role not found");
    await this.expectApplications(
      userId,
      project.producerId,
      input.roleId,
      input.applicationIds,
    );

    const now = new Date();
    const result = await this.links.createCapped(
      {
        projectId,
        roleId: input.roleId,
        ownerUserId: userId,
        name: input.name,
        includePhotos: input.includePhotos,
        includeNotes: input.includeNotes,
        pin: input.requirePin ? generatePin() : null,
        expiresAt: new Date(now.getTime() + input.expiresInDays * DAY_MS),
        applicationIds: input.applicationIds,
      },
      CLIENT_LINKS_MAX_ACTIVE_PER_PROJECT,
      now,
    );
    return this.view(this.unwrap(result), now);
  }

  async detail(userId: string, linkId: string): Promise<ClientLinkDetail> {
    const row = await this.links.findDetail(linkId);
    if (!row) throw new NotFoundError("Client link not found");
    await this.expectLinkAccess(userId, row.projectId);
    return toClientLinkDetail(row, this.signer.urlFor(row.id));
  }

  async update(
    userId: string,
    linkId: string,
    input: UpdateClientLinkInput,
  ): Promise<ClientLinkView> {
    const row = await this.links.findLink(linkId);
    if (!row) throw new NotFoundError("Client link not found");
    await this.expectLinkAccess(userId, row.projectId);
    const now = new Date();

    const data: Prisma.ClientLinkUpdateInput = {};
    if (input.name !== undefined) data.name = input.name;
    if (input.disabled === true) data.disabledAt = row.disabledAt ?? now;
    if (input.disabled === false) data.disabledAt = null;
    const expiresAt =
      input.extendByDays !== undefined
        ? extendedExpiry(row.expiresAt, input.extendByDays, now)
        : row.expiresAt;
    if (input.extendByDays !== undefined) data.expiresAt = expiresAt;

    const disabledAt =
      input.disabled === undefined
        ? row.disabledAt
        : input.disabled
          ? now
          : null;
    const wasActive = linkStatus(row, now) === ClientLinkStatuses.Active;
    const willBeActive =
      linkStatus({ disabledAt, expiresAt }, now) === ClientLinkStatuses.Active;

    // Only a change that makes the link active again can break the cap.
    if (willBeActive && !wasActive) {
      const result = await this.links.updateCapped(
        linkId,
        row.projectId,
        data,
        CLIENT_LINKS_MAX_ACTIVE_PER_PROJECT,
        now,
      );
      return this.view(this.unwrap(result), now);
    }
    return this.view(await this.links.update(linkId, data), now);
  }

  private view(row: ClientLinkViewRow, now: Date): ClientLinkView {
    return toClientLinkView(row, this.signer.urlFor(row.id), now);
  }

  private unwrap(result: CappedResult<ClientLinkViewRow>): ClientLinkViewRow {
    if (result.kind === "limit") {
      throw new ClientLinkLimitError(
        "Too many active client links",
        `A project can have up to ${CLIENT_LINKS_MAX_ACTIVE_PER_PROJECT} active client links. Turn one off first.`,
        { max: CLIENT_LINKS_MAX_ACTIVE_PER_PROJECT },
      );
    }
    return result.value;
  }

  private async expectProject(userId: string, projectId: string) {
    // 404 rather than 403, like the project endpoints: ids cannot be probed.
    await this.access.checkById(
      userId,
      projectId,
      ProjectActions.CLIENT_LINK_MANAGE,
    );
    const project = await this.links.findProject(projectId);
    if (!project) throw new NotFoundError("Project not found");
    return project;
  }

  private async expectLinkAccess(
    userId: string,
    projectId: string,
  ): Promise<void> {
    await this.access.checkById(
      userId,
      projectId,
      ProjectActions.CLIENT_LINK_MANAGE,
      "Client link not found",
    );
  }

  /**
   * Every id a live application on the role whose talent has not blocked
   * the project's producer or (UX phase B6) the caller's own producer
   * profile; a blocked one is refused like any other unusable id, so the
   * block is not revealed.
   */
  private async expectApplications(
    userId: string,
    projectProducerId: string,
    roleId: string,
    applicationIds: readonly string[],
  ): Promise<void> {
    if (new Set(applicationIds).size !== applicationIds.length) {
      throw new ClientLinkApplicationsInvalidError(
        "Duplicate applications",
        "Each person can appear on a link once.",
      );
    }
    const [found, callerProducerId] = await Promise.all([
      this.links.findApplicationsOnRole(roleId, applicationIds),
      this.links.findProducerIdOf(userId),
    ]);
    const producerIds = [projectProducerId, callerProducerId].filter(
      (id): id is string => id !== null,
    );
    const usable = found.filter(
      (a) =>
        a.status !== "WITHDRAWN" &&
        !producerIds.some((id) => a.talent.blockedProducers.includes(id)),
    );
    if (usable.length !== applicationIds.length) {
      throw new ClientLinkApplicationsInvalidError(
        "Applications not on this role",
        "Every person must have a live application on the chosen role.",
      );
    }
  }
}
