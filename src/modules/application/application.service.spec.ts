import type { Application, Project, Role, TalentProfile } from "@prisma/client";

import { Events, MAX_BULK_REJECT } from "@shared";
import {
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "../../common/errors/app-error";
import { decodeCursor, encodeCursor } from "../../common/pagination/cursor";
import {
  ApplicationClosedError,
  ApplicationExistsError,
  ApplicationInvalidTransitionError,
  ApplicationNotAllowedError,
  RoleNotOpenError,
} from "../../common/errors/domain-errors";
import { fakeProjectAccess } from "../../../test/helpers/project-access";
import type { ProducerRepository } from "../producer/producer.repository";
import { ProjectPermissionDeniedError } from "../project-team/project-team.errors";
import type { TalentRepository } from "../talent/talent.repository";
import { GuardianMinors } from "../guardian/guardian-minors";

import {
  APPLY_REFUSED_PRODUCER_BLOCKED,
  ApplicationService,
} from "./application.service";
import {
  toApplicationView,
  type ApplicationWithEmbeds,
} from "./application.mapper";
import type { ApplicationNoteRepository } from "./application-note.repository";
import type { ApplicationRepository } from "./application.repository";

// =============================================================================
// ApplicationService — covers the full state machine + invariants:
//   apply()              ownership / open-role / unique-pair / media
//   listForTalent()      cursor pagination + ownership
//   withdraw()           transition source check
//   listForProducer()    folder→statuses mapping + ownership leak guard
//   getOneForProducer()  ownership 404
//   shortlist() / reject()  source-status guards
//   rejectMany()         all-or-nothing ownership, skips, dedupe, cap
// =============================================================================

// The open-role read's project projection, as findRoleForApply returns it
// for a live call whose producer is in good standing.
const LIVE_PROJECT = {
  status: "PUBLISHED",
  shootEnd: null as Date | null,
  applyDeadline: null as Date | null,
  deletedAt: null as Date | null,
  hiddenAt: null as Date | null,
  producer: {
    deletedAt: null,
    hiddenAt: null as Date | null,
    user: { deletedAt: null, suspendedAt: null },
  },
};

function makeAppRepo() {
  return {
    findById: jest.fn(),
    findByRoleAndTalent: jest.fn(),
    findRoleForApply: jest.fn(),
    create: jest.fn(),
    transition: jest.fn(),
    // ON-SET 2 (R-17) bulk "Not this time".
    transitionMany: jest.fn(),
    findManyByIds: jest.fn(),
    findSelectedMedia: jest.fn().mockResolvedValue([]),
    markSeen: jest.fn().mockResolvedValue(undefined),
    listForTalent: jest.fn(),
    listForProducer: jest.fn(),
    // ON-SET Phase 9 — skill hits are frozen on the row at apply time.
    findRoleSkills: jest
      .fn()
      .mockResolvedValue({ requiredSkills: [], preferredSkills: [] }),
    // Round 4 simplification 02 — the apply-time block check.
    findRoleProducerId: jest.fn().mockResolvedValue("p1"),
    recomputeSkillHitsForRole: jest.fn().mockResolvedValue(0),
    recomputeSkillHitsForTalent: jest.fn().mockResolvedValue(0),
  };
}

function makeTalentRepo(profile: Partial<TalentProfile> | null = null) {
  return {
    findByUserId: jest.fn().mockResolvedValue(
      profile === null
        ? null
        : {
            id: "t1",
            userId: "u-talent",
            displayName: "Test Talent",
            visibility: "PUBLIC",
            mediaAssets: [],
            ...profile,
          },
    ),
    findById: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    search: jest.fn(),
  };
}

function makeProducerRepo(
  profile: { id: string; userId: string } | null = {
    id: "p1",
    userId: "u-prod",
  },
) {
  return {
    findByUserId: jest.fn().mockResolvedValue(profile),
    findById: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
  };
}

function makeRow(overrides: Partial<Application> = {}): Application {
  return {
    id: "a1",
    roleId: "r1",
    talentId: "t1",
    note: null,
    selectedMediaIds: [],
    status: "SUBMITTED",
    createdAt: new Date("2026-05-01T00:00:00Z"),
    updatedAt: new Date("2026-05-01T00:00:00Z"),
    ...overrides,
  } as Application;
}

function makeEmbed(
  overrides: Partial<Application> = {},
  projectStatus = "PUBLISHED",
  ownerId = "p1",
): ApplicationWithEmbeds {
  const row = makeRow(overrides);
  return {
    ...row,
    role: {
      id: row.roleId,
      projectId: "pr1",
      title: "Lead role",
      headcount: 1,
      gender: null,
      ageMin: null,
      ageMax: null,
      category: "ACTOR",
      requiredSkills: [],
      preferredSkills: [],
      ageGroup: null,
      dialects: [],
      payStatus: "PAID",
      payAmountEgp: 50000,
      description: "Role description",
      closedAt: null,
      createdAt: new Date(),
      project: {
        id: "pr1",
        producerId: ownerId,
        title: "Project",
        type: "FILM",
        typeKey: "FILM",
        description: "desc",
        shootStart: null,
        shootEnd: null,
        city: "Cairo",
        governorate: "Cairo",
        status: projectStatus,
        moderatedAt: null,
        moderatedBy: null,
        rejectionReason: null,
        rolesFrozen: false,
        createdAt: new Date(),
        updatedAt: new Date(),
        deletedAt: null,
      } as unknown as Project,
    } as unknown as Role & { project: Project },
    talent: {
      id: row.talentId,
      userId: "u-talent",
      displayName: "Test Talent",
      bio: null,
      categories: ["ACTOR"],
      gender: "FEMALE",
      dob: new Date("1995-06-15"),
      city: "Cairo",
      governorate: "Cairo",
      heightCm: null,
      languages: [],
      dialects: [],
      skills: [],
      openToTravel: false,
      mediaAssets: [],
      completeness: 0,
      lastActiveAt: new Date(),
      visibility: "PUBLIC",
      hideAge: false,
      locationPrecision: "CITY",
      blockedProducers: [],
      isMinor: false,
      guardianName: null,
      guardianPhone: null,
      guardianConsentUrl: null,
      guardianConsentStatus: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      deletedAt: null,
    } as unknown as TalentProfile & { mediaAssets: [] },
  };
}

function makeService(
  opts: {
    talent?: Partial<TalentProfile> | null;
    producer?: { id: string; userId: string } | null;
    /** UX phase B7: the GUARDIAN_MINORS switch (off unless a test says). */
    guardianMinors?: boolean;
  } = {},
) {
  const repo = makeAppRepo();
  const talents = makeTalentRepo(
    opts.talent === undefined ? { id: "t1", userId: "u-talent" } : opts.talent,
  );
  const producers = makeProducerRepo(
    opts.producer === undefined
      ? { id: "p1", userId: "u-prod" }
      : opts.producer,
  );
  // Sprint 5: ApplicationService now also emits domain events on each
  // status transition. The spec uses lightweight stand-ins because the
  // notification side-effects are covered separately in the integration
  // and notification specs.
  const events = { emitAsync: jest.fn() };
  // R-16: the producer's private-note counts (empty unless a test sets it).
  const notes = {
    countByApplication: jest.fn().mockResolvedValue(new Map<string, number>()),
  };
  // ON-SET Phase 9 — project access is checked up front rather than
  // inferred from the returned rows. pr1 is p1's (u-prod), so the existing
  // ordering tests exercise what they were written to exercise; UX phase B6
  // tests hand it to someone else or add members.
  const { access, team } = fakeProjectAccess({
    projects: { pr1: { producerId: "p1", userId: "u-prod" } },
  });
  const svc = new ApplicationService(
    repo as unknown as ApplicationRepository,
    talents as unknown as TalentRepository,
    producers as unknown as ProducerRepository,
    events as unknown as import("@nestjs/event-emitter").EventEmitter2,
    notes as unknown as ApplicationNoteRepository,
    access,
    GuardianMinors.fixed(opts.guardianMinors ?? false),
  );
  return { svc, repo, talents, producers, events, notes, team };
}

// =============================================================================

describe("ApplicationService.apply", () => {
  it("throws ForbiddenError when actor has no talent profile", async () => {
    const { svc, repo } = makeService({ talent: null });
    await expect(
      svc.apply("u-talent", "r1", { selectedMediaIds: [] }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect(repo.create).not.toHaveBeenCalled();
  });

  // UX phase B3a: applying is the talent's own opt-in to one producer, so a
  // HIDDEN profile (the legacy APPLICATIONS_ONLY maps to it) may apply. A
  // self-deleted profile (deleted and HIDDEN together) still may not.
  it("lets a HIDDEN talent apply", async () => {
    const { svc, repo, talents } = makeService();
    talents.findByUserId.mockResolvedValue({
      id: "t1",
      userId: "u-talent",
      visibility: "HIDDEN",
      deletedAt: null,
      mediaAssets: [],
    });
    repo.findByRoleAndTalent.mockResolvedValue(null);
    repo.findRoleForApply.mockResolvedValue({
      id: "r1",
      closedAt: null,
      project: { ...LIVE_PROJECT },
    });
    repo.create.mockResolvedValue(makeEmbed({}));
    await svc.apply("u-talent", "r1", { selectedMediaIds: [] });
    expect(repo.create).toHaveBeenCalled();
  });

  it("throws ApplicationNotAllowedError when the talent profile is deleted", async () => {
    const { svc, repo } = makeService({
      talent: {
        id: "t1",
        userId: "u-talent",
        visibility: "HIDDEN",
        deletedAt: new Date("2026-12-01T00:00:00Z"),
      },
    });
    await expect(
      svc.apply("u-talent", "r1", { selectedMediaIds: [] }),
    ).rejects.toBeInstanceOf(ApplicationNotAllowedError);
    expect(repo.create).not.toHaveBeenCalled();
  });

  it("throws ApplicationExistsError on duplicate (roleId, talentId)", async () => {
    const { svc, repo } = makeService();
    repo.findByRoleAndTalent.mockResolvedValue(makeRow());
    await expect(
      svc.apply("u-talent", "r1", { selectedMediaIds: [] }),
    ).rejects.toBeInstanceOf(ApplicationExistsError);
    expect(repo.create).not.toHaveBeenCalled();
  });

  it("throws NotFoundError when role does not exist", async () => {
    const { svc, repo } = makeService();
    repo.findByRoleAndTalent.mockResolvedValue(null);
    repo.findRoleForApply.mockResolvedValue(null);
    await expect(
      svc.apply("u-talent", "r1", { selectedMediaIds: [] }),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(repo.create).not.toHaveBeenCalled();
  });

  it("blocks apply when parent project is not PUBLISHED", async () => {
    const { svc, repo } = makeService();
    repo.findByRoleAndTalent.mockResolvedValue(null);
    repo.findRoleForApply.mockResolvedValue({
      id: "r1",
      closedAt: null,
      project: { ...LIVE_PROJECT, status: "DRAFT" },
    });
    await expect(
      svc.apply("u-talent", "r1", { selectedMediaIds: [] }),
    ).rejects.toBeInstanceOf(RoleNotOpenError);
    expect(repo.create).not.toHaveBeenCalled();
  });

  it("blocks apply when role is closed", async () => {
    const { svc, repo } = makeService();
    repo.findByRoleAndTalent.mockResolvedValue(null);
    repo.findRoleForApply.mockResolvedValue({
      id: "r1",
      closedAt: new Date(),
      project: { ...LIVE_PROJECT },
    });
    await expect(
      svc.apply("u-talent", "r1", { selectedMediaIds: [] }),
    ).rejects.toBeInstanceOf(RoleNotOpenError);
  });

  it("hard-blocks a minor from a role that is not for kids (decision F, QA P-27)", async () => {
    const dob = new Date();
    dob.setUTCFullYear(dob.getUTCFullYear() - 16);
    const { svc, repo } = makeService({
      talent: { id: "t1", userId: "u-talent", visibility: "PUBLIC", dob },
    });
    repo.findByRoleAndTalent.mockResolvedValue(null);
    repo.findRoleForApply.mockResolvedValue({
      id: "r1",
      closedAt: null,
      ageGroup: null,
      project: { ...LIVE_PROJECT },
    });
    await expect(
      svc.apply("u-talent", "r1", { selectedMediaIds: [] }),
    ).rejects.toBeInstanceOf(ApplicationNotAllowedError);
    expect(repo.create).not.toHaveBeenCalled();
  });

  // 2026-11-02 decision: ON-SET has no minor roles, so a legacy KID row
  // does not let a minor in either.
  it("hard-blocks a minor even from a legacy KID role", async () => {
    const dob = new Date();
    dob.setUTCFullYear(dob.getUTCFullYear() - 12);
    const { svc, repo } = makeService({
      talent: { id: "t1", userId: "u-talent", visibility: "PUBLIC", dob },
    });
    repo.findByRoleAndTalent.mockResolvedValue(null);
    repo.findRoleForApply.mockResolvedValue({
      id: "r1",
      closedAt: null,
      ageGroup: "KID",
      ageMin: null,
      ageMax: null,
      project: { ...LIVE_PROJECT },
    });
    await expect(
      svc.apply("u-talent", "r1", { selectedMediaIds: [] }),
    ).rejects.toBeInstanceOf(ApplicationNotAllowedError);
    expect(repo.create).not.toHaveBeenCalled();
  });

  // B7 review, findings 1 and 2: with the switch on, a KID role (ages that
  // meet the KID rule) is open only while the project's owner is verified
  // now, and a legacy KID role is answered as with the switch off.
  describe("UX phase B7 (review): switch on", () => {
    const NOW_PLUS = () => new Date(Date.now() + 60_000);
    const NOW_MINUS = () => new Date(Date.now() - 60_000);
    const CHILD = {
      id: "t1",
      userId: "u-guardian",
      visibility: "PUBLIC" as const,
      isMinor: true,
      dob: new Date("2016-01-01T00:00:00Z"),
      guardianSetupAt: new Date("2026-12-01T00:00:00Z"),
      guardianConsentStatus: "APPROVED" as const,
    };
    const ADULT = {
      id: "t1",
      userId: "u-talent",
      visibility: "PUBLIC" as const,
      isMinor: false,
      dob: new Date("1995-01-01T00:00:00Z"),
      guardianSetupAt: null,
    };
    function roleWith(
      ages: { ageGroup: "KID" | null; ageMin: number | null; ageMax: number },
      badge: { verified: boolean; verificationExpiresAt: Date | null },
    ) {
      return {
        id: "r1",
        closedAt: null,
        ...ages,
        project: {
          ...LIVE_PROJECT,
          producer: { ...LIVE_PROJECT.producer, ...badge },
        },
      };
    }
    const KID = { ageGroup: "KID" as const, ageMin: 8, ageMax: 12 };

    it.each([
      [
        "never verified",
        () => ({ verified: false, verificationExpiresAt: null }),
      ],
      [
        "lapsed",
        () => ({ verified: true, verificationExpiresAt: NOW_MINUS() }),
      ],
    ])(
      "a child's apply to a KID role whose owner is %s is 409 ROLE_NOT_OPEN",
      async (_label, badge) => {
        const { svc, repo } = makeService({
          talent: CHILD,
          guardianMinors: true,
        });
        repo.findByRoleAndTalent.mockResolvedValue(null);
        repo.findRoleForApply.mockResolvedValue(roleWith(KID, badge()));
        const error = await svc
          .apply("u-guardian", "r1", { selectedMediaIds: [] })
          .catch((e: unknown) => e);
        expect(error).toBeInstanceOf(RoleNotOpenError);
        expect(error).toMatchObject({
          code: "ROLE_NOT_OPEN",
          status: 409,
          title: "This role is not currently accepting applications",
        });
        expect(repo.create).not.toHaveBeenCalled();
      },
    );

    it("a renewed badge opens the KID role to the child again", async () => {
      const { svc, repo } = makeService({
        talent: CHILD,
        guardianMinors: true,
      });
      repo.findByRoleAndTalent.mockResolvedValue(null);
      repo.findRoleForApply.mockResolvedValue(
        roleWith(KID, { verified: true, verificationExpiresAt: NOW_PLUS() }),
      );
      repo.create.mockRejectedValue(new Error("reached create"));
      await expect(
        svc.apply("u-guardian", "r1", { selectedMediaIds: [] }),
      ).rejects.toThrow("reached create");
    });

    it.each([
      ["no ages", null, null, "reached create"],
      ["an adult range", 20, 30, "reached create"],
      ["a mixed range", 10, 25, "ROLE_NOT_OPEN"],
    ] as const)(
      "a legacy KID role (%s): an adult gets the switch-off answer",
      async (_label, ageMin, ageMax, outcome) => {
        const unverified = { verified: false, verificationExpiresAt: null };
        const answer = async (guardianMinors: boolean) => {
          const { svc, repo } = makeService({ talent: ADULT, guardianMinors });
          repo.findByRoleAndTalent.mockResolvedValue(null);
          repo.findRoleForApply.mockResolvedValue({
            ...roleWith(
              { ageGroup: "KID", ageMin, ageMax: ageMax as number },
              unverified,
            ),
          });
          repo.create.mockRejectedValue(new Error("reached create"));
          const error = (await svc
            .apply("u-talent", "r1", { selectedMediaIds: [] })
            .catch((e: unknown) => e)) as Error & { code?: string };
          return error.code ?? error.message;
        };
        expect(await answer(true)).toBe(outcome);
        expect(await answer(false)).toBe(outcome);
      },
    );

    it("a legacy KID role refuses a child as a role for adults", async () => {
      const { svc, repo } = makeService({
        talent: CHILD,
        guardianMinors: true,
      });
      repo.findByRoleAndTalent.mockResolvedValue(null);
      repo.findRoleForApply.mockResolvedValue(
        roleWith(
          { ageGroup: "KID", ageMin: 20, ageMax: 30 },
          { verified: true, verificationExpiresAt: null },
        ),
      );
      await expect(
        svc.apply("u-guardian", "r1", { selectedMediaIds: [] }),
      ).rejects.toMatchObject({
        code: "APPLICATION_NOT_ALLOWED",
        params: { reason: "ROLE_FOR_ADULTS" },
      });
      expect(repo.create).not.toHaveBeenCalled();
    });
  });

  it.each([
    [14, 17],
    [null, 16],
    [16, null],
  ])(
    "refuses an adult's apply on a role targeting under-18s (%p-%p)",
    async (ageMin, ageMax) => {
      const { svc, repo } = makeService();
      repo.findByRoleAndTalent.mockResolvedValue(null);
      repo.findRoleForApply.mockResolvedValue({
        id: "r1",
        closedAt: null,
        ageGroup: null,
        ageMin,
        ageMax,
        project: { ...LIVE_PROJECT },
      });
      await expect(
        svc.apply("u-talent", "r1", { selectedMediaIds: [] }),
      ).rejects.toBeInstanceOf(RoleNotOpenError);
      expect(repo.create).not.toHaveBeenCalled();
    },
  );

  it("blocks apply when the project's shoot has already ended (Q1.5, QA T-18)", async () => {
    const { svc, repo } = makeService();
    repo.findByRoleAndTalent.mockResolvedValue(null);
    repo.findRoleForApply.mockResolvedValue({
      id: "r1",
      closedAt: null,
      project: {
        ...LIVE_PROJECT,
        shootEnd: new Date(Date.now() - 24 * 60 * 60 * 1000),
      },
    });
    await expect(
      svc.apply("u-talent", "r1", { selectedMediaIds: [] }),
    ).rejects.toBeInstanceOf(RoleNotOpenError);
    expect(repo.create).not.toHaveBeenCalled();
  });

  // Production round 4 (G): the apply deadline is a Cairo calendar day, read
  // the same way as the last shoot day above.
  describe("on the apply-deadline day (stored at T00:00Z of that day)", () => {
    afterEach(() => jest.useRealTimers());
    const deadlineDayRole = () => ({
      id: "r1",
      closedAt: null,
      project: {
        ...LIVE_PROJECT,
        applyDeadline: new Date("2026-07-15T00:00:00.000Z"),
      },
    });

    it("still accepts applications until the Cairo day ends (UTC+3)", async () => {
      jest.useFakeTimers({ now: new Date("2026-07-15T20:30:00.000Z") });
      const { svc, repo } = makeService();
      repo.findByRoleAndTalent.mockResolvedValue(null);
      repo.findRoleForApply.mockResolvedValue(deadlineDayRole());
      repo.findRoleSkills.mockResolvedValue(null);
      repo.create.mockResolvedValue(makeEmbed());
      await svc.apply("u-talent", "r1", { selectedMediaIds: [] });
      expect(repo.create).toHaveBeenCalled();
    });

    it("blocks from the first instant of the next Cairo day", async () => {
      jest.useFakeTimers({ now: new Date("2026-07-15T21:00:00.000Z") });
      const { svc, repo } = makeService();
      repo.findByRoleAndTalent.mockResolvedValue(null);
      repo.findRoleForApply.mockResolvedValue(deadlineDayRole());
      await expect(
        svc.apply("u-talent", "r1", { selectedMediaIds: [] }),
      ).rejects.toBeInstanceOf(RoleNotOpenError);
    });
  });

  describe("on the last shoot day (shootEnd stored at T00:00Z of that day)", () => {
    afterEach(() => jest.useRealTimers());
    const lastDayRole = () => ({
      id: "r1",
      closedAt: null,
      project: {
        ...LIVE_PROJECT,
        shootEnd: new Date("2026-07-15T00:00:00.000Z"),
      },
    });

    it("still accepts applications until the Cairo day ends (UTC+3)", async () => {
      jest.useFakeTimers({ now: new Date("2026-07-15T20:30:00.000Z") });
      const { svc, repo } = makeService();
      repo.findByRoleAndTalent.mockResolvedValue(null);
      repo.findRoleForApply.mockResolvedValue(lastDayRole());
      repo.findRoleSkills.mockResolvedValue(null);
      repo.create.mockResolvedValue(makeEmbed());
      await svc.apply("u-talent", "r1", { selectedMediaIds: [] });
      expect(repo.create).toHaveBeenCalled();
    });

    it("blocks from the first instant of the next Cairo day", async () => {
      jest.useFakeTimers({ now: new Date("2026-07-15T21:00:00.000Z") });
      const { svc, repo } = makeService();
      repo.findByRoleAndTalent.mockResolvedValue(null);
      repo.findRoleForApply.mockResolvedValue(lastDayRole());
      await expect(
        svc.apply("u-talent", "r1", { selectedMediaIds: [] }),
      ).rejects.toBeInstanceOf(RoleNotOpenError);
    });
  });

  it("blocks apply when selected media are not owned by the talent", async () => {
    const { svc, repo } = makeService({
      talent: {
        id: "t1",
        userId: "u-talent",
        visibility: "PUBLIC",
        // mediaAssets: deliberately empty so the check fails
      } as never,
    });
    repo.findByRoleAndTalent.mockResolvedValue(null);
    repo.findRoleForApply.mockResolvedValue({
      id: "r1",
      closedAt: null,
      project: { ...LIVE_PROJECT },
    });
    await expect(
      svc.apply("u-talent", "r1", {
        selectedMediaIds: ["someone-elses-media"],
      }),
    ).rejects.toBeInstanceOf(ApplicationNotAllowedError);
  });

  it("creates the application when all invariants hold", async () => {
    const { svc, repo, talents } = makeService();
    talents.findByUserId.mockResolvedValue({
      id: "t1",
      userId: "u-talent",
      visibility: "PUBLIC",
      mediaAssets: [{ id: "m1", deletedAt: null }],
    });
    repo.findByRoleAndTalent.mockResolvedValue(null);
    repo.findRoleForApply.mockResolvedValue({
      id: "r1",
      closedAt: null,
      project: { ...LIVE_PROJECT },
    });
    repo.create.mockResolvedValue(makeEmbed({ note: "I am perfect for this" }));

    const view = await svc.apply("u-talent", "r1", {
      note: "I am perfect for this",
      selectedMediaIds: ["m1"],
    });

    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        role: { connect: { id: "r1" } },
        talent: { connect: { id: "t1" } },
        note: "I am perfect for this",
        selectedMediaIds: ["m1"],
      }),
      { userId: "u-talent", items: [] },
    );
    expect(view.status).toBe("SUBMITTED");
    expect(view.note).toBe("I am perfect for this");
  });

  // UX phase B5: the apply screen's ticks go to the same write as the row.
  it("hands the apply ticks to the application write", async () => {
    const { svc, repo, talents } = makeService();
    talents.findByUserId.mockResolvedValue({
      id: "t1",
      userId: "u-talent",
      visibility: "PUBLIC",
      mediaAssets: [],
    });
    repo.findByRoleAndTalent.mockResolvedValue(null);
    repo.findRoleForApply.mockResolvedValue({
      id: "r1",
      closedAt: null,
      project: { ...LIVE_PROJECT },
    });
    repo.create.mockResolvedValue(makeEmbed());
    const consents = [
      { kind: "APPLY_AVAILABLE_FOR_DATES", version: "2026-12-21" },
      { kind: "APPLY_SHARE_PROFILE", version: "2026-12-21" },
    ] as const;

    await svc.apply("u-talent", "r1", {
      selectedMediaIds: [],
      consents: [...consents],
    });

    expect(repo.create).toHaveBeenCalledWith(expect.anything(), {
      userId: "u-talent",
      items: consents,
    });
  });

  it("redacts contact details from the note before it is stored (Q1.3, QA T-19/P-29)", async () => {
    const { svc, repo, talents } = makeService();
    talents.findByUserId.mockResolvedValue({
      id: "t1",
      userId: "u-talent",
      visibility: "PUBLIC",
      mediaAssets: [],
    });
    repo.findByRoleAndTalent.mockResolvedValue(null);
    repo.findRoleForApply.mockResolvedValue({
      id: "r1",
      closedAt: null,
      project: { ...LIVE_PROJECT },
    });
    repo.create.mockResolvedValue(makeEmbed({ note: "x" }));

    await svc.apply("u-talent", "r1", {
      note: "WhatsApp me on 01012345678 or salma@example.com, insta @salma.t",
      selectedMediaIds: [],
    });

    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        note: "WhatsApp me on [hidden] or [hidden], insta [hidden]",
      }),
      { userId: "u-talent", items: [] },
    );
  });

  describe("to a producer the talent has blocked (simplification 02)", () => {
    function setup(blockedProducers: string[]) {
      const ctx = makeService({
        talent: { id: "t1", userId: "u-talent", blockedProducers },
      });
      ctx.repo.findByRoleAndTalent.mockResolvedValue(null);
      ctx.repo.findRoleForApply.mockResolvedValue({
        id: "r1",
        closedAt: null,
        project: { ...LIVE_PROJECT },
      });
      ctx.repo.findRoleProducerId.mockResolvedValue("p1");
      ctx.repo.create.mockResolvedValue(makeEmbed());
      return ctx;
    }

    it("refuses with 403 APPLICATION_NOT_ALLOWED, reason PRODUCER_BLOCKED", async () => {
      const { svc, repo } = setup(["p1"]);
      const err = await svc
        .apply("u-talent", "r1", { selectedMediaIds: [] })
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ApplicationNotAllowedError);
      expect(err).toMatchObject({
        status: 403,
        code: "APPLICATION_NOT_ALLOWED",
        params: { reason: APPLY_REFUSED_PRODUCER_BLOCKED },
      });
      expect(APPLY_REFUSED_PRODUCER_BLOCKED).toBe("PRODUCER_BLOCKED");
      expect(repo.findRoleProducerId).toHaveBeenCalledWith("r1");
      expect(repo.create).not.toHaveBeenCalled();
    });

    it("lets the apply through when the role belongs to another producer", async () => {
      const { svc, repo } = setup(["p-other"]);
      await svc.apply("u-talent", "r1", { selectedMediaIds: [] });
      expect(repo.create).toHaveBeenCalledTimes(1);
    });

    it("skips the lookup when the talent has blocked nobody", async () => {
      const { svc, repo } = setup([]);
      await svc.apply("u-talent", "r1", { selectedMediaIds: [] });
      expect(repo.findRoleProducerId).not.toHaveBeenCalled();
      expect(repo.create).toHaveBeenCalledTimes(1);
    });

    it("answers a closed role first, as before", async () => {
      const { svc, repo } = setup(["p1"]);
      repo.findRoleForApply.mockResolvedValue({
        id: "r1",
        closedAt: new Date(),
        project: { ...LIVE_PROJECT },
      });
      await expect(
        svc.apply("u-talent", "r1", { selectedMediaIds: [] }),
      ).rejects.toBeInstanceOf(RoleNotOpenError);
    });
  });
});

