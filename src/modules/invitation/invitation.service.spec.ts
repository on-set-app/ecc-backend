import type { EventEmitter2 } from "@nestjs/event-emitter";
import { Prisma } from "@prisma/client";

import { Events } from "@shared";

import { ForbiddenError, NotFoundError } from "../../common/errors/app-error";
import {
  InvitationNotAllowedError,
  InvitationNotPendingError,
  TalentProfileUnavailableError,
} from "../../common/errors/domain-errors";
import { fakeProjectAccess } from "../../../test/helpers/project-access";
import type { ApplicationRepository } from "../application/application.repository";
import type { ProducerRepository } from "../producer/producer.repository";
import type { TalentRepository } from "../talent/talent.repository";
import type { TalentService } from "../talent/talent.service";
import { GuardianMinors } from "../guardian/guardian-minors";

import type {
  InvitationRepository,
  InvitationWithEmbeds,
} from "./invitation.repository";
import { InvitationService } from "./invitation.service";

// =============================================================================
// InvitationService spec — ownership leak guards, open-role gate, talent
// visibility rules, pair conflicts, event emission, decline transitions.
// =============================================================================

const PRODUCER = { id: "p1", userId: "u-prod", companyName: "Mizan Studios" };
const TALENT = {
  id: "t1",
  userId: "u-talent",
  displayName: "Sara Test",
  deletedAt: null,
  visibility: "PUBLIC",
  blockedProducers: [] as string[],
  isMinor: false,
  guardianConsentStatus: null as string | null,
};
// findRoleForInvite's shape for an open role on a live project whose
// producer is in good standing.
const OPEN_ROLE = {
  id: "r1",
  title: "Lead",
  category: "ACTOR",
  projectId: "proj1",
  closedAt: null as Date | null,
  ageMin: null as number | null,
  ageMax: null as number | null,
  project: {
    title: "Cairo Nights",
    producerId: "p1",
    status: "PUBLISHED",
    shootEnd: null as Date | null,
    applyDeadline: null as Date | null,
    deletedAt: null as Date | null,
    hiddenAt: null as Date | null,
    producer: {
      deletedAt: null as Date | null,
      hiddenAt: null as Date | null,
      user: {
        deletedAt: null as Date | null,
        suspendedAt: null as Date | null,
      },
      companyName: "Mizan Studios",
    },
  },
};

function makeInvitationRow(
  overrides: Partial<InvitationWithEmbeds> = {},
): InvitationWithEmbeds {
  return {
    id: "inv1",
    roleId: "r1",
    talentId: "t1",
    producerId: "p1",
    note: null,
    status: "PENDING",
    createdAt: new Date("2026-01-01T10:00:00Z"),
    respondedAt: null,
    role: {
      id: "r1",
      title: "Lead",
      projectId: "proj1",
      category: "ACTOR",
      payStatus: "PAID",
      payAmountEgp: 5000,
      project: { title: "Cairo Nights" },
    },
    producer: { id: "p1", companyName: "Mizan Studios", verified: true },
    ...overrides,
  } as InvitationWithEmbeds;
}

