import type { EventEmitter2 } from "@nestjs/event-emitter";

import { Events } from "@shared";

import { ForbiddenError, NotFoundError } from "../../common/errors/app-error";
import {
  InvitationExistsError,
  InvitationNotAllowedError,
  InvitationNotPendingError,
} from "../../common/errors/domain-errors";
import type { ApplicationRepository } from "../application/application.repository";
import type { ProducerRepository } from "../producer/producer.repository";
import type { TalentRepository } from "../talent/talent.repository";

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
  guardianConsentStatus: null,
};
const OPEN_ROLE = {
  id: "r1",
  title: "Lead",
  closedAt: null as Date | null,
  project: { status: "PUBLISHED", producerId: "p1", title: "Cairo Nights" },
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
      // ON-SET Phase 8: the project window the conflict check reads.
      project: {
        id: "proj1",
        title: "Cairo Nights",
        shootStart: null,
        shootEnd: null,
      },
    },
    producer: { id: "p1", companyName: "Mizan Studios", verified: true },
    ...overrides,
  } as InvitationWithEmbeds;
}

/**
 * ON-SET Phase 8 conflict checker. Defaults to a clean calendar so existing
 * tests are unaffected; the conflict-specific tests below override it.
 */
function makeConflicts() {
  return {
    loadSchedule: jest.fn().mockResolvedValue({ commitments: [] }),
    check: jest.fn().mockReturnValue({ status: "NONE", items: [] }),
    checkOne: jest.fn().mockResolvedValue({ status: "NONE", items: [] }),
  };
}

function makeService(
  overrides: {
    role?: typeof OPEN_ROLE | null;
    talent?: typeof TALENT | null;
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
  const conflicts = makeConflicts();
  const service = new InvitationService(
    repo as unknown as InvitationRepository,
    producers as unknown as ProducerRepository,
    talents as unknown as TalentRepository,
    applications as unknown as ApplicationRepository,
    events as unknown as EventEmitter2,
    conflicts as unknown as ConstructorParameters<typeof InvitationService>[5],
  );
  return { service, repo, producers, talents, applications, events, conflicts };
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

  it("conflicts on a repeat invite for the same pair", async () => {
    const { service, repo } = makeService();
    repo.findByRoleAndTalent.mockResolvedValueOnce(makeInvitationRow());
    await expect(service.invite("u-prod", INPUT)).rejects.toBeInstanceOf(
      InvitationExistsError,
    );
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
// ON-SET Phase 8 — the conflict flag on invitation cards.
// =============================================================================

describe("invitation conflict flag", () => {
  it("loads the schedule ONCE for the page, not once per invitation", async () => {
    const { service, repo, talents, conflicts } = makeService();
    talents.findByUserId.mockResolvedValue({ id: "t1", userId: "u1" });
    repo.listPendingForTalent.mockResolvedValue([
      makeInvitationRow({ id: "i1" }),
      makeInvitationRow({ id: "i2" }),
    ]);

    await service.listMine("u1", { limit: 20 } as never);

    expect(conflicts.loadSchedule).toHaveBeenCalledTimes(1);
    expect(conflicts.check).toHaveBeenCalledTimes(2);
  });

  it("carries the verdict onto each card", async () => {
    const { service, repo, talents, conflicts } = makeService();
    talents.findByUserId.mockResolvedValue({ id: "t1", userId: "u1" });
    repo.listPendingForTalent.mockResolvedValue([
      makeInvitationRow({ id: "i1" }),
    ]);
    conflicts.check.mockReturnValue({ status: "CONFLICT", items: [] });

    const result = await service.listMine("u1", { limit: 20 } as never);

    expect(result.items[0].conflict?.status).toBe("CONFLICT");
  });

  it("leaves conflict null on the producer-side create response", async () => {
    // The producer has no calendar for this to be about.
    const { service, repo, producers, talents, applications } = makeService();
    producers.findByUserId.mockResolvedValue({
      id: "p1",
      companyName: "Mizan",
    });
    repo.findRoleForInvite.mockResolvedValue({
      id: "r1",
      title: "Lead",
      closedAt: null,
      project: { producerId: "p1", status: "PUBLISHED", title: "Cairo Nights" },
    });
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

describe("InvitationService.listSent", () => {
  it("returns the caller's sent invitations for one talent, slim shape", async () => {
    const { service, repo } = makeService();
    repo.listSentByProducer.mockResolvedValue([
      makeInvitationRow({ status: "ACCEPTED" }),
    ]);

    const result = await service.listSent("u-prod", { talentId: "t1" });

    expect(repo.listSentByProducer).toHaveBeenCalledWith(
      expect.objectContaining({ producerId: "p1", talentId: "t1" }),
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
        producerId: "p1",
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
});