describe("ApplicationService.withdraw", () => {
  it("flips SUBMITTED → WITHDRAWN for the owning talent", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(makeEmbed({ status: "SUBMITTED" }));
    repo.transition.mockImplementation(async (_id, _from, to) => ({
      application: makeEmbed({ status: to as Application["status"] }),
      cancelledBookingIds: [],
    }));

    const view = await svc.withdraw("u-talent", "a1");

    expect(repo.transition).toHaveBeenCalledWith(
      "a1",
      expect.any(Array),
      "WITHDRAWN",
      expect.anything(),
    );
    expect(view.status).toBe("WITHDRAWN");
  });

  it("blocks withdraw of a BOOKED application (must use booking flow)", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(makeEmbed({ status: "BOOKED" }));
    await expect(svc.withdraw("u-talent", "a1")).rejects.toBeInstanceOf(
      ApplicationInvalidTransitionError,
    );
  });

  it("throws NotFoundError when the application belongs to a different talent", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(makeEmbed({ talentId: "t-other" }));
    await expect(svc.withdraw("u-talent", "a1")).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});

describe("ApplicationService.shortlist", () => {
  it("flips SUBMITTED → SHORTLISTED for the owning producer", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(makeEmbed({ status: "SUBMITTED" }));
    repo.transition.mockImplementation(async (_id, _from, to) => ({
      application: makeEmbed({ status: to as Application["status"] }),
      cancelledBookingIds: [],
    }));

    const view = await svc.shortlist("u-prod", "a1");

    expect(repo.transition).toHaveBeenCalledWith(
      "a1",
      expect.any(Array),
      "SHORTLISTED",
      expect.anything(),
    );
    expect(view.status).toBe("SHORTLISTED");
  });

  it("blocks shortlist when status is not SUBMITTED", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(makeEmbed({ status: "SHORTLISTED" }));
    await expect(svc.shortlist("u-prod", "a1")).rejects.toBeInstanceOf(
      ApplicationInvalidTransitionError,
    );
  });

  it("throws NotFoundError when the producer does not own the project", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(makeEmbed({}, "PUBLISHED", "p-other"));
    await expect(svc.shortlist("u-prod", "a1")).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});