function makeService(
  overrides: {
    role?: typeof OPEN_ROLE | null;
    talent?: typeof TALENT | null;
    // UX phase B6: `${projectId}:${userId}` → permission.
    members?: Record<string, "EDITOR" | "REVIEWER" | "VIEWER">;
    // UX phase B6: the member projects' owners (memberProjects reads them).
    projects?: Record<string, { producerId: string; userId: string }>;
    // UX phase B7: the GUARDIAN_MINORS switch (off unless a test says).
    guardianMinors?: boolean;
  } = {},
) {
  const repo = {
    findByRoleAndTalent: jest.fn().mockResolvedValue(null),
    findRoleForInvite: jest
      .fn()
      .mockResolvedValue(
        overrides.role === undefined ? OPEN_ROLE : overrides.role,
      ),
    findById: jest.fn().mockResolvedValue(makeInvitationRow()),
    create: jest.fn().mockResolvedValue(makeInvitationRow()),
    listPendingForTalent: jest.fn().mockResolvedValue([]),
    listSentByProducer: jest.fn().mockResolvedValue([]),
    decline: jest.fn().mockResolvedValue(undefined),
    markAcceptedByPair: jest.fn(),
    listOpenRoleCandidates: jest.fn().mockResolvedValue([]),
    findApplicationsForTalent: jest.fn().mockResolvedValue([]),
    findInvitationsForTalent: jest.fn().mockResolvedValue([]),
  };
  const producers = { findByUserId: jest.fn().mockResolvedValue(PRODUCER) };
  const talents = {
    findByUserId: jest.fn().mockResolvedValue(TALENT),
    findById: jest
      .fn()
      .mockResolvedValue(
        overrides.talent === undefined ? TALENT : overrides.talent,
      ),
  };
  const applications = {
    findByRoleAndTalent: jest.fn().mockResolvedValue(null),
  };
  const events = { emitAsync: jest.fn() };
  const talentViews = {
    assertProducerMayViewById: jest
      .fn()
      .mockResolvedValue(
        overrides.talent === undefined ? TALENT : overrides.talent,
      ),
  };
  const service = new InvitationService(
    repo as unknown as InvitationRepository,
    producers as unknown as ProducerRepository,
    talents as unknown as TalentRepository,
    applications as unknown as ApplicationRepository,
    events as unknown as EventEmitter2,
    talentViews as unknown as TalentService,
    fakeProjectAccess({
      members: overrides.members,
      projects: overrides.projects,
    }).access,
    GuardianMinors.fixed(overrides.guardianMinors ?? false),
  );
  return {
    service,
    repo,
    producers,
    talents,
    applications,
    events,
    talentViews,
  };
}

const INPUT = { roleId: "r1", talentId: "t1" };

describe("InvitationService.invite", () => {
  it("creates the invite and notifies the talent", async () => {
    const { service, events } = makeService();
    const view = await service.invite("u-prod", INPUT);
    expect(view.id).toBe("inv1");
    expect(view.role?.projectTitle).toBe("Cairo Nights");
    expect(events.emitAsync).toHaveBeenCalledWith(
      Events.InvitationCreated,
      expect.objectContaining({ recipientUserId: "u-talent" }),
    );
  });

  it("redacts contact details from the note before storing it", async () => {
    const { service, repo } = makeService();
    await service.invite("u-prod", {
      ...INPUT,
      note: "Call me on 01012345678 to talk",
    });
    const stored = (repo.create.mock.calls[0]?.[0] as { note: string }).note;
    expect(stored).not.toContain("01012345678");
    expect(stored).toContain("[hidden]");
  });

  it("requires a producer profile", async () => {
    const { service, producers } = makeService();
    producers.findByUserId.mockResolvedValueOnce(null);
    await expect(service.invite("u-x", INPUT)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });

  it("404s on someone else's role (no ownership leak)", async () => {
    const { service } = makeService({
      role: {
        ...OPEN_ROLE,
        project: { ...OPEN_ROLE.project, producerId: "p-other" },
      },
    });
    await expect(service.invite("u-prod", INPUT)).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it("rejects closed roles", async () => {
    const { service } = makeService({
      role: { ...OPEN_ROLE, closedAt: new Date() },
    });
    await expect(service.invite("u-prod", INPUT)).rejects.toBeInstanceOf(
      InvitationNotAllowedError,
    );
  });

  it("404s when the talent has blocked this producer", async () => {
    const { service } = makeService({
      talent: { ...TALENT, blockedProducers: ["p1"] },
    });
    await expect(service.invite("u-prod", INPUT)).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it("404s for non-PUBLIC talent profiles", async () => {
    const { service } = makeService({
      talent: { ...TALENT, visibility: "APPLICATIONS_ONLY" },
    });
    await expect(service.invite("u-prod", INPUT)).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it("rejects when the talent already applied", async () => {
    const { service, applications } = makeService();
    applications.findByRoleAndTalent.mockResolvedValueOnce({ id: "app1" });
    await expect(service.invite("u-prod", INPUT)).rejects.toBeInstanceOf(
      InvitationNotAllowedError,
    );
  });

  it("refuses a repeat invite for the same pair: 403 ALREADY_INVITED", async () => {
    const { service, repo } = makeService();
    repo.findByRoleAndTalent.mockResolvedValueOnce(makeInvitationRow());
    await expect(service.invite("u-prod", INPUT)).rejects.toMatchObject({
      status: 403,
      code: "INVITATION_NOT_ALLOWED",
      params: { reason: "ALREADY_INVITED" },
    });
    expect(repo.create).not.toHaveBeenCalled();
  });
});

describe("InvitationService.decline", () => {
  it("declines a pending invitation", async () => {
    const { service, repo } = makeService();
    repo.findById
      .mockResolvedValueOnce(makeInvitationRow())
      .mockResolvedValueOnce(makeInvitationRow({ status: "DECLINED" }));
    const view = await service.decline("u-talent", "inv1");
    expect(repo.decline).toHaveBeenCalledWith("inv1");
    expect(view.status).toBe("DECLINED");
  });

  it("404s on another talent's invitation", async () => {
    const { service, repo } = makeService();
    repo.findById.mockResolvedValueOnce(
      makeInvitationRow({ talentId: "t-other" }),
    );
    await expect(service.decline("u-talent", "inv1")).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it("conflicts when already answered", async () => {
    const { service, repo } = makeService();
    repo.findById.mockResolvedValueOnce(
      makeInvitationRow({ status: "ACCEPTED" }),
    );
    await expect(service.decline("u-talent", "inv1")).rejects.toBeInstanceOf(
      InvitationNotPendingError,
    );
  });
});

// =============================================================================
// Round 4 set 2 — the Calendar is gone. InvitationView keeps the deprecated
// `conflict` field for one release (the round-4 app parses it) and always
// sends null: nothing is checked.
// =============================================================================

describe("invitation conflict field (deprecated)", () => {
  it("is null on every card of the talent's list", async () => {
    const { service, repo, talents } = makeService();
    talents.findByUserId.mockResolvedValue({ id: "t1", userId: "u1" });
    repo.listPendingForTalent.mockResolvedValue([
      makeInvitationRow({ id: "i1" }),
      makeInvitationRow({ id: "i2" }),
    ]);

    const result = await service.listMine("u1", { limit: 20 } as never);

    expect(result.items.map((item) => item.conflict)).toEqual([null, null]);
  });

  it("is null on the producer-side create response", async () => {
    const { service, repo, producers, talents, applications } = makeService();
    producers.findByUserId.mockResolvedValue({
      id: "p1",
      companyName: "Mizan",
    });
    repo.findRoleForInvite.mockResolvedValue(OPEN_ROLE);
    talents.findById.mockResolvedValue({
      id: "t1",
      userId: "u-t",
      deletedAt: null,
      visibility: "PUBLIC",
      blockedProducers: [],
      isMinor: false,
      guardianConsentStatus: null,
    });
    applications.findByRoleAndTalent.mockResolvedValue(null);
    repo.findByRoleAndTalent.mockResolvedValue(null);
    repo.create.mockResolvedValue(makeInvitationRow({ id: "i1" }));

    const view = await service.invite("u-p", { roleId: "r1", talentId: "t1" });

    expect(view.conflict).toBeNull();
  });
});

/** A producer with no team: their own invitations only. */
const SENT_SCOPE = { producerId: "p1" };

describe("InvitationService.listSent", () => {
  it("returns the caller's sent invitations for one talent, slim shape", async () => {
    const { service, repo } = makeService();
    repo.listSentByProducer.mockResolvedValue([
      makeInvitationRow({ status: "ACCEPTED" }),
    ]);

    const result = await service.listSent("u-prod", { talentId: "t1" });

    expect(repo.listSentByProducer).toHaveBeenCalledWith(
      expect.objectContaining({ scope: SENT_SCOPE, talentId: "t1" }),
    );
    expect(result).toEqual({
      items: [
        {
          id: "inv1",
          roleId: "r1",
          talentId: "t1",
          status: "ACCEPTED",
          createdAt: "2026-01-01T10:00:00.000Z",
        },
      ],
    });
  });

  it("passes an optional roleId filter through", async () => {
    const { service, repo } = makeService();
    await service.listSent("u-prod", { talentId: "t1", roleId: "r9" });
    expect(repo.listSentByProducer).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: SENT_SCOPE,
        talentId: "t1",
        roleId: "r9",
      }),
    );
  });

  it("403s a caller without a producer profile", async () => {
    const { service, producers } = makeService();
    producers.findByUserId.mockResolvedValue(null);
    await expect(
      service.listSent("u-x", { talentId: "t1" }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("UX phase B6: adds the projects the caller may invite to as an editor, less talents who blocked them", async () => {
    const { service, repo } = makeService({
      projects: {
        "proj-e": { producerId: "p-owner", userId: "u-owner" },
        "proj-r": { producerId: "p-owner", userId: "u-owner" },
      },
      members: { "proj-e:u-prod": "EDITOR", "proj-r:u-prod": "REVIEWER" },
    });
    await service.listSent("u-prod", { talentId: "t1" });
    expect(repo.listSentByProducer).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: {
          OR: [
            { producerId: "p1" },
            {
              role: { projectId: { in: ["proj-e"] } },
              talent: { NOT: { blockedProducers: { has: "p1" } } },
            },
          ],
        },
      }),
    );
  });
});

// =============================================================================
// Round 4 simplification — POST /v1/invitations refusals carry
// params.reason, and the open-role check is the apply rule.
// =============================================================================

describe("InvitationService.invite refusal reasons", () => {
  const refusal = (reason: string) => ({
    status: 403,
    code: "INVITATION_NOT_ALLOWED",
    params: { reason },
  });

  it("ROLE_NOT_OPEN for a role whose apply deadline has passed", async () => {
    const { service, repo } = makeService({
      role: {
        ...OPEN_ROLE,
        project: {
          ...OPEN_ROLE.project,
          applyDeadline: new Date("2020-01-01T00:00:00.000Z"),
        },
      },
    });
    await expect(service.invite("u-prod", INPUT)).rejects.toMatchObject(
      refusal("ROLE_NOT_OPEN"),
    );
    expect(repo.create).not.toHaveBeenCalled();
  });

  it.each([
    ["a closed role", { ...OPEN_ROLE, closedAt: new Date() }],
    [
      "a deleted project",
      {
        ...OPEN_ROLE,
        project: { ...OPEN_ROLE.project, deletedAt: new Date() },
      },
    ],
    [
      "an ended shoot",
      {
        ...OPEN_ROLE,
        project: {
          ...OPEN_ROLE.project,
          shootEnd: new Date("2020-01-01T00:00:00.000Z"),
        },
      },
    ],
    ["a legacy minor age range", { ...OPEN_ROLE, ageMin: 10 }],
  ])("ROLE_NOT_OPEN for %s", async (_label, role) => {
    const { service } = makeService({ role });
    await expect(service.invite("u-prod", INPUT)).rejects.toMatchObject(
      refusal("ROLE_NOT_OPEN"),
    );
  });

  it("still 404s a not-owned role, before the open check", async () => {
    const { service } = makeService({
      role: {
        ...OPEN_ROLE,
        closedAt: new Date(),
        project: { ...OPEN_ROLE.project, producerId: "p-other" },
      },
    });
    await expect(service.invite("u-prod", INPUT)).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it("ALREADY_APPLIED when the talent has an application", async () => {
    const { service, applications } = makeService();
    applications.findByRoleAndTalent.mockResolvedValueOnce({ id: "app1" });
    await expect(service.invite("u-prod", INPUT)).rejects.toMatchObject(
      refusal("ALREADY_APPLIED"),
    );
  });

  it("ALREADY_APPLIED wins over an existing invitation", async () => {
    const { service, applications, repo } = makeService();
    applications.findByRoleAndTalent.mockResolvedValueOnce({ id: "app1" });
    repo.findByRoleAndTalent.mockResolvedValueOnce(makeInvitationRow());
    await expect(service.invite("u-prod", INPUT)).rejects.toMatchObject(
      refusal("ALREADY_APPLIED"),
    );
  });

  it("ALREADY_INVITED when a parallel invite wins the unique key", async () => {
    const { service, repo, events } = makeService();
    repo.create.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
        code: "P2002",
        clientVersion: "5.22.0",
      }),
    );
    await expect(service.invite("u-prod", INPUT)).rejects.toMatchObject(
      refusal("ALREADY_INVITED"),
    );
    expect(events.emitAsync).not.toHaveBeenCalled();
  });

  it("rethrows any other create failure", async () => {
    const { service, repo } = makeService();
    const boom = new Error("db down");
    repo.create.mockRejectedValueOnce(boom);
    await expect(service.invite("u-prod", INPUT)).rejects.toBe(boom);
  });
});

// =============================================================================
// GET /v1/invitations/roles — the invite sheet.
// =============================================================================

function roleRow(id: string, patch: Partial<typeof OPEN_ROLE> = {}) {
  return { ...OPEN_ROLE, id, title: `Role ${id}`, ...patch };
}

describe("InvitationService.listInviteRoles", () => {
  const QUERY = { talentId: "t1" };

  it("lists each open role with the talent's relation to it", async () => {
    const { service, repo } = makeService();
    repo.listOpenRoleCandidates.mockResolvedValue([
      roleRow("r1"),
      roleRow("r2"),
      roleRow("r3"),
    ]);
    repo.findApplicationsForTalent.mockResolvedValue([
      { id: "app1", roleId: "r1" },
    ]);
    repo.findInvitationsForTalent.mockResolvedValue([
      { roleId: "r2", createdAt: new Date("2027-01-02T09:00:00.000Z") },
    ]);

    const result = await service.listInviteRoles("u-prod", QUERY);

    expect(result).toEqual({
      talentId: "t1",
      canInvite: true,
      items: [
        {
          roleId: "r1",
          roleTitle: "Role r1",
          projectId: "proj1",
          projectTitle: "Cairo Nights",
          category: "ACTOR",
          relation: "APPLIED",
          applicationId: "app1",
          invitedAt: null,
        },
        {
          roleId: "r2",
          roleTitle: "Role r2",
          projectId: "proj1",
          projectTitle: "Cairo Nights",
          category: "ACTOR",
          relation: "INVITED",
          applicationId: null,
          invitedAt: "2027-01-02T09:00:00.000Z",
        },
        {
          roleId: "r3",
          roleTitle: "Role r3",
          projectId: "proj1",
          projectTitle: "Cairo Nights",
          category: "ACTOR",
          relation: "NONE",
          applicationId: null,
          invitedAt: null,
        },
      ],
    });
    expect(repo.listOpenRoleCandidates).toHaveBeenCalledWith(
      { producerId: "p1" },
      200,
    );
    expect(repo.findApplicationsForTalent).toHaveBeenCalledWith("t1", [
      "r1",
      "r2",
      "r3",
    ]);
    expect(repo.findInvitationsForTalent).toHaveBeenCalledWith("t1", [
      "r1",
      "r2",
      "r3",
    ]);
  });

  it("APPLIED wins over INVITED (the invite was accepted by applying)", async () => {
    const { service, repo } = makeService();
    repo.listOpenRoleCandidates.mockResolvedValue([roleRow("r1")]);
    repo.findApplicationsForTalent.mockResolvedValue([
      { id: "app1", roleId: "r1" },
    ]);
    repo.findInvitationsForTalent.mockResolvedValue([
      { roleId: "r1", createdAt: new Date("2027-01-02T09:00:00.000Z") },
    ]);

    const { items } = await service.listInviteRoles("u-prod", QUERY);

    expect(items).toEqual([
      expect.objectContaining({
        relation: "APPLIED",
        applicationId: "app1",
        invitedAt: null,
      }),
    ]);
  });

  it("drops candidates a talent could not apply to", async () => {
    const { service, repo } = makeService();
    repo.listOpenRoleCandidates.mockResolvedValue([
      roleRow("past-deadline", {
        project: {
          ...OPEN_ROLE.project,
          applyDeadline: new Date("2020-01-01T00:00:00.000Z"),
        },
      }),
      roleRow("open"),
      roleRow("minor-range", { ageMax: 15 }),
    ]);

    const { items } = await service.listInviteRoles("u-prod", QUERY);

    expect(items.map((item) => item.roleId)).toEqual(["open"]);
    expect(repo.findApplicationsForTalent).toHaveBeenCalledWith("t1", ["open"]);
  });

  it("skips the relation queries when there is no open role", async () => {
    const { service, repo } = makeService();
    const result = await service.listInviteRoles("u-prod", QUERY);
    expect(result).toEqual({ talentId: "t1", canInvite: true, items: [] });
    expect(repo.findApplicationsForTalent).not.toHaveBeenCalled();
    expect(repo.findInvitationsForTalent).not.toHaveBeenCalled();
  });

  it.each([
    ["an APPLICATIONS_ONLY applicant", { visibility: "APPLICATIONS_ONLY" }],
    ["a HIDDEN applicant", { visibility: "HIDDEN" }],
    ["a minor without approved consent", { isMinor: true }],
    ["a talent who blocked the caller", { blockedProducers: ["p1"] }],
  ])("canInvite is false for %s", async (_label, patch) => {
    const { service } = makeService({ talent: { ...TALENT, ...patch } });
    const result = await service.listInviteRoles("u-prod", QUERY);
    expect(result.canInvite).toBe(false);
  });

  it("canInvite is true for a minor with approved guardian consent", async () => {
    const { service } = makeService({
      talent: { ...TALENT, isMinor: true, guardianConsentStatus: "APPROVED" },
    });
    const result = await service.listInviteRoles("u-prod", QUERY);
    expect(result.canInvite).toBe(true);
  });

  it("runs the producer's GET /v1/talents/:id gate and passes its errors", async () => {
    const { service, talentViews, repo } = makeService();
    talentViews.assertProducerMayViewById.mockRejectedValueOnce(
      new TalentProfileUnavailableError("This profile is not available"),
    );
    await expect(
      service.listInviteRoles("u-prod", QUERY),
    ).rejects.toBeInstanceOf(TalentProfileUnavailableError);
    expect(talentViews.assertProducerMayViewById).toHaveBeenCalledWith(
      "t1",
      "u-prod",
    );
    expect(repo.listOpenRoleCandidates).not.toHaveBeenCalled();
  });

  it("403s a caller without a producer profile, before the gate", async () => {
    const { service, producers, talentViews } = makeService();
    producers.findByUserId.mockResolvedValue(null);
    await expect(service.listInviteRoles("u-x", QUERY)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    expect(talentViews.assertProducerMayViewById).not.toHaveBeenCalled();
  });
});

// UX phase B3a: a VERIFIED_PRODUCERS talent can be invited by a producer
// whose verification is live, and by no other (the invite sheet's canInvite
// says the same).
describe("InvitationService — VERIFIED_PRODUCERS talent (UX phase B3a)", () => {
  const talent = { ...TALENT, visibility: "VERIFIED_PRODUCERS" };
  const withProducer = (verification: Record<string, unknown>) => {
    const deps = makeService({ talent });
    deps.producers.findByUserId.mockResolvedValue({
      ...PRODUCER,
      ...verification,
    });
    return deps;
  };

  it("invites as a producer whose verification is live", async () => {
    const { service } = withProducer({
      verified: true,
      verificationExpiresAt: null,
    });
    await expect(service.invite("u-prod", INPUT)).resolves.toMatchObject({
      id: "inv1",
    });
    await expect(
      service.listInviteRoles("u-prod", { talentId: "t1" }),
    ).resolves.toMatchObject({ canInvite: true });
  });

  it.each([
    [
      "a lapsed verification",
      { verified: true, verificationExpiresAt: new Date("2020-01-01") },
    ],
    ["no verification", { verified: false, verificationExpiresAt: null }],
  ])("404s for a producer with %s", async (_label, verification) => {
    const { service } = withProducer(verification);
    await expect(service.invite("u-prod", INPUT)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await expect(
      service.listInviteRoles("u-prod", { talentId: "t1" }),
    ).resolves.toMatchObject({ canInvite: false });
  });
});

// =============================================================================
// UX phase B6 — a project's team members invite through the permission
// matrix; the invitation is the project's.
// =============================================================================
describe("InvitationService — project team (UX phase B6)", () => {
  const TEAM_ROLE = {
    ...OPEN_ROLE,
    project: {
      ...OPEN_ROLE.project,
      producerId: "p-owner",
      producer: { ...OPEN_ROLE.project.producer, companyName: "Owner Co" },
    },
  };

  it("lets an editor invite in the project's name", async () => {
    const { service, repo, events } = makeService({
      role: TEAM_ROLE,
      members: { "proj1:u-prod": "EDITOR" },
    });

    await service.invite("u-prod", INPUT);

    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({ producerId: "p-owner" }),
    );
    expect(events.emitAsync).toHaveBeenCalledWith(
      Events.InvitationCreated,
      expect.objectContaining({ producerCompanyName: "Owner Co" }),
    );
  });

  it.each(["REVIEWER", "VIEWER"] as const)(
    "refuses a %s with 403 PROJECT_PERMISSION_DENIED",
    async (permission) => {
      const { service, repo } = makeService({
        role: TEAM_ROLE,
        members: { "proj1:u-prod": permission },
      });
      await expect(service.invite("u-prod", INPUT)).rejects.toMatchObject({
        code: "PROJECT_PERMISSION_DENIED",
        params: { action: "TALENT_INVITE" },
      });
      expect(repo.create).not.toHaveBeenCalled();
    },
  );

  it.each([["p-owner"], ["p1"]])(
    "404s the talent when they blocked %s (the project's or the editor's own)",
    async (blocked) => {
      const { service, repo } = makeService({
        role: TEAM_ROLE,
        talent: { ...TALENT, blockedProducers: [blocked] },
        members: { "proj1:u-prod": "EDITOR" },
      });
      await expect(service.invite("u-prod", INPUT)).rejects.toBeInstanceOf(
        NotFoundError,
      );
      expect(repo.create).not.toHaveBeenCalled();
    },
  );

  it("leaves out a team project's roles whose producer the talent blocked", async () => {
    const { service, repo, talentViews } = makeService({
      projects: { proj2: { producerId: "p-owner", userId: "u-owner" } },
      members: { "proj2:u-prod": "EDITOR" },
    });
    talentViews.assertProducerMayViewById.mockResolvedValue({
      ...TALENT,
      blockedProducers: ["p-owner"],
    });
    repo.listOpenRoleCandidates.mockResolvedValue([
      roleRow("r1"),
      roleRow("r2", { projectId: "proj2", project: TEAM_ROLE.project }),
    ]);

    const result = await service.listInviteRoles("u-prod", { talentId: "t1" });

    expect(repo.listOpenRoleCandidates).toHaveBeenCalledWith(
      { OR: [{ producerId: "p1" }, { id: { in: ["proj2"] } }] },
      200,
    );
    expect(result.items.map((item) => item.roleId)).toEqual(["r1"]);
  });
});

// =============================================================================
// UX phase B3a + B6 — a team member inviting a VERIFIED_PRODUCERS talent: the
// talent must be listed for the member and for the project's producer.
// =============================================================================
describe("InvitationService — VERIFIED_PRODUCERS talent and a team member", () => {
  const LIVE = { verified: true, verificationExpiresAt: null };
  const talent = { ...TALENT, visibility: "VERIFIED_PRODUCERS" };
  const teamRole = (ownerVerification: Record<string, unknown>) => ({
    ...OPEN_ROLE,
    project: {
      ...OPEN_ROLE.project,
      producerId: "p-owner",
      producer: { ...OPEN_ROLE.project.producer, ...ownerVerification },
    },
  });
  const asVerifiedEditor = (role: ReturnType<typeof teamRole>) => {
    const deps = makeService({
      role,
      talent,
      members: { "proj1:u-prod": "EDITOR" },
    });
    deps.producers.findByUserId.mockResolvedValue({ ...PRODUCER, ...LIVE });
    return deps;
  };

  it("invites when both are verified", async () => {
    const { service, repo } = asVerifiedEditor(teamRole(LIVE));
    await service.invite("u-prod", INPUT);
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({ producerId: "p-owner" }),
    );
  });

  it("404s while the project's producer is not verified, and leaves its roles off the sheet", async () => {
    const role = teamRole({ verified: false, verificationExpiresAt: null });
    const { service, repo, talentViews } = asVerifiedEditor(role);
    await expect(service.invite("u-prod", INPUT)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(repo.create).not.toHaveBeenCalled();

    talentViews.assertProducerMayViewById.mockResolvedValue(talent);
    repo.listOpenRoleCandidates.mockResolvedValue([role]);
    const sheet = await service.listInviteRoles("u-prod", { talentId: "t1" });
    expect(sheet).toMatchObject({ canInvite: true, items: [] });
  });
});

// =============================================================================
// UX phase B7 + B6 (switch on) — a team member inviting a guardian-managed
// child to a role for minors: the child must be reachable for the member (a
// producer verified now, as in search) and for the project's producer, in
// whose name the invitation goes.
// =============================================================================
describe("InvitationService — a guardian-managed child and a team member", () => {
  const LIVE = { verified: true, verificationExpiresAt: null };
  const NONE = { verified: false, verificationExpiresAt: null };
  const child = {
    ...TALENT,
    isMinor: true,
    guardianConsentStatus: "APPROVED",
    guardianSetupAt: new Date("2026-12-21T10:00:00Z"),
    dob: new Date("2016-01-01T00:00:00Z"),
  } as typeof TALENT;
  const kidRole = (ownerVerification: Record<string, unknown>) => ({
    ...OPEN_ROLE,
    ageGroup: "KID",
    ageMin: 8,
    ageMax: 12,
    project: {
      ...OPEN_ROLE.project,
      producerId: "p-owner",
      producer: { ...OPEN_ROLE.project.producer, ...ownerVerification },
    },
  });
  const asEditor = (
    memberVerification: Record<string, unknown>,
    role: ReturnType<typeof kidRole>,
  ) => {
    const deps = makeService({
      role,
      talent: child,
      members: { "proj1:u-prod": "EDITOR" },
      guardianMinors: true,
    });
    deps.producers.findByUserId.mockResolvedValue({
      ...PRODUCER,
      ...memberVerification,
    });
    return deps;
  };

  it("invites when the member and the owner are both verified", async () => {
    const { service, repo } = asEditor(LIVE, kidRole(LIVE));
    await service.invite("u-prod", INPUT);
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({ producerId: "p-owner" }),
    );
  });

  it("404s an unverified member, even on a verified owner's role", async () => {
    const { service, repo } = asEditor(NONE, kidRole(LIVE));
    await expect(service.invite("u-prod", INPUT)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(repo.create).not.toHaveBeenCalled();
  });

  // B7 review, finding 1: a KID role is not open while the owner is not
  // verified now (role-open.ts), so the invitation is refused as for any
  // role that is not open, before the talent is looked at.
  it("refuses ROLE_NOT_OPEN while the owner is not verified, and leaves the role off the sheet", async () => {
    const role = kidRole(NONE);
    const { service, repo, talentViews } = asEditor(LIVE, role);
    await expect(service.invite("u-prod", INPUT)).rejects.toMatchObject({
      code: "INVITATION_NOT_ALLOWED",
      params: { reason: "ROLE_NOT_OPEN" },
    });
    expect(repo.create).not.toHaveBeenCalled();

    talentViews.assertProducerMayViewById.mockResolvedValue(child);
    repo.listOpenRoleCandidates.mockResolvedValue([role]);
    const sheet = await service.listInviteRoles("u-prod", { talentId: "t1" });
    expect(sheet).toMatchObject({ canInvite: true, items: [] });
  });
});