describe("ApplicationService.reject", () => {
  it.each(["SUBMITTED", "SHORTLISTED"] as const)(
    "flips %s → REJECTED",
    async (status) => {
      const { svc, repo } = makeService();
      repo.findById.mockResolvedValue(makeEmbed({ status }));
      repo.transition.mockImplementation(async (_id, _from, to) => ({
        application: makeEmbed({ status: to as Application["status"] }),
        cancelledBookingIds: [],
      }));

      const view = await svc.reject("u-prod", "a1");

      expect(view.status).toBe("REJECTED");
    },
  );

  it("blocks reject when status is BOOKED", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(makeEmbed({ status: "BOOKED" }));
    await expect(svc.reject("u-prod", "a1")).rejects.toBeInstanceOf(
      ApplicationInvalidTransitionError,
    );
  });

  it("blocks reject when status is WITHDRAWN", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(makeEmbed({ status: "WITHDRAWN" }));
    await expect(svc.reject("u-prod", "a1")).rejects.toBeInstanceOf(
      ApplicationInvalidTransitionError,
    );
  });
});

describe("ApplicationService.listForTalent", () => {
  it("returns paginated own applications with role embed", async () => {
    const { svc, repo } = makeService();
    repo.listForTalent.mockResolvedValue([
      makeEmbed(),
      makeEmbed({ id: "a2" }),
    ]);

    const result = await svc.listForTalent("u-talent", undefined, 20);

    expect(repo.listForTalent).toHaveBeenCalledWith("t1", undefined, 20);
    expect(result.items).toHaveLength(2);
    expect(result.items[0].role).not.toBeNull();
    expect(result.nextCursor).toBeNull();
  });

  it("emits nextCursor when repo returns limit + 1 rows", async () => {
    const { svc, repo } = makeService();
    const rows = Array.from({ length: 21 }, (_, i) =>
      makeEmbed({ id: `a${i + 1}` }),
    );
    repo.listForTalent.mockResolvedValue(rows);

    const result = await svc.listForTalent("u-talent", undefined, 20);

    expect(result.items).toHaveLength(20);
    expect(result.nextCursor).not.toBeNull();
  });
});

describe("ApplicationView.skillMatch", () => {
  function embedWithSkills(): ApplicationWithEmbeds {
    const base = makeEmbed({
      requiredSkillHits: 2,
      preferredSkillHits: 1,
    } as Partial<Application>);
    return {
      ...base,
      role: {
        ...base.role,
        requiredSkills: ["تمثيل", "رقص", "فروسية"],
        preferredSkills: ["غناء"],
      },
    };
  }

  it("carries the stored hits with the role totals beside them for the producer", async () => {
    const { svc, repo } = makeService();
    repo.listForProducer.mockResolvedValue([embedWithSkills()]);

    const result = await svc.listForProducer("u-prod", "pr1", {
      limit: 20,
      sort: "TRUST",
    });

    // Totals travel with the hits because "2" alone cannot be read.
    expect(result.items[0].skillMatch).toEqual({
      requiredHits: 2,
      requiredTotal: 3,
      preferredHits: 1,
      preferredTotal: 1,
    });
  });

  it("is null on the talent's own view", async () => {
    const { svc, repo } = makeService();
    repo.listForTalent.mockResolvedValue([embedWithSkills()]);

    const result = await svc.listForTalent("u-talent", undefined, 20);

    expect(result.items[0].skillMatch).toBeNull();
  });
});

describe("ApplicationService noteCount (R-16)", () => {
  it("carries the count of notes the reader may see on the producer list", async () => {
    const { svc, repo, notes } = makeService();
    const row = makeEmbed();
    repo.listForProducer.mockResolvedValue([row]);
    notes.countByApplication.mockResolvedValue(new Map([[row.id, 2]]));

    const result = await svc.listForProducer("u-prod", "pr1", {
      limit: 20,
      sort: "TRUST",
    });

    expect(result.items[0].noteCount).toBe(2);
    expect(notes.countByApplication).toHaveBeenCalledWith([row.id], "u-prod");
  });

  it("reports 0 for an applicant without notes", async () => {
    const { svc, repo } = makeService();
    repo.listForProducer.mockResolvedValue([makeEmbed()]);

    const result = await svc.listForProducer("u-prod", "pr1", {
      limit: 20,
      sort: "TRUST",
    });

    expect(result.items[0].noteCount).toBe(0);
  });

  it("never puts the key on the talent's own view", async () => {
    const { svc, repo, notes } = makeService();
    repo.listForTalent.mockResolvedValue([makeEmbed()]);

    const result = await svc.listForTalent("u-talent", undefined, 20);

    expect(result.items[0]).not.toHaveProperty("noteCount");
    expect(notes.countByApplication).not.toHaveBeenCalled();
  });
});

describe("ApplicationService.listForProducer", () => {
  it("refuses a cursor minted under a different sort (Q1.7, QA F-11)", async () => {
    const { svc, repo } = makeService();
    repo.listForProducer.mockResolvedValue([]);
    await expect(
      svc.listForProducer("u-prod", "pr1", {
        limit: 20,
        sort: "TRUST",
        cursor: encodeCursor({ id: "a1", sortValue: "NEWEST" }),
      }),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(repo.listForProducer).not.toHaveBeenCalled();
  });

  it("stamps the sort into the next cursor", async () => {
    const { svc, repo } = makeService();
    repo.listForProducer.mockResolvedValue([makeEmbed(), makeEmbed()]);
    const result = await svc.listForProducer("u-prod", "pr1", {
      limit: 1,
      sort: "NEWEST",
    });
    expect(result.nextCursor).not.toBeNull();
    expect(decodeCursor(result.nextCursor ?? undefined)).toMatchObject({
      sortValue: "NEWEST",
    });
  });

  it("maps folder=to_review → status filter SUBMITTED only", async () => {
    const { svc, repo } = makeService();
    repo.listForProducer.mockResolvedValue([]);

    await svc.listForProducer("u-prod", "pr1", {
      folder: "to_review",
      limit: 20,
      sort: "TRUST",
    });

    expect(repo.listForProducer).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "pr1",
        statuses: ["SUBMITTED"],
        limit: 20,
      }),
    );
  });

  it("maps folder=no → REJECTED + WITHDRAWN", async () => {
    const { svc, repo } = makeService();
    repo.listForProducer.mockResolvedValue([]);

    await svc.listForProducer("u-prod", "pr1", {
      folder: "no",
      limit: 20,
      sort: "TRUST",
    });

    expect(repo.listForProducer).toHaveBeenCalledWith(
      expect.objectContaining({
        statuses: ["REJECTED", "WITHDRAWN"],
      }),
    );
  });

  it("maps folder=booked → BOOKED, leaving out talents who blocked the caller", async () => {
    const { svc, repo } = makeService();
    repo.listForProducer.mockResolvedValue([]);

    await svc.listForProducer("u-prod", "pr1", {
      folder: "booked",
      limit: 20,
      sort: "TRUST",
    });

    expect(repo.listForProducer).toHaveBeenCalledWith(
      expect.objectContaining({ statuses: ["BOOKED"], excludeBlockedBy: "p1" }),
    );
  });

  it("leaves the other folders unfiltered by blocks", async () => {
    const { svc, repo } = makeService();
    repo.listForProducer.mockResolvedValue([]);

    await svc.listForProducer("u-prod", "pr1", {
      folder: "shortlist",
      limit: 20,
      sort: "TRUST",
    });

    expect(repo.listForProducer.mock.calls[0][0]).not.toHaveProperty(
      "excludeBlockedBy",
    );
    // The owner: no member filter either.
    expect(repo.listForProducer.mock.calls[0][0]).not.toHaveProperty(
      "hiddenFromMember",
    );
  });

  it("maps no folder → empty status list (= no filter)", async () => {
    const { svc, repo } = makeService();
    repo.listForProducer.mockResolvedValue([]);

    await svc.listForProducer("u-prod", "pr1", { limit: 20, sort: "TRUST" });

    expect(repo.listForProducer).toHaveBeenCalledWith(
      expect.objectContaining({ statuses: [] }),
    );
  });

  it("404s on a project the caller does not own", async () => {
    const { svc, team } = makeService();
    team.projects.pr1 = { producerId: "p2", userId: "u-other" };

    await expect(
      svc.listForProducer("u-prod", "pr1", { limit: 20, sort: "TRUST" }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("404s on a project with NO applications that the caller does not own", async () => {
    // The case the old row-inspection check could not see. Ownership was
    // inferred from the rows, so an empty list proved nothing and any
    // producer could probe which project ids exist by reading an empty 200.
    const { svc, repo } = makeService();
    repo.listForProducer.mockResolvedValue([]);

    await expect(
      svc.listForProducer("u-prod", "someone-elses-project", {
        limit: 20,
        sort: "TRUST",
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
    // And it never even ran the query.
    expect(repo.listForProducer).not.toHaveBeenCalled();
  });
});

// =============================================================================
// Anti-pay-to-win ordering (ON-SET Phase 6)
// =============================================================================

describe("ApplicationService.listForProducer ordering", () => {
  it("defaults to the trust-first order", async () => {
    const { svc, repo } = makeService();
    repo.listForProducer.mockResolvedValue([]);

    await svc.listForProducer("u-prod", "pr1", { limit: 20, sort: "TRUST" });

    expect(repo.listForProducer).toHaveBeenCalledWith(
      expect.objectContaining({ sort: "TRUST" }),
    );
  });

  it("passes NEWEST through when a producer opts out", async () => {
    const { svc, repo } = makeService();
    repo.listForProducer.mockResolvedValue([]);

    await svc.listForProducer("u-prod", "pr1", { limit: 20, sort: "NEWEST" });

    expect(repo.listForProducer).toHaveBeenCalledWith(
      expect.objectContaining({ sort: "NEWEST" }),
    );
  });

  it("never forwards a payment-shaped signal to the repository", async () => {
    // The codified half of "ranking inputs never include payment". If a
    // future change starts threading a plan tier or spend figure into the
    // sort, this fails before it reaches an ORDER BY.
    const { svc, repo } = makeService();
    repo.listForProducer.mockResolvedValue([]);

    await svc.listForProducer("u-prod", "pr1", { limit: 20, sort: "TRUST" });

    const [filter] = repo.listForProducer.mock.calls[0] as [
      Record<string, unknown>,
    ];
    const forbidden = [
      "plan",
      "tier",
      "paid",
      "payment",
      "spend",
      "boost",
      "promoted",
    ];
    const keys = Object.keys(filter).map((k) => k.toLowerCase());
    for (const word of forbidden) {
      expect(keys.some((k) => k.includes(word))).toBe(false);
    }
  });
});

// =============================================================================
// ON-SET Phase 9 — per-role applicant filter.
// =============================================================================
describe("ApplicationService.listForProducer — role filter", () => {
  it("forwards roleId to the repository", async () => {
    const { svc, repo } = makeService();
    repo.listForProducer.mockResolvedValue([]);

    await svc.listForProducer("u-prod", "pr1", {
      limit: 20,
      sort: "TRUST",
      roleId: "r1",
    });

    expect(repo.listForProducer).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "pr1", roleId: "r1" }),
    );
  });

  it("leaves roleId undefined when the whole project is asked for", async () => {
    const { svc, repo } = makeService();
    repo.listForProducer.mockResolvedValue([]);

    await svc.listForProducer("u-prod", "pr1", { limit: 20, sort: "TRUST" });

    expect(repo.listForProducer).toHaveBeenCalledWith(
      expect.objectContaining({ roleId: undefined }),
    );
  });

  it("still checks project ownership when a roleId is supplied", async () => {
    // The roleId must never become the only thing scoping the query — a
    // role id from someone else's project would otherwise read their
    // applicants.
    const { svc, repo, team } = makeService();
    team.projects.pr1 = { producerId: "p2", userId: "u-other" };

    await expect(
      svc.listForProducer("u-prod", "pr1", {
        limit: 20,
        sort: "TRUST",
        roleId: "r-other",
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(repo.listForProducer).not.toHaveBeenCalled();
  });
});

// =============================================================================
// ON-SET Phase 9 — unshortlist. Shortlist used to be a one-way door, so the
// only correction for a mis-tapped row was Reject.
// =============================================================================
describe("ApplicationService.unshortlist", () => {
  it("moves a SHORTLISTED application back to SUBMITTED", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(makeEmbed({ status: "SHORTLISTED" }));
    repo.transition.mockResolvedValue({
      application: makeEmbed({ status: "SUBMITTED" }),
      cancelledBookingIds: [],
    });

    const view = await svc.unshortlist("u-prod", "a1");

    expect(view.status).toBe("SUBMITTED");
    expect(repo.transition).toHaveBeenCalledWith(
      "a1",
      expect.any(Array),
      "SUBMITTED",
      expect.anything(),
    );
  });

  it("emits nothing — a retraction notification is worse than silence", async () => {
    // The talent has already been told they were shortlisted. Telling them
    // it has been taken back is the cruelty this endpoint exists to avoid;
    // a producer who genuinely changed their mind rejects, which does notify.
    const { svc, repo, events } = makeService();
    repo.findById.mockResolvedValue(makeEmbed({ status: "SHORTLISTED" }));
    repo.transition.mockResolvedValue({
      application: makeEmbed({ status: "SUBMITTED" }),
      cancelledBookingIds: [],
    });

    await svc.unshortlist("u-prod", "a1");

    expect(events.emitAsync).not.toHaveBeenCalled();
  });

  it("tells the talent when it cancels their live offer", async () => {
    const { svc, repo, producers, events } = makeService();
    producers.findById.mockResolvedValue({
      id: "p1",
      userId: "u-prod",
      companyName: "Acme",
    });
    repo.findById.mockResolvedValue(makeEmbed({ status: "SHORTLISTED" }));
    repo.transition.mockResolvedValue({
      application: makeEmbed({ status: "SUBMITTED" }),
      cancelledBookingIds: ["b1"],
    });

    await svc.unshortlist("u-prod", "a1");

    expect(events.emitAsync).toHaveBeenCalledTimes(1);
    expect(events.emitAsync).toHaveBeenCalledWith(
      Events.BookingCancelled,
      expect.objectContaining({ bookingId: "b1", applicationId: "a1" }),
    );
  });

  it.each(["SUBMITTED", "BOOKED", "REJECTED", "WITHDRAWN"] as const)(
    "refuses on a %s application",
    async (status) => {
      const { svc, repo } = makeService();
      repo.findById.mockResolvedValue(makeEmbed({ status }));

      await expect(svc.unshortlist("u-prod", "a1")).rejects.toBeInstanceOf(
        ApplicationInvalidTransitionError,
      );
      expect(repo.transition).not.toHaveBeenCalled();
    },
  );

  it("404s for a producer who does not own the project", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      makeEmbed({ status: "SHORTLISTED" }, "PUBLISHED", "p-other"),
    );

    await expect(svc.unshortlist("u-prod", "a1")).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(repo.transition).not.toHaveBeenCalled();
  });
});

// =============================================================================
// ON-SET Phase 9 — skills rank, they never block.
// =============================================================================
describe("ApplicationService.apply — skill scoring", () => {
  function arrange(
    roleSkills: {
      requiredSkills: string[];
      preferredSkills: string[];
    },
    talentSkills: string[],
  ) {
    const svc = makeService({
      talent: { id: "t1", userId: "u-talent", skills: talentSkills },
    });
    svc.repo.findByRoleAndTalent.mockResolvedValue(null);
    svc.repo.findRoleForApply.mockResolvedValue({
      id: "r1",
      closedAt: null,
      project: { ...LIVE_PROJECT },
    });
    svc.repo.findRoleSkills.mockResolvedValue(roleSkills);
    svc.repo.create.mockResolvedValue(makeEmbed());
    return svc;
  }

  it("freezes the overlap counts on the row", async () => {
    const { svc, repo } = arrange(
      { requiredSkills: ["تمثيل", "رقص"], preferredSkills: ["غناء"] },
      ["تمثيل", "غناء", "سباحة"],
    );

    await svc.apply("u-talent", "r1", { selectedMediaIds: [] });

    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({ requiredSkillHits: 1, preferredSkillHits: 1 }),
      { userId: "u-talent", items: [] },
    );
  });

  it("lets a talent apply with NONE of the required skills", async () => {
    // The decision this phase made: skills rank, they never block. A
    // self-reported list is noisy, and shutting someone out of work over a
    // box they never ticked costs them a job silently.
    const { svc, repo } = arrange(
      { requiredSkills: ["تمثيل", "رقص"], preferredSkills: [] },
      ["سباحة"],
    );

    await expect(
      svc.apply("u-talent", "r1", { selectedMediaIds: [] }),
    ).resolves.toBeDefined();
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({ requiredSkillHits: 0, preferredSkillHits: 0 }),
      { userId: "u-talent", items: [] },
    );
  });

  it("scores zero when the role asked for nothing", async () => {
    const { svc, repo } = arrange({ requiredSkills: [], preferredSkills: [] }, [
      "تمثيل",
    ]);

    await svc.apply("u-talent", "r1", { selectedMediaIds: [] });

    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({ requiredSkillHits: 0, preferredSkillHits: 0 }),
      { userId: "u-talent", items: [] },
    );
  });

  it("scores zero rather than throwing when the role read comes back empty", async () => {
    const { svc, repo } = arrange({ requiredSkills: [], preferredSkills: [] }, [
      "تمثيل",
    ]);
    repo.findRoleSkills.mockResolvedValue(null);

    await expect(
      svc.apply("u-talent", "r1", { selectedMediaIds: [] }),
    ).resolves.toBeDefined();
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({ requiredSkillHits: 0, preferredSkillHits: 0 }),
      { userId: "u-talent", items: [] },
    );
  });
});

describe("ApplicationService.rescoreForRole (Q2.8, QA P-26)", () => {
  it("delegates to the repository with the live statuses", async () => {
    const { svc, repo } = makeService();
    repo.recomputeSkillHitsForRole.mockResolvedValue(2);
    await expect(svc.rescoreForRole("r1")).resolves.toBe(2);
    expect(repo.recomputeSkillHitsForRole).toHaveBeenCalledWith(
      "r1",
      expect.any(Array),
    );
  });
});

describe("ApplicationService.rescoreForTalent", () => {
  it("re-scores only the talent’s LIVE applications", async () => {
    const { svc, repo } = makeService();
    repo.recomputeSkillHitsForTalent.mockResolvedValue(3);

    await expect(svc.rescoreForTalent("t1", ["تمثيل"])).resolves.toBe(3);
    expect(repo.recomputeSkillHitsForTalent).toHaveBeenCalledWith(
      "t1",
      ["تمثيل"],
      ["SUBMITTED", "SHORTLISTED"],
    );
  });
});

// =============================================================================
// QA 2026-11-02 — stale state at apply time, guarded transitions.
// =============================================================================
describe("ApplicationService — QA 2026-11-02", () => {
  function openRole(project: Partial<typeof LIVE_PROJECT> = {}) {
    return {
      id: "r1",
      closedAt: null,
      ageGroup: null,
      project: { ...LIVE_PROJECT, ...project },
    };
  }

  it("refuses apply to a project hidden by moderation (QA 2026-11-02)", async () => {
    const { svc, repo } = makeService();
    repo.findByRoleAndTalent.mockResolvedValue(null);
    repo.findRoleForApply.mockResolvedValue(openRole({ hiddenAt: new Date() }));
    await expect(
      svc.apply("u-talent", "r1", { selectedMediaIds: [] }),
    ).rejects.toBeInstanceOf(RoleNotOpenError);
    expect(repo.create).not.toHaveBeenCalled();
  });

  it("refuses apply once applyDeadline has passed, before the sweep runs", async () => {
    const { svc, repo } = makeService();
    repo.findByRoleAndTalent.mockResolvedValue(null);
    // Round 4 (G): "passed" is a past Cairo day, so two days back.
    repo.findRoleForApply.mockResolvedValue(
      openRole({ applyDeadline: new Date(Date.now() - 2 * 86_400_000) }),
    );
    await expect(
      svc.apply("u-talent", "r1", { selectedMediaIds: [] }),
    ).rejects.toBeInstanceOf(RoleNotOpenError);
    expect(repo.create).not.toHaveBeenCalled();
  });

  it.each([
    [
      "suspended user",
      { deletedAt: null, user: { deletedAt: null, suspendedAt: new Date() } },
    ],
    [
      "deleted user",
      { deletedAt: null, user: { deletedAt: new Date(), suspendedAt: null } },
    ],
    [
      "deleted profile",
      { deletedAt: new Date(), user: { deletedAt: null, suspendedAt: null } },
    ],
    [
      "hidden profile",
      {
        deletedAt: null,
        hiddenAt: new Date(),
        user: { deletedAt: null, suspendedAt: null },
      },
    ],
  ] as const)(
    "refuses apply when the producer has a %s",
    async (_label, producer) => {
      const { svc, repo } = makeService();
      repo.findByRoleAndTalent.mockResolvedValue(null);
      repo.findRoleForApply.mockResolvedValue(
        openRole({ producer: producer as never }),
      );
      await expect(
        svc.apply("u-talent", "r1", { selectedMediaIds: [] }),
      ).rejects.toBeInstanceOf(RoleNotOpenError);
    },
  );

  it("maps a lost unique-pair race to APPLICATION_EXISTS", async () => {
    const { svc, repo } = makeService();
    repo.findByRoleAndTalent.mockResolvedValue(null);
    repo.findRoleForApply.mockResolvedValue(openRole());
    const { Prisma } = jest.requireActual("@prisma/client");
    repo.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("dup", {
        code: "P2002",
        clientVersion: "5",
      }),
    );
    await expect(
      svc.apply("u-talent", "r1", { selectedMediaIds: [] }),
    ).rejects.toBeInstanceOf(ApplicationExistsError);
  });

  it("refuses to shortlist on a CLOSED project", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      makeEmbed({ status: "SUBMITTED" }, "CLOSED"),
    );
    await expect(svc.shortlist("u-prod", "a1")).rejects.toBeInstanceOf(
      RoleNotOpenError,
    );
    expect(repo.transition).not.toHaveBeenCalled();
  });

  it("reports a lost race as a 409 transition conflict", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(makeEmbed({ status: "SUBMITTED" }));
    repo.transition.mockResolvedValue(null);
    await expect(svc.shortlist("u-prod", "a1")).rejects.toBeInstanceOf(
      ApplicationInvalidTransitionError,
    );
  });

  // Round 4 simplification 02: the cancelled offers record who cancelled them.
  it.each([
    ["withdraw", "SHORTLISTED", "TALENT"],
    ["reject", "SHORTLISTED", "PRODUCER"],
    ["unshortlist", "SHORTLISTED", "PRODUCER"],
    ["shortlist", "SUBMITTED", null],
  ] as const)(
    "%s cancels ISSUED offers: %s → cancelled by %s",
    async (verb, status, cancels) => {
      const { svc, repo } = makeService();
      repo.findById.mockResolvedValue(makeEmbed({ status }));
      repo.transition.mockImplementation(async (_id, _from, to) => ({
        application: makeEmbed({ status: to as Application["status"] }),
        cancelledBookingIds: [],
      }));
      const actor = verb === "withdraw" ? "u-talent" : "u-prod";
      await svc[verb](actor, "a1");
      expect(repo.transition).toHaveBeenCalledWith(
        "a1",
        expect.any(Array),
        expect.any(String),
        { offersCancelledBy: cancels },
      );
    },
  );

  it("producer detail resolves attached media in the order the talent chose", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      makeEmbed({ selectedMediaIds: ["m2", "gone", "m1"] }),
    );
    const asset = (id: string) => ({
      id,
      kind: "IMAGE",
      url: `https://cdn.test/${id}.jpg`,
      thumbUrl: null,
      durationMs: null,
      sizeBytes: null,
      mimeType: "image/jpeg",
      isPrimary: false,
      isShowreel: false,
      dialect: null,
      shotType: null,
      capturedAt: null,
      createdAt: new Date("2026-01-01"),
    });
    repo.findSelectedMedia.mockResolvedValue([asset("m1"), asset("m2")]);

    const view = await svc.getOneForProducer("u-prod", "a1");

    expect(repo.findSelectedMedia).toHaveBeenCalledWith("t1", [
      "m2",
      "gone",
      "m1",
    ]);
    expect(view.selectedMedia?.map((m) => m.id)).toEqual(["m2", "m1"]);
  });

  it("producer detail stamps a first look and reports it", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(makeEmbed({ producerSeenAt: null }));

    const view = await svc.getOneForProducer("u-prod", "a1");

    expect(repo.markSeen).toHaveBeenCalledWith("a1", expect.any(Date));
    expect(view.producerSeenAt).not.toBeNull();
  });

  it("producer detail keeps the original first look", async () => {
    const { svc, repo } = makeService();
    const first = new Date("2026-11-01T10:00:00.000Z");
    repo.findById.mockResolvedValue(makeEmbed({ producerSeenAt: first }));

    const view = await svc.getOneForProducer("u-prod", "a1");

    expect(repo.markSeen).not.toHaveBeenCalled();
    expect(view.producerSeenAt).toBe(first.toISOString());
  });

  it("the talent's view carries the chat once a thread exists", async () => {
    const { repo } = makeService();
    const app = makeEmbed({});
    const view = toApplicationView({ ...app, thread: { id: "th1" } }, "talent");
    expect(view.threadId).toBe("th1");
    expect(toApplicationView(app, "talent").threadId).toBeNull();
    expect(repo.markSeen).not.toHaveBeenCalled();
  });
});

describe("ApplicationService.rejectMany", () => {
  /** transitionMany stand-in: moves every id it is given to `to`. */
  async function moveAll(
    ids: string[],
    _from: unknown,
    to: Application["status"],
  ): Promise<unknown[]> {
    return ids.map((id) => ({
      application: makeEmbed({ id, status: to }),
      cancelledBookingIds: [],
    }));
  }

  function withProducerLookup(producers: ReturnType<typeof makeProducerRepo>) {
    producers.findById.mockResolvedValue({
      id: "p1",
      userId: "u-prod",
      companyName: "Acme",
    });
  }

  it("rejects every live application in one transaction and fires one event each", async () => {
    const { svc, repo, producers, events } = makeService();
    withProducerLookup(producers);
    repo.findManyByIds.mockResolvedValue([
      makeEmbed({ id: "a1", status: "SUBMITTED" }),
      makeEmbed({ id: "a2", status: "SHORTLISTED" }),
    ]);
    repo.transitionMany.mockImplementation(moveAll);

    const result = await svc.rejectMany("u-prod", ["a1", "a2"]);

    expect(repo.transitionMany).toHaveBeenCalledTimes(1);
    expect(repo.transitionMany).toHaveBeenCalledWith(
      ["a1", "a2"],
      ["SUBMITTED", "SHORTLISTED"],
      "REJECTED",
      { offersCancelledBy: "PRODUCER" },
    );
    expect(repo.transition).not.toHaveBeenCalled();
    expect(result.results).toEqual([
      { applicationId: "a1", outcome: "REJECTED", status: "REJECTED" },
      { applicationId: "a2", outcome: "REJECTED", status: "REJECTED" },
    ]);
    // Exactly what a single reject emits, once per application.
    expect(events.emitAsync).toHaveBeenCalledTimes(2);
    expect(events.emitAsync).toHaveBeenCalledWith(
      Events.ApplicationRejected,
      expect.objectContaining({
        applicationId: "a1",
        recipientUserId: "u-talent",
      }),
    );
  });

  it("fails the whole request with 404 and writes nothing when one id is another producer's", async () => {
    const { svc, repo, events } = makeService();
    repo.findManyByIds.mockResolvedValue([
      makeEmbed({ id: "a1" }),
      makeEmbed({ id: "a2" }, "PUBLISHED", "someone-else"),
    ]);

    await expect(svc.rejectMany("u-prod", ["a1", "a2"])).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(repo.transitionMany).not.toHaveBeenCalled();
    expect(events.emitAsync).not.toHaveBeenCalled();
  });

  it("fails with 404 when an id does not exist", async () => {
    const { svc, repo } = makeService();
    repo.findManyByIds.mockResolvedValue([makeEmbed({ id: "a1" })]);

    await expect(
      svc.rejectMany("u-prod", ["a1", "missing"]),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(repo.transitionMany).not.toHaveBeenCalled();
  });

  it("refuses a caller without a producer profile", async () => {
    const { svc, repo } = makeService({ producer: null });

    await expect(svc.rejectMany("u-prod", ["a1"])).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    expect(repo.findManyByIds).not.toHaveBeenCalled();
  });

  it("skips applications already in a final state and rejects the rest", async () => {
    const { svc, repo, producers, events } = makeService();
    withProducerLookup(producers);
    repo.findManyByIds.mockResolvedValue([
      makeEmbed({ id: "a1", status: "SUBMITTED" }),
      makeEmbed({ id: "a2", status: "REJECTED" }),
      makeEmbed({ id: "a3", status: "WITHDRAWN" }),
      makeEmbed({ id: "a4", status: "BOOKED" }),
    ]);
    repo.transitionMany.mockImplementation(moveAll);

    const result = await svc.rejectMany("u-prod", ["a1", "a2", "a3", "a4"]);

    expect(repo.transitionMany).toHaveBeenCalledWith(
      ["a1"],
      expect.any(Array),
      "REJECTED",
      expect.anything(),
    );
    expect(result.results).toEqual([
      { applicationId: "a1", outcome: "REJECTED", status: "REJECTED" },
      { applicationId: "a2", outcome: "SKIPPED", status: "REJECTED" },
      { applicationId: "a3", outcome: "SKIPPED", status: "WITHDRAWN" },
      { applicationId: "a4", outcome: "SKIPPED", status: "BOOKED" },
    ]);
    expect(events.emitAsync).toHaveBeenCalledTimes(1);
  });

  it("writes nothing when every application is already final", async () => {
    const { svc, repo, events } = makeService();
    repo.findManyByIds.mockResolvedValue([
      makeEmbed({ id: "a1", status: "WITHDRAWN" }),
    ]);

    const result = await svc.rejectMany("u-prod", ["a1"]);

    expect(repo.transitionMany).not.toHaveBeenCalled();
    expect(events.emitAsync).not.toHaveBeenCalled();
    expect(result.results).toEqual([
      { applicationId: "a1", outcome: "SKIPPED", status: "WITHDRAWN" },
    ]);
  });

  it("reports a row that lost a race between read and write as skipped", async () => {
    const { svc, repo, producers } = makeService();
    withProducerLookup(producers);
    repo.findManyByIds.mockResolvedValue([
      makeEmbed({ id: "a1", status: "SUBMITTED" }),
      makeEmbed({ id: "a2", status: "SUBMITTED" }),
    ]);
    // a2 was withdrawn after the read: the guarded write leaves it out.
    repo.transitionMany.mockResolvedValue([
      {
        application: makeEmbed({ id: "a1", status: "REJECTED" }),
        cancelledBookingIds: [],
      },
    ]);

    const result = await svc.rejectMany("u-prod", ["a1", "a2"]);

    expect(result.results.map((r) => r.outcome)).toEqual([
      "REJECTED",
      "SKIPPED",
    ]);
  });

  it("keeps the committed results and later notifications when one emit throws", async () => {
    const { svc, repo, events } = makeService();
    repo.findManyByIds.mockResolvedValue([
      makeEmbed({ id: "a1" }),
      makeEmbed({ id: "a2" }),
    ]);
    // a1's row comes back malformed (no talent embed): building its event
    // throws after the transaction has committed.
    repo.transitionMany.mockResolvedValue([
      {
        application: {
          ...makeEmbed({ id: "a1", status: "REJECTED" }),
          talent: null,
        },
        cancelledBookingIds: [],
      },
      {
        application: makeEmbed({ id: "a2", status: "REJECTED" }),
        cancelledBookingIds: [],
      },
    ]);

    const result = await svc.rejectMany("u-prod", ["a1", "a2"]);

    expect(result.results.map((r) => r.outcome)).toEqual([
      "REJECTED",
      "REJECTED",
    ]);
    expect(events.emitAsync).toHaveBeenCalledTimes(1);
    expect(events.emitAsync).toHaveBeenCalledWith(
      Events.ApplicationRejected,
      expect.objectContaining({ applicationId: "a2" }),
    );
  });

  it("looks the producer up once per request, not once per row", async () => {
    const { svc, repo, producers } = makeService();
    repo.findManyByIds.mockResolvedValue([
      makeEmbed({ id: "a1" }),
      makeEmbed({ id: "a2" }),
    ]);
    repo.transitionMany.mockImplementation(moveAll);

    await svc.rejectMany("u-prod", ["a1", "a2"]);

    expect(producers.findByUserId).toHaveBeenCalledTimes(1);
    expect(producers.findById).not.toHaveBeenCalled();
  });

  it("de-duplicates ids, keeping request order", async () => {
    const { svc, repo, producers, events } = makeService();
    withProducerLookup(producers);
    repo.findManyByIds.mockResolvedValue([
      makeEmbed({ id: "a1" }),
      makeEmbed({ id: "a2" }),
    ]);
    repo.transitionMany.mockImplementation(moveAll);

    const result = await svc.rejectMany("u-prod", ["a2", "a1", "a2", "a1"]);

    expect(repo.findManyByIds).toHaveBeenCalledWith(["a2", "a1"]);
    expect(repo.transitionMany).toHaveBeenCalledWith(
      ["a2", "a1"],
      expect.any(Array),
      "REJECTED",
      expect.anything(),
    );
    expect(result.results.map((r) => r.applicationId)).toEqual(["a2", "a1"]);
    expect(events.emitAsync).toHaveBeenCalledTimes(2);
  });

  it(`accepts exactly MAX_BULK_REJECT (${MAX_BULK_REJECT}) distinct ids`, async () => {
    const { svc, repo } = makeService();
    const ids = Array.from({ length: MAX_BULK_REJECT }, (_, i) => `a${i}`);
    repo.findManyByIds.mockResolvedValue(
      ids.map((id) => makeEmbed({ id, status: "REJECTED" })),
    );

    const result = await svc.rejectMany("u-prod", ids);

    expect(result.results).toHaveLength(MAX_BULK_REJECT);
  });

  it("refuses more than MAX_BULK_REJECT distinct ids before reading anything", async () => {
    const { svc, repo } = makeService();
    const ids = Array.from({ length: MAX_BULK_REJECT + 1 }, (_, i) => `a${i}`);

    await expect(svc.rejectMany("u-prod", ids)).rejects.toBeInstanceOf(
      ValidationError,
    );
    expect(repo.findManyByIds).not.toHaveBeenCalled();
  });

  it("counts the cap after de-duplication", async () => {
    const { svc, repo } = makeService();
    const ids = [
      ...Array.from({ length: MAX_BULK_REJECT }, (_, i) => `a${i}`),
      "a0",
    ];
    repo.findManyByIds.mockResolvedValue(
      ids
        .slice(0, MAX_BULK_REJECT)
        .map((id) => makeEmbed({ id, status: "REJECTED" })),
    );

    const result = await svc.rejectMany("u-prod", ids);

    expect(result.results).toHaveLength(MAX_BULK_REJECT);
  });

  it("refuses an empty list", async () => {
    const { svc } = makeService();
    await expect(svc.rejectMany("u-prod", [])).rejects.toBeInstanceOf(
      ValidationError,
    );
  });
});

// =============================================================================
// Round 4 simplification 02 — the talent has blocked the producer: every
// producer change to the application answers 403 APPLICATION_CLOSED (neutral),
// whatever state it is in. Reads still work.
// =============================================================================

describe("ApplicationService — closed to a producer the talent blocked", () => {
  function blockedEmbed(overrides: Partial<Application> = {}) {
    const app = makeEmbed(overrides);
    return {
      ...app,
      talent: { ...app.talent, blockedProducers: ["p1"] },
    } as ApplicationWithEmbeds;
  }

  it.each([
    ["shortlist", "SUBMITTED"],
    ["unshortlist", "SHORTLISTED"],
    ["reject", "SUBMITTED"],
    // What the block's cascade leaves behind answers the same.
    ["shortlist", "WITHDRAWN"],
    ["reject", "BOOKED"],
  ] as const)(
    "%s on a %s application → APPLICATION_CLOSED, nothing written",
    async (verb, status) => {
      const { svc, repo, events } = makeService();
      repo.findById.mockResolvedValue(blockedEmbed({ status }));

      const err = await svc[verb]("u-prod", "a1").catch((e: unknown) => e);

      expect(err).toBeInstanceOf(ApplicationClosedError);
      expect(err).toMatchObject({ code: "APPLICATION_CLOSED", status: 403 });
      expect(JSON.stringify(err)).not.toMatch(/block/i);
      expect(repo.transition).not.toHaveBeenCalled();
      expect(events.emitAsync).not.toHaveBeenCalled();
    },
  );

  it("still lets the producer read it", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(blockedEmbed({ status: "WITHDRAWN" }));
    const view = await svc.getOneForProducer("u-prod", "a1");
    expect(view.status).toBe("WITHDRAWN");
  });

  it("bulk reject skips it and rejects the rest", async () => {
    const { svc, repo, producers } = makeService();
    producers.findById.mockResolvedValue({
      id: "p1",
      userId: "u-prod",
      companyName: "Acme",
    });
    repo.findManyByIds.mockResolvedValue([
      makeEmbed({ id: "a1", status: "SUBMITTED" }),
      blockedEmbed({ id: "a2", status: "SUBMITTED" }),
    ]);
    repo.transitionMany.mockImplementation(async (ids: string[]) =>
      ids.map((id) => ({
        application: makeEmbed({ id, status: "REJECTED" }),
        cancelledBookingIds: [],
      })),
    );

    const result = await svc.rejectMany("u-prod", ["a1", "a2"]);

    expect(repo.transitionMany).toHaveBeenCalledWith(
      ["a1"],
      expect.any(Array),
      "REJECTED",
      { offersCancelledBy: "PRODUCER" },
    );
    expect(result.results).toEqual([
      { applicationId: "a1", outcome: "REJECTED", status: "REJECTED" },
      { applicationId: "a2", outcome: "SKIPPED", status: "SUBMITTED" },
    ]);
  });

  it("assertProducerMayChangeApplication: owner check first, then closed", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValueOnce(blockedEmbed());
    await expect(
      svc.assertProducerMayChangeApplication("u-prod", "a1", "NOTE_WRITE"),
    ).rejects.toBeInstanceOf(ApplicationClosedError);

    repo.findById.mockResolvedValueOnce(makeEmbed());
    await expect(
      svc.assertProducerMayChangeApplication("u-prod", "a1", "NOTE_WRITE"),
    ).resolves.toBeUndefined();
  });

  it("a stranger still gets the 404, never a hint the application is closed", async () => {
    const { svc, repo } = makeService({
      producer: { id: "p-other", userId: "u-other-prod" },
    });
    repo.findById.mockResolvedValue(blockedEmbed());
    await expect(
      svc.assertProducerMayChangeApplication(
        "u-other-prod",
        "a1",
        "NOTE_WRITE",
      ),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(svc.reject("u-other-prod", "a1")).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});

describe("ApplicationService — project team (UX phase B6)", () => {
  /** The caller (u-prod, producer p1) on a project p2 owns. */
  function asMember(permission: "EDITOR" | "REVIEWER" | "VIEWER") {
    const made = makeService();
    made.team.projects.pr1 = { producerId: "p2", userId: "u-owner" };
    made.team.members["pr1:u-prod"] = permission;
    made.producers.findByUserId.mockResolvedValue({
      id: "p1",
      userId: "u-prod",
      companyName: "Member Co",
    });
    made.producers.findById.mockImplementation(async (id: string) => ({
      id,
      userId: id === "p2" ? "u-owner" : "u-prod",
      companyName: id === "p2" ? "Owner Co" : "Member Co",
    }));
    made.repo.transition.mockImplementation(async (_id, _from, to) => ({
      application: makeEmbed(
        { status: to as Application["status"] },
        "PUBLISHED",
        "p2",
      ),
      cancelledBookingIds: [],
    }));
    return made;
  }

  /** The same application, on another project and owner. */
  function onProject(
    app: ApplicationWithEmbeds,
    projectId: string,
    ownerId: string,
  ): ApplicationWithEmbeds {
    return {
      ...app,
      role: {
        ...app.role,
        projectId,
        project: { ...app.role.project, id: projectId, producerId: ownerId },
      },
    } as ApplicationWithEmbeds;
  }

  it("lets a reviewer shortlist; the talent hears from the project's company", async () => {
    const { svc, repo, events } = asMember("REVIEWER");
    repo.findById.mockResolvedValue(
      makeEmbed({ status: "SUBMITTED" }, "PUBLISHED", "p2"),
    );

    await svc.shortlist("u-prod", "a1");

    expect(events.emitAsync).toHaveBeenCalledWith(
      Events.ApplicationShortlisted,
      expect.objectContaining({
        producerId: "p2",
        producerUserId: "u-owner",
        producerCompanyName: "Owner Co",
      }),
    );
  });

  it("refuses a viewer's shortlist with 403 PROJECT_PERMISSION_DENIED", async () => {
    const { svc, repo } = asMember("VIEWER");
    repo.findById.mockResolvedValue(
      makeEmbed({ status: "SUBMITTED" }, "PUBLISHED", "p2"),
    );
    await expect(svc.shortlist("u-prod", "a1")).rejects.toBeInstanceOf(
      ProjectPermissionDeniedError,
    );
    expect(repo.transition).not.toHaveBeenCalled();
  });

  it.each(["reject", "unshortlist"] as const)(
    "refuses a reviewer's %s, allows an editor's",
    async (method) => {
      const reviewer = asMember("REVIEWER");
      reviewer.repo.findById.mockResolvedValue(
        makeEmbed({ status: "SHORTLISTED" }, "PUBLISHED", "p2"),
      );
      await expect(reviewer.svc[method]("u-prod", "a1")).rejects.toMatchObject({
        code: "PROJECT_PERMISSION_DENIED",
        params: { action: "APPLICANT_DECIDE" },
      });

      const editor = asMember("EDITOR");
      editor.repo.findById.mockResolvedValue(
        makeEmbed({ status: "SHORTLISTED" }, "PUBLISHED", "p2"),
      );
      await expect(editor.svc[method]("u-prod", "a1")).resolves.toBeDefined();
    },
  );

  it("hides the application (404) from a member whose own producer the talent blocked", async () => {
    const { svc, repo } = asMember("EDITOR");
    const app = makeEmbed({ status: "SUBMITTED" }, "PUBLISHED", "p2");
    const blocked = {
      ...app,
      talent: { ...app.talent, blockedProducers: ["p1"] },
    } as ApplicationWithEmbeds;
    repo.findById.mockResolvedValue(blocked);
    repo.findManyByIds.mockResolvedValue([blocked]);
    await expect(svc.getOneForProducer("u-prod", "a1")).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await expect(svc.shortlist("u-prod", "a1")).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await expect(
      svc.assertProducerMay("u-prod", "a1", "NOTE_VIEW"),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(svc.rejectMany("u-prod", ["a1"])).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(repo.transition).not.toHaveBeenCalled();
    expect(repo.transitionMany).not.toHaveBeenCalled();
  });

  it("keeps a talent who blocked the owner readable but closed to a member (the owner's rule)", async () => {
    const { svc, repo } = asMember("EDITOR");
    const app = makeEmbed({ status: "BOOKED" }, "PUBLISHED", "p2");
    repo.findById.mockResolvedValue({
      ...app,
      producerSeenAt: new Date(),
      talent: { ...app.talent, blockedProducers: ["p2"] },
    } as ApplicationWithEmbeds);
    await expect(svc.getOneForProducer("u-prod", "a1")).resolves.toBeDefined();
    await expect(svc.reject("u-prod", "a1")).rejects.toBeInstanceOf(
      ApplicationClosedError,
    );
  });

  it("lists a viewer's project with the owner's blocks on the Booked folder, and their own on every folder", async () => {
    const { svc, repo } = asMember("VIEWER");
    repo.listForProducer.mockResolvedValue([]);
    await svc.listForProducer("u-prod", "pr1", {
      limit: 20,
      sort: "TRUST",
      folder: "booked",
    });
    expect(repo.listForProducer).toHaveBeenCalledWith(
      expect.objectContaining({
        excludeBlockedBy: "p2",
        hiddenFromMember: "p1",
      }),
    );
    await svc.listForProducer("u-prod", "pr1", {
      limit: 20,
      sort: "TRUST",
      folder: "shortlist",
    });
    expect(repo.listForProducer.mock.calls[1][0]).toMatchObject({
      hiddenFromMember: "p1",
    });
    expect(repo.listForProducer.mock.calls[1][0]).not.toHaveProperty(
      "excludeBlockedBy",
    );
  });

  it("bulk-rejects across owned and member projects, each under its own company", async () => {
    const { svc, repo, team, events } = asMember("EDITOR");
    team.members["pr1:u-prod"] = "EDITOR";
    const owned = onProject(makeEmbed({ id: "a1" }), "pr-own", "p1");
    const shared = makeEmbed({ id: "a2" }, "PUBLISHED", "p2");
    repo.findManyByIds.mockResolvedValue([owned, shared]);
    repo.transitionMany.mockImplementation(async (ids: string[]) =>
      ids.map((id) => ({
        application: { ...(id === "a1" ? owned : shared), status: "REJECTED" },
        cancelledBookingIds: [],
      })),
    );

    await svc.rejectMany("u-prod", ["a1", "a2"]);

    const companies = events.emitAsync.mock.calls.map(
      (call) =>
        (call[1] as { producerCompanyName: string }).producerCompanyName,
    );
    expect(companies).toEqual(["Member Co", "Owner Co"]);
  });

  it("refuses a reviewer's bulk reject before writing; a stranger's id still answers 404 first", async () => {
    const { svc, repo } = asMember("REVIEWER");
    repo.findManyByIds.mockResolvedValue([
      makeEmbed({ id: "a2" }, "PUBLISHED", "p2"),
    ]);
    await expect(svc.rejectMany("u-prod", ["a2"])).rejects.toBeInstanceOf(
      ProjectPermissionDeniedError,
    );

    repo.findManyByIds.mockResolvedValue([
      makeEmbed({ id: "a2" }, "PUBLISHED", "p2"),
      onProject(makeEmbed({ id: "a3" }), "pr-stranger", "p9"),
    ]);
    await expect(svc.rejectMany("u-prod", ["a2", "a3"])).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(repo.transitionMany).not.toHaveBeenCalled();
  });

  it("answers a removed member like a stranger: 404", async () => {
    const { svc, repo, team } = asMember("EDITOR");
    delete team.members["pr1:u-prod"];
    repo.findById.mockResolvedValue(
      makeEmbed({ status: "SUBMITTED" }, "PUBLISHED", "p2"),
    );
    await expect(svc.getOneForProducer("u-prod", "a1")).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});
