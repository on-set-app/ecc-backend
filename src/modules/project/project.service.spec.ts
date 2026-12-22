import type { Project, ProducerProfile, Role } from "@prisma/client";

import {
  AddRoleInput as AddRoleInputSchema,
  buildProjectTypeIndex,
  PROJECT_TYPE_TAXONOMY_SEED,
  type AddRoleInput,
} from "@shared";

import {
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "../../common/errors/app-error";
import {
  ProducerProfileRequiredError,
  ProjectHasLiveBookingsError,
  ProjectInvalidTransitionError,
  ProjectCoverKeyInvalidError,
  ProjectNotEditableError,
  ProjectRequiresRoleError,
  RoleNotDeletableError,
  RoleNotEditableError,
} from "../../common/errors/domain-errors";
import { fakeProjectAccess } from "../../../test/helpers/project-access";
import { ProjectPermissionDeniedError } from "../project-team/project-team.errors";
import type { ProducerRepository } from "../producer/producer.repository";
import { GuardianMinors } from "../guardian/guardian-minors";

import { ProjectService } from "./project.service";
import type { ProjectWithRoles } from "./project.mapper";
import type { ProjectRepository } from "./project.repository";
import type { RoleRepository } from "./role.repository";

// =============================================================================
// Mock factories — same shape as verification.service.spec, in keeping with
// the established pattern: explicit factory functions, not Jest auto-mocking.
// =============================================================================

function makeRepo() {
  return {
    findById: jest.fn(),
    listForUser: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    // UX phase B5: the submit write (guarded on DRAFT, with the tick).
    submit: jest.fn(),
    // ON-SET Phase 7 — apply-deadline sweep + reopen.
    closeRolesPastDeadline: jest.fn(),
    softDelete: jest.fn(),
    softDeleteDraft: jest.fn().mockResolvedValue(true),
    findLiveApplicants: jest.fn().mockResolvedValue([]),
    reopenAutoClosedRoles: jest.fn(),
    // ON-SET Phase 9 — close.
    findLiveBookings: jest.fn().mockResolvedValue([]),
    closeProject: jest.fn(),
    archiveProject: jest.fn(),
    // ON-SET Phase 9 — dashboard stats.
    statsForProducer: jest.fn().mockResolvedValue([]),
    markApplicationsSeen: jest.fn().mockResolvedValue(0),
  };
}

function makeRoleRepo() {
  return {
    findByIdWithProject: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
    close: jest.fn(),
    reopen: jest.fn(),
  };
}

function makeProducerRepo(
  profile: Partial<ProducerProfile> | null = { id: "p1", userId: "u1" },
) {
  return {
    findByUserId: jest.fn().mockResolvedValue(profile),
    findById: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
  };
}

function makeProjectRow(overrides: Partial<Project> = {}): Project {
  return {
    id: "pr1",
    producerId: "p1",
    title: "تجربة أداء",
    type: "FILM",
    typeKey: "FILM",
    description: "وصف للمشروع تجريبي للاختبار.",
    shootStart: null,
    shootEnd: null,
    shootMode: "RANGE",
    shootDays: [],
    lat: null,
    lng: null,
    city: "Cairo",
    governorate: "Cairo",
    status: "DRAFT",
    moderatedAt: null,
    moderatedBy: null,
    rejectionReason: null,
    rolesFrozen: false,
    closedAt: null,
    archivedAt: null,
    firstPublishedAt: null,
    submittedAt: null,
    createdAt: new Date("2026-05-01T00:00:00Z"),
    updatedAt: new Date("2026-05-01T00:00:00Z"),
    deletedAt: null,
    ...overrides,
  } as Project;
}

function withRoles(p: Project, roles: Role[] = []): ProjectWithRoles {
  return { ...p, roles } as ProjectWithRoles;
}

function makeRoleRow(overrides: Partial<Role> = {}): Role {
  return {
    id: "r1",
    projectId: "pr1",
    title: "بطل أول",
    headcount: 1,
    gender: "MALE",
    ageMin: 25,
    ageMax: 35,
    heightMinCm: null,
    heightMaxCm: null,
    weightMinKg: null,
    weightMaxKg: null,
    category: "ACTOR",
    requiredSkills: [],
    dialects: ["EGYPTIAN"],
    payStatus: "PAID",
    payAmountEgp: 50000,
    description: "دور رئيسي محوري للقصة.",
    closedAt: null,
    createdAt: new Date("2026-05-01T00:00:00Z"),
    ...overrides,
  } as Role;
}

function makeService(
  profile: Partial<ProducerProfile> | null = { id: "p1", userId: "u1" },
  guardianMinors = false,
) {
  const repo = makeRepo();
  const roleRepo = makeRoleRepo();
  const producers = makeProducerRepo(profile);
  const events = { emitAsync: jest.fn() };
  const r2 = {
    createPresignedPut: jest.fn(async ({ key }: { key: string }) => ({
      key,
      uploadUrl: `https://upload.example/${key}`,
      publicUrl: `https://cdn.example/${key}`,
      expiresAt: new Date("2026-08-08T12:00:00Z"),
      headers: {},
    })),
    publicUrlFor: jest.fn((key: string) => `https://cdn.example/${key}`),
    headObject: jest.fn().mockResolvedValue({
      exists: true,
      contentLength: 1024,
      contentType: "image/jpeg",
    }),
  };
  // Round 4 set 3: the provisional list (project.service.type-key.spec.ts
  // covers the type rules themselves).
  const seedTypes = buildProjectTypeIndex(PROJECT_TYPE_TAXONOMY_SEED);
  const projectTypes = {
    entry: jest.fn(async (key: string) => seedTypes.get(key)),
    settable: jest.fn(async (key: string) => seedTypes.get(key)),
  };
  // UX phase B6: pr1 is u1's (producer p1); no members until a test adds one.
  const { access, team } = fakeProjectAccess({
    projects: { pr1: { producerId: "p1", userId: "u1" } },
  });
  const svc = new ProjectService(
    repo as unknown as ProjectRepository,
    roleRepo as unknown as RoleRepository,
    producers as unknown as ProducerRepository,
    events as unknown as ConstructorParameters<typeof ProjectService>[3],
    r2 as unknown as ConstructorParameters<typeof ProjectService>[4],
    projectTypes as unknown as ConstructorParameters<typeof ProjectService>[5],
    access,
    GuardianMinors.fixed(guardianMinors),
  );
  return { svc, repo, roleRepo, producers, r2, team };
}

// ProjectService.update always guards its write on the status it read.
const GUARDED_WRITE = { expectStatus: expect.any(String) };

const validInput = {
  title: "تجربة أداء",
  type: "FILM" as const,
  description: "وصف للمشروع تجريبي للاختبار.",
  city: "Cairo",
  governorate: "Cairo" as const,
};

/** Round 4 (G): every successful submit needs an apply deadline. */
const FUTURE_DEADLINE = new Date("2030-05-20T00:00:00Z");
const DAY_MS = 24 * 60 * 60 * 1000;

describe("ProjectService.createForUser", () => {
  it("creates a DRAFT for a producer with a profile", async () => {
    const { svc, repo, producers } = makeService();
    repo.create.mockResolvedValue(withRoles(makeProjectRow()));

    const view = await svc.createForUser("u1", validInput);

    expect(view.id).toBe("pr1");
    expect(view.status).toBe("DRAFT");
    expect(view.producerId).toBe("p1");
    expect(producers.findByUserId).toHaveBeenCalledWith("u1");
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        producer: { connect: { id: "p1" } },
        title: validInput.title,
        type: "FILM",
        typeEntry: { connect: { key: "FILM" } },
      }),
    );
  });

  it("redacts contact details from title and description (Q1.3, QA P-19)", async () => {
    const { svc, repo } = makeService();
    repo.create.mockResolvedValue(withRoles(makeProjectRow()));

    await svc.createForUser("u1", {
      ...validInput,
      title: "Feature film — WhatsApp 01012345678",
      description:
        "Shooting in Cairo. Email producer@nile.com or insta @nile.films",
    });

    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Feature film — WhatsApp [hidden]",
        description: "Shooting in Cairo. Email [hidden] or insta [hidden]",
      }),
    );
  });

  it("throws PRODUCER_PROFILE_REQUIRED when the user has no producer profile", async () => {
    const { svc, repo } = makeService(null);

    await expect(svc.createForUser("u1", validInput)).rejects.toBeInstanceOf(
      ProducerProfileRequiredError,
    );
    expect(repo.create).not.toHaveBeenCalled();
  });

  it("does NOT require the producer to be verified at create-time", async () => {
    // Verification is enforced at submit, not create — keeps onboarding
    // frictionless. This test guards against a regression where someone
    // hoists the verified check up to create.
    const { svc, repo } = makeService({
      id: "p1",
      userId: "u1",
      verified: false,
    });
    repo.create.mockResolvedValue(withRoles(makeProjectRow()));

    const view = await svc.createForUser("u1", validInput);

    expect(view.status).toBe("DRAFT");
    expect(repo.create).toHaveBeenCalled();
  });
});

describe("ProjectService — the shoot address", () => {
  it("persists addressLine at create", async () => {
    // It was accepted by the schema and read by four surfaces for a whole
    // phase without ever being written — a producer typing the address got
    // silence, and the talent with an ACCEPTED booking got a blank.
    const { svc, repo } = makeService();
    repo.create.mockResolvedValue(withRoles(makeProjectRow()));

    await svc.createForUser("u1", {
      ...validInput,
      addressLine: "12 شارع المعز",
    });

    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({ addressLine: "12 شارع المعز" }),
    );
  });

  it("persists addressLine on patch, and clears it on null", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(withRoles(makeProjectRow()));
    repo.update.mockResolvedValue(withRoles(makeProjectRow()));

    await svc.update("u1", "pr1", { addressLine: "5 شارع قصر النيل" });
    expect(repo.update).toHaveBeenCalledWith(
      "pr1",
      {
        addressLine: "5 شارع قصر النيل",
      },
      GUARDED_WRITE,
    );

    await svc.update("u1", "pr1", { addressLine: null });
    expect(repo.update).toHaveBeenLastCalledWith(
      "pr1",
      { addressLine: null },
      GUARDED_WRITE,
    );
  });
});

describe("ProjectService — cover image", () => {
  it("mints a key under this project, and hands back no public URL", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(withRoles(makeProjectRow()));

    const view = await svc.createCoverUploadUrl("u1", "pr1", {
      contentType: "image/jpeg",
      sizeBytes: 1024,
    });

    expect(view.key).toMatch(/^project\/pr1\/cover\/[^/]+\.jpg$/);
    // A client handed a public URL will store it, and the ownership check
    // then guards nothing.
    expect(view).not.toHaveProperty("publicUrl");
  });

  it("refuses to presign onto a project already under review", async () => {
    const { svc, repo, r2 } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: "PENDING_REVIEW" })),
    );

    await expect(
      svc.createCoverUploadUrl("u1", "pr1", {
        contentType: "image/png",
        sizeBytes: 1024,
      }),
    ).rejects.toBeInstanceOf(ProjectNotEditableError);
    expect(r2.createPresignedPut).not.toHaveBeenCalled();
  });

  it("stores the cover as a server-built URL from the key", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(withRoles(makeProjectRow()));
    repo.update.mockResolvedValue(withRoles(makeProjectRow()));

    await svc.update("u1", "pr1", { coverKey: "project/pr1/cover/abc.jpg" });

    expect(repo.update).toHaveBeenCalledWith(
      "pr1",
      {
        coverUrl: "https://cdn.example/project/pr1/cover/abc.jpg",
      },
      GUARDED_WRITE,
    );
  });

  it("refuses a key minted for someone else's project", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(withRoles(makeProjectRow()));

    await expect(
      svc.update("u1", "pr1", { coverKey: "project/pr-other/cover/abc.jpg" }),
    ).rejects.toBeInstanceOf(ProjectCoverKeyInvalidError);
    expect(repo.update).not.toHaveBeenCalled();
  });

  it("refuses a key that only starts with the prefix", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(withRoles(makeProjectRow()));

    await expect(
      svc.update("u1", "pr1", {
        coverKey: "project/pr1/cover/../../talent/t1/image/x.jpg",
      }),
    ).rejects.toBeInstanceOf(ProjectCoverKeyInvalidError);
  });

  it("clears the cover on null without touching R2", async () => {
    const { svc, repo, r2 } = makeService();
    repo.findById.mockResolvedValue(withRoles(makeProjectRow()));
    repo.update.mockResolvedValue(withRoles(makeProjectRow()));

    await svc.update("u1", "pr1", { coverKey: null });

    expect(repo.update).toHaveBeenCalledWith(
      "pr1",
      { coverUrl: null },
      GUARDED_WRITE,
    );
    expect(r2.publicUrlFor).not.toHaveBeenCalled();
  });

  it("sends a live project back to review when its cover is swapped (QA 2026-11-02)", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: "PUBLISHED" })),
    );
    repo.update.mockResolvedValue(
      withRoles(makeProjectRow({ status: "PENDING_REVIEW" })),
    );
    await svc.update("u1", "pr1", { coverKey: "project/pr1/cover/new.jpg" });
    expect(repo.update).toHaveBeenCalledWith(
      "pr1",
      expect.objectContaining({
        coverUrl: expect.stringContaining("new.jpg"),
        status: "PENDING_REVIEW",
      }),
      GUARDED_WRITE,
    );
  });

  it("sends a live project back to review when its cover is removed", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(
        makeProjectRow({
          status: "PUBLISHED",
          coverUrl: "https://cdn.example/project/pr1/cover/old.jpg",
        }),
      ),
    );
    repo.update.mockResolvedValue(
      withRoles(makeProjectRow({ status: "PENDING_REVIEW" })),
    );
    await svc.update("u1", "pr1", { coverKey: null });
    expect(repo.update.mock.calls[0][1]).toMatchObject({
      coverUrl: null,
      status: "PENDING_REVIEW",
    });
  });

  // QA 2026-11-02 (N-4) sent `coverKey: null` to a live project that never
  // had a cover: nothing changed, so it rightly stayed live.
  it("keeps a live project live when it clears a cover it never had", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: "PUBLISHED", coverUrl: null })),
    );
    repo.update.mockResolvedValue(
      withRoles(makeProjectRow({ status: "PUBLISHED" })),
    );
    await svc.update("u1", "pr1", { coverKey: null });
    expect(repo.update.mock.calls[0][1]).not.toHaveProperty("status");
  });

  it("refuses a cover key that was never uploaded", async () => {
    const { svc, repo, r2 } = makeService();
    repo.findById.mockResolvedValue(withRoles(makeProjectRow()));
    r2.headObject.mockResolvedValue({
      exists: false,
      contentLength: null,
      contentType: null,
    });
    await expect(
      svc.update("u1", "pr1", { coverKey: "project/pr1/cover/ghost.jpg" }),
    ).rejects.toMatchObject({ code: "MEDIA_UPLOAD_MISSING" });
    expect(repo.update).not.toHaveBeenCalled();
  });

  it("presigns a cover for a live project too (the PATCH sends it to review)", async () => {
    const { svc, repo, r2 } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: "PUBLISHED" })),
    );
    await svc.createCoverUploadUrl("u1", "pr1", {
      contentType: "image/png",
      sizeBytes: 1024,
    });
    expect(r2.createPresignedPut).toHaveBeenCalled();
  });
});

describe("ProjectService — shoot days + pin (production round 1)", () => {
  it("stores DAYS sorted with a derived window on create", async () => {
    const { svc, repo } = makeService();
    repo.create.mockResolvedValue(withRoles(makeProjectRow()));
    await svc.createForUser("u1", {
      ...validInput,
      shootMode: "DAYS",
      shootDays: ["2027-06-20", "2027-06-10"],
      lat: 30.0444,
      lng: 31.2357,
    });
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        shootMode: "DAYS",
        shootDays: ["2027-06-10", "2027-06-20"],
        shootStart: new Date("2027-06-10T00:00:00.000Z"),
        shootEnd: new Date("2027-06-20T00:00:00.000Z"),
        lat: 30.0444,
        lng: 31.2357,
      }),
    );
  });

  it("defaults to RANGE with no days on create", async () => {
    const { svc, repo } = makeService();
    repo.create.mockResolvedValue(withRoles(makeProjectRow()));
    await svc.createForUser("u1", validInput);
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        shootMode: "RANGE",
        shootDays: [],
        lat: null,
        lng: null,
      }),
    );
  });

  it("switching a patch to RANGE clears the stored days", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(
        makeProjectRow({ shootMode: "DAYS", shootDays: ["2027-06-10"] }),
      ),
    );
    repo.update.mockResolvedValue(withRoles(makeProjectRow()));
    await svc.update("u1", "pr1", {
      shootMode: "RANGE",
      shootStart: "2027-06-10T00:00:00.000Z",
      shootEnd: "2027-06-12T00:00:00.000Z",
    });
    expect(repo.update.mock.calls[0][1]).toEqual(
      expect.objectContaining({ shootMode: "RANGE", shootDays: [] }),
    );
  });

  it("refuses moving the window of a DAYS project without restating the mode", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(
        makeProjectRow({ shootMode: "DAYS", shootDays: ["2027-06-10"] }),
      ),
    );
    await expect(
      svc.update("u1", "pr1", { shootStart: "2027-07-01T00:00:00.000Z" }),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(repo.update).not.toHaveBeenCalled();
  });

  it("tells live applicants when a middle shoot day moves (bounds unchanged)", async () => {
    const { svc, repo } = makeService();
    const live = makeProjectRow({
      status: "PUBLISHED",
      shootMode: "DAYS",
      shootDays: ["2027-06-10", "2027-06-15", "2027-06-20"],
      shootStart: new Date("2027-06-10T00:00:00.000Z"),
      shootEnd: new Date("2027-06-20T00:00:00.000Z"),
    });
    repo.findById.mockResolvedValue(withRoles(live));
    repo.update.mockResolvedValue(withRoles(live));
    repo.findLiveApplicants.mockResolvedValue([
      { userId: "u-t1", applicationId: "a1" },
    ]);
    await svc.update("u1", "pr1", {
      shootMode: "DAYS",
      shootDays: ["2027-06-10", "2027-06-17", "2027-06-20"],
    });
    const emit = (svc as unknown as { events: { emitAsync: jest.Mock } }).events
      .emitAsync;
    expect(emit).toHaveBeenCalledWith(
      "project.dates_changed",
      expect.anything(),
    );
  });

  // UX phase B3b: an archived draft keeps its applicants.
  it.each([
    ["tells the applicants of an archived draft", new Date(), true],
    ["stays silent for a draft that was never live", null, false],
  ] as const)("%s when the shoot moves", async (_, archivedAt, told) => {
    const { svc, repo } = makeService();
    const draft = makeProjectRow({
      status: "DRAFT",
      archivedAt,
      shootStart: new Date(Date.now() + 30 * DAY_MS),
      shootEnd: new Date(Date.now() + 32 * DAY_MS),
    });
    repo.findById.mockResolvedValue(withRoles(draft));
    repo.update.mockResolvedValue(withRoles(draft));
    repo.findLiveApplicants.mockResolvedValue([
      { userId: "u-t1", applicationId: "a1" },
    ]);
    await svc.update("u1", "pr1", {
      shootStart: new Date(Date.now() + 40 * DAY_MS).toISOString(),
      shootEnd: new Date(Date.now() + 42 * DAY_MS).toISOString(),
    });
    const emit = (svc as unknown as { events: { emitAsync: jest.Mock } }).events
      .emitAsync;
    const datesChanged = emit.mock.calls.filter(
      ([event]) => event === "project.dates_changed",
    );
    expect(datesChanged).toHaveLength(told ? 1 : 0);
    expect(repo.update.mock.calls[0][1].status).toBeUndefined();
  });
});

describe("ProjectService.update", () => {
  it("patches a DRAFT project the actor owns", async () => {
    const { svc, repo, producers } = makeService();
    repo.findById.mockResolvedValue(withRoles(makeProjectRow()));
    repo.update.mockResolvedValue(
      withRoles(makeProjectRow({ title: "عنوان جديد" })),
    );

    const view = await svc.update("u1", "pr1", { title: "عنوان جديد" });

    expect(view.title).toBe("عنوان جديد");
    expect(producers.findByUserId).toHaveBeenCalled();
    expect(repo.update).toHaveBeenCalledWith(
      "pr1",
      { title: "عنوان جديد" },
      GUARDED_WRITE,
    );
  });

  it("guards the write on the status the edit was decided from (stale-read race)", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: "PUBLISHED" })),
    );
    repo.update.mockRejectedValue(new ProjectNotEditableError("changed state"));

    await expect(
      svc.update("u1", "pr1", { title: "New title" }),
    ).rejects.toBeInstanceOf(ProjectNotEditableError);
    expect(repo.update).toHaveBeenCalledWith(
      "pr1",
      expect.objectContaining({ status: "PENDING_REVIEW" }),
      { expectStatus: "PUBLISHED" },
    );
  });

  it("throws PROJECT_NOT_EDITABLE on PENDING_REVIEW", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: "PENDING_REVIEW" })),
    );

    await expect(
      svc.update("u1", "pr1", { title: "late edit" }),
    ).rejects.toBeInstanceOf(ProjectNotEditableError);
    expect(repo.update).not.toHaveBeenCalled();
  });

  it("sends a live project back to review when its title or description changes (decision G)", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: "PUBLISHED" })),
    );
    repo.update.mockResolvedValue(
      withRoles(
        makeProjectRow({ status: "PENDING_REVIEW", title: "New title" }),
      ),
    );
    await svc.update("u1", "pr1", { title: "New title" });
    expect(repo.update).toHaveBeenCalledWith(
      "pr1",
      expect.objectContaining({
        title: "New title",
        status: "PENDING_REVIEW",
        submittedAt: expect.any(Date),
        moderatedAt: null,
      }),
      GUARDED_WRITE,
    );
  });

  it.each([
    ["city", { city: "Maadi" }],
    ["governorate + city", { governorate: "Giza" as const, city: "Giza" }],
    ["type", { type: "TV" as const }],
  ])(
    "sends a live project back to review when its %s changes (QA 2026-11-02)",
    async (_label, patch) => {
      const { svc, repo } = makeService();
      repo.findById.mockResolvedValue(
        withRoles(makeProjectRow({ status: "PUBLISHED" })),
      );
      repo.update.mockResolvedValue(
        withRoles(makeProjectRow({ status: "PENDING_REVIEW" })),
      );
      await svc.update("u1", "pr1", patch);
      expect(repo.update.mock.calls[0][1].status).toBe("PENDING_REVIEW");
    },
  );

  it("refuses a city that does not belong to the stored governorate", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(withRoles(makeProjectRow()));
    await expect(
      svc.update("u1", "pr1", { city: "Sheikh Zayed" }),
    ).rejects.toMatchObject({ code: "PROJECT_CITY_INVALID", status: 400 });
  });

  it("refuses to move a live project's deadline to a past day", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: "PUBLISHED" })),
    );
    await expect(
      svc.update("u1", "pr1", {
        applyDeadline: new Date(Date.now() - 2 * DAY_MS).toISOString(),
      }),
    ).rejects.toMatchObject({
      code: "PROJECT_APPLY_DEADLINE_PAST",
      status: 409,
    });
    expect(repo.update).not.toHaveBeenCalled();
  });

  it("applies a deadline or address change to a live project without re-review", async () => {
    const { svc, repo } = makeService();
    const live = makeProjectRow({ status: "PUBLISHED" });
    repo.findById.mockResolvedValue(withRoles(live));
    repo.update.mockResolvedValue(withRoles(live));
    await svc.update("u1", "pr1", {
      title: live.title,
      addressLine: "12 Nile St",
    });
    const patch = repo.update.mock.calls[0][1];
    expect(patch.status).toBeUndefined();
    expect(patch.addressLine).toBe("12 Nile St");
    const emit = (svc as unknown as { events: { emitAsync: jest.Mock } }).events
      .emitAsync;
    expect(emit).not.toHaveBeenCalledWith(
      "project.dates_changed",
      expect.anything(),
    );
  });

  it("tells every live applicant when a live project's shoot dates move", async () => {
    const { svc, repo } = makeService();
    const DAY = 24 * 60 * 60 * 1000;
    const live = makeProjectRow({
      status: "PUBLISHED",
      shootStart: new Date(Date.now() + 30 * DAY_MS),
      shootEnd: new Date(Date.now() + 32 * DAY_MS),
    });
    repo.findById.mockResolvedValue(withRoles(live));
    const moved = {
      ...live,
      shootStart: new Date(Date.now() + 40 * DAY),
      shootEnd: new Date(Date.now() + 42 * DAY),
    };
    repo.update.mockResolvedValue(withRoles(moved));
    repo.findLiveApplicants.mockResolvedValue([
      { userId: "u-t1", applicationId: "a1" },
    ]);
    await svc.update("u1", "pr1", {
      shootStart: moved.shootStart.toISOString(),
      shootEnd: moved.shootEnd.toISOString(),
    });
    const emit = (svc as unknown as { events: { emitAsync: jest.Mock } }).events
      .emitAsync;
    expect(emit).toHaveBeenCalledWith(
      "project.dates_changed",
      expect.objectContaining({
        projectId: "pr1",
        recipients: [{ userId: "u-t1", applicationId: "a1" }],
      }),
    );
    expect(repo.update.mock.calls[0][1].status).toBeUndefined();
  });

  it("still refuses PUBLISHED projects nothing else in the pipeline can edit — CLOSED and PENDING_REVIEW stay frozen", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: "PENDING_REVIEW" })),
    );
    await expect(
      svc.update("u1", "pr1", { title: "x" }),
    ).rejects.toBeInstanceOf(ProjectNotEditableError);
  });

  it("throws PROJECT_NOT_EDITABLE on CLOSED", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: "CLOSED" })),
    );

    await expect(
      svc.update("u1", "pr1", { title: "late edit" }),
    ).rejects.toBeInstanceOf(ProjectNotEditableError);
  });

  it("auto-bumps REJECTED → DRAFT and clears moderation metadata when patched", async () => {
    // Sprint 3 behavior: a REJECTED project becomes editable again the
    // moment the producer patches it. The patch is applied AND the project
    // returns to DRAFT in the same write — moderatedAt/By/rejectionReason
    // cleared, rolesFrozen unfrozen so role composition can be edited too.
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(
        makeProjectRow({
          status: "REJECTED",
          rolesFrozen: true,
          moderatedAt: new Date("2026-05-01T00:00:00Z"),
          moderatedBy: "admin-1",
          rejectionReason: "Add more detail to the role descriptions",
        }),
      ),
    );
    repo.update.mockImplementation(async (_id, data) =>
      withRoles(makeProjectRow({ status: "DRAFT", ...data })),
    );

    const result = await svc.update("u1", "pr1", { title: "fix and retry" });

    // The produced patch should include the bump fields:
    expect(repo.update).toHaveBeenCalledWith(
      "pr1",
      expect.objectContaining({
        title: "fix and retry",
        status: "DRAFT",
        rolesFrozen: false,
        moderatedAt: null,
        moderatedBy: null,
        rejectionReason: null,
      }),
      GUARDED_WRITE,
    );
    expect(result.status).toBe("DRAFT");
  });

  it("throws NotFoundError when the project does not exist", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(null);

    await expect(
      svc.update("u1", "pr1", { title: "x" }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("throws NotFoundError when the project belongs to a different producer", async () => {
    // Surface as 404 not 403 so we do not leak existence of other producers' drafts.
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ producerId: "p-other" })),
    );

    await expect(
      svc.update("u1", "pr1", { title: "x" }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("throws ForbiddenError when the actor has no producer profile", async () => {
    const { svc } = makeService(null);

    await expect(
      svc.update("u1", "pr1", { title: "x" }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("translates explicit nulls into Prisma updates that clear the column", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(withRoles(makeProjectRow()));
    repo.update.mockResolvedValue(withRoles(makeProjectRow()));

    await svc.update("u1", "pr1", { shootStart: null, shootEnd: null });

    expect(repo.update).toHaveBeenCalledWith(
      "pr1",
      {
        shootStart: null,
        shootEnd: null,
      },
      GUARDED_WRITE,
    );
  });
});

describe("ProjectService.deleteDraft (Q2.7, QA P-24)", () => {
  it("soft-deletes a DRAFT the actor owns", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: "DRAFT" })),
    );
    await svc.deleteDraft("u1", "pr1");
    expect(repo.softDeleteDraft).toHaveBeenCalledWith("pr1");
  });

  it("also lets a REJECTED project go", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: "REJECTED" })),
    );
    await svc.deleteDraft("u1", "pr1");
    expect(repo.softDeleteDraft).toHaveBeenCalledWith("pr1");
  });

  it("refuses a DRAFT that was published before (QA 2026-11-02 P0)", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(
        makeProjectRow({
          status: "DRAFT",
          firstPublishedAt: new Date("2026-10-01T00:00:00Z"),
        }),
      ),
    );
    await expect(svc.deleteDraft("u1", "pr1")).rejects.toMatchObject({
      code: "PROJECT_NOT_DELETABLE",
      status: 409,
      params: { reason: "EVER_PUBLISHED" },
    });
    expect(repo.softDeleteDraft).not.toHaveBeenCalled();
  });

  it("refuses a draft whose guarded write finds applications", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: "DRAFT" })),
    );
    repo.softDeleteDraft.mockResolvedValue(false);
    await expect(svc.deleteDraft("u1", "pr1")).rejects.toMatchObject({
      code: "PROJECT_NOT_DELETABLE",
      params: { reason: "HAS_APPLICATIONS" },
    });
  });

  it("refuses anything that reached moderation or went live", async () => {
    for (const status of ["PENDING_REVIEW", "PUBLISHED", "CLOSED"] as const) {
      const { svc, repo } = makeService();
      repo.findById.mockResolvedValue(withRoles(makeProjectRow({ status })));
      await expect(svc.deleteDraft("u1", "pr1")).rejects.toBeInstanceOf(
        ProjectNotEditableError,
      );
      expect(repo.softDelete).not.toHaveBeenCalled();
    }
  });
});

describe("ProjectService.listMine", () => {
  const listRow = (
    overrides: Partial<Project>,
    owner: { userId: string; companyName: string },
    members: { permission: "EDITOR" | "REVIEWER" | "VIEWER" }[] = [],
  ) => ({
    ...withRoles(makeProjectRow(overrides)),
    producer: owner,
    members,
  });

  it("returns owned and member projects, each with the caller's permission", async () => {
    const { svc, repo, team } = makeService();
    team.projects.pr2 = { producerId: "p2", userId: "u2" };
    team.members["pr2:u1"] = "REVIEWER";
    repo.listForUser.mockResolvedValue([
      listRow({ id: "pr1" }, { userId: "u1", companyName: "Mine" }),
      listRow(
        { id: "pr2", status: "PUBLISHED", producerId: "p2" },
        { userId: "u2", companyName: "Theirs" },
        [{ permission: "REVIEWER" }],
      ),
    ]);

    const list = await svc.listMine("u1", { status: undefined });

    expect(list.map((p) => [p.id, p.myPermission, p.ownerName])).toEqual([
      ["pr1", "OWNER", "Mine"],
      ["pr2", "REVIEWER", "Theirs"],
    ]);
    expect(repo.listForUser).toHaveBeenCalledWith(
      "u1",
      { OR: [{ producerId: "p1" }, { id: { in: ["pr2"] } }] },
      { status: undefined },
    );
  });

  it("UX phase B6: a producer with no team pays no member clause", async () => {
    const { svc, repo } = makeService();
    repo.listForUser.mockResolvedValue([]);
    await svc.listMine("u1", { status: undefined });
    expect(repo.listForUser).toHaveBeenCalledWith(
      "u1",
      { producerId: "p1" },
      { status: undefined },
    );
  });

  it("passes the status filter through", async () => {
    const { svc, repo } = makeService();
    repo.listForUser.mockResolvedValue([]);
    await svc.listMine("u1", { status: "PUBLISHED" });
    expect(repo.listForUser).toHaveBeenCalledWith("u1", expect.anything(), {
      status: "PUBLISHED",
    });
  });

  it("throws PRODUCER_PROFILE_REQUIRED when no producer profile", async () => {
    const { svc } = makeService(null);
    await expect(
      svc.listMine("u1", { status: undefined }),
    ).rejects.toBeInstanceOf(ProducerProfileRequiredError);
  });
});

describe("ProjectService.getOne", () => {
  // Sprint 1 surface is owner-only. PublicProjectController in Sprint 3 will
  // own the "anyone can read PUBLISHED + CLOSED" path with its own service
  // method exercised by real production traffic.

  it("returns the project to its owner regardless of status", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: "DRAFT" })),
    );
    const view = await svc.getOne("u1", "pr1");
    expect(view.id).toBe("pr1");
  });

  it("returns the project to its owner even for terminal/locked statuses", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: "PUBLISHED" })),
    );
    const view = await svc.getOne("u1", "pr1");
    expect(view.status).toBe("PUBLISHED");
  });

  it("throws NotFoundError when the project belongs to a different producer (no existence leak)", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: "PUBLISHED", producerId: "p-other" })),
    );
    await expect(svc.getOne("u1", "pr1")).rejects.toBeInstanceOf(NotFoundError);
  });

  it("throws ForbiddenError when the actor has no producer profile", async () => {
    const { svc } = makeService(null);
    await expect(svc.getOne("u1", "pr1")).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });

  it("throws NotFoundError for a missing project", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(null);
    await expect(svc.getOne("u1", "pr1")).rejects.toBeInstanceOf(NotFoundError);
  });

  it("tells the owner they own it, under their company name (UX phase B6)", async () => {
    const { svc, repo, producers } = makeService({
      id: "p1",
      userId: "u1",
      companyName: "Mine",
    });
    repo.findById.mockResolvedValue(withRoles(makeProjectRow()));
    const view = await svc.getOne("u1", "pr1");
    expect(view).toMatchObject({ myPermission: "OWNER", ownerName: "Mine" });
    expect(producers.findById).not.toHaveBeenCalled();
  });

  it("opens a member's project with their permission and the owner's name (UX phase B6)", async () => {
    const { svc, repo, producers, team } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ producerId: "p2" })),
    );
    producers.findById.mockResolvedValue({ id: "p2", companyName: "Theirs" });
    team.members["pr1:u1"] = "VIEWER";

    const view = await svc.getOne("u1", "pr1");

    expect(view).toMatchObject({ myPermission: "VIEWER", ownerName: "Theirs" });
    expect(producers.findById).toHaveBeenCalledWith("p2");
  });
});

// =============================================================================
// UX phase B6 — team members go through the permission matrix
// =============================================================================

describe("ProjectService — team permissions (UX phase B6)", () => {
  function asMember(permission: "EDITOR" | "REVIEWER" | "VIEWER") {
    const made = makeService();
    made.team.members["pr1:u1"] = permission;
    made.repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ producerId: "p2", status: "PUBLISHED" }), [
        makeRoleRow(),
      ]),
    );
    made.roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow(),
      project: makeProjectRow({ producerId: "p2", status: "PUBLISHED" }),
    });
    return made;
  }

  it.each(["REVIEWER", "VIEWER"] as const)(
    "refuses a %s's project edit with 403 PROJECT_PERMISSION_DENIED",
    async (permission) => {
      const { svc, repo } = asMember(permission);
      const err = await svc
        .update("u1", "pr1", { title: "New title" })
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ProjectPermissionDeniedError);
      expect(err).toMatchObject({
        status: 403,
        code: "PROJECT_PERMISSION_DENIED",
        params: { permission, action: "PROJECT_EDIT" },
      });
      expect(repo.update).not.toHaveBeenCalled();
    },
  );

  it.each(["REVIEWER", "VIEWER"] as const)(
    "refuses a %s's role change",
    async (permission) => {
      const { svc, roleRepo } = asMember(permission);
      await expect(svc.closeRole("u1", "r1")).rejects.toBeInstanceOf(
        ProjectPermissionDeniedError,
      );
      expect(roleRepo.close).not.toHaveBeenCalled();
    },
  );

  it("lets an editor close a role, but keeps closing and deleting the project the owner's", async () => {
    const { svc, roleRepo, repo } = asMember("EDITOR");
    roleRepo.close.mockResolvedValue(makeRoleRow({ closedAt: new Date() }));
    await svc.closeRole("u1", "r1");
    expect(roleRepo.close).toHaveBeenCalled();

    await expect(svc.close("u1", "pr1")).rejects.toMatchObject({
      code: "PROJECT_PERMISSION_DENIED",
      params: { action: "PROJECT_CLOSE" },
    });
    await expect(svc.deleteDraft("u1", "pr1")).rejects.toMatchObject({
      code: "PROJECT_PERMISSION_DENIED",
      params: { action: "PROJECT_DELETE" },
    });
    expect(repo.closeProject).not.toHaveBeenCalled();
    expect(repo.softDeleteDraft).not.toHaveBeenCalled();
  });

  it("tells applicants about moved dates under the project's company, not the editor's", async () => {
    const { svc, repo, producers } = asMember("EDITOR");
    const events = (svc as unknown as { events: { emitAsync: jest.Mock } })
      .events;
    const live = withRoles(
      makeProjectRow({
        producerId: "p2",
        status: "PUBLISHED",
        shootStart: new Date("2027-03-01T00:00:00Z"),
        shootEnd: new Date("2027-03-02T00:00:00Z"),
      }),
    );
    repo.findById.mockResolvedValue(live);
    repo.update.mockResolvedValue({
      ...live,
      shootStart: new Date("2027-03-05T00:00:00Z"),
      shootEnd: new Date("2027-03-06T00:00:00Z"),
    });
    repo.findLiveApplicants.mockResolvedValue([
      { userId: "t-user", applicationId: "a1", roleTitle: "Lead" },
    ]);
    producers.findById.mockResolvedValue({ id: "p2", companyName: "Theirs" });

    await svc.update("u1", "pr1", {
      shootStart: "2027-03-05T00:00:00.000Z",
      shootEnd: "2027-03-06T00:00:00.000Z",
    });

    expect(producers.findById).toHaveBeenCalledWith("p2");
    expect(events.emitAsync).toHaveBeenCalledWith(
      "project.dates_changed",
      expect.objectContaining({ producerCompanyName: "Theirs" }),
    );
  });

  // Decided 2026-12-22: re-publishing a draft the owner archived is the
  // owner's call; an editor still submits drafts that were never archived.
  describe("submit of an archived draft", () => {
    function draft(archivedAt: Date | null, producerId: string) {
      return withRoles(
        makeProjectRow({
          producerId,
          status: "DRAFT",
          archivedAt,
          shootStart: new Date("2030-06-01T08:00:00Z"),
          applyDeadline: FUTURE_DEADLINE,
        }),
        [makeRoleRow()],
      );
    }

    it("refuses an editor with 403 PROJECT_PERMISSION_DENIED and writes nothing", async () => {
      const { svc, repo } = asMember("EDITOR");
      repo.findById.mockResolvedValue(draft(new Date(), "p2"));

      const err = await svc.submit("u1", "pr1", {}).catch((e: unknown) => e);

      expect(err).toBeInstanceOf(ProjectPermissionDeniedError);
      expect(err).toMatchObject({
        status: 403,
        code: "PROJECT_PERMISSION_DENIED",
        params: { permission: "EDITOR", action: "PROJECT_SUBMIT" },
      });
      expect(repo.submit).not.toHaveBeenCalled();
    });

    it("lets an editor submit a draft that was never archived, guarding the write on it", async () => {
      const { svc, repo } = asMember("EDITOR");
      repo.findById.mockResolvedValue(draft(null, "p2"));
      repo.submit.mockResolvedValue(
        withRoles(makeProjectRow({ status: "PENDING_REVIEW" }), [
          makeRoleRow(),
        ]),
      );

      await svc.submit("u1", "pr1", {});

      expect(repo.submit).toHaveBeenCalledWith(
        "pr1",
        expect.objectContaining({ status: "PENDING_REVIEW" }),
        { userId: "u1", items: [] },
        { unarchivedOnly: true },
      );
    });

    it("answers 409 when the owner archives between an editor's read and write", async () => {
      const { svc, repo } = asMember("EDITOR");
      repo.findById.mockResolvedValue(draft(null, "p2"));
      repo.submit.mockResolvedValue(null);

      await expect(svc.submit("u1", "pr1", {})).rejects.toMatchObject({
        status: 409,
        code: "PROJECT_INVALID_TRANSITION",
      });
    });

    it("lets the owner bring back their archived draft", async () => {
      const { svc, repo } = makeService({
        id: "p1",
        userId: "u1",
        verified: true,
      });
      repo.findById.mockResolvedValue(draft(new Date(), "p1"));
      repo.submit.mockResolvedValue(
        withRoles(makeProjectRow({ status: "PENDING_REVIEW" }), [
          makeRoleRow(),
        ]),
      );

      await svc.submit("u1", "pr1", {});

      expect(repo.submit).toHaveBeenCalledWith(
        "pr1",
        expect.objectContaining({ archivedAt: null }),
        { userId: "u1", items: [] },
        { unarchivedOnly: false },
      );
    });
  });
});

// =============================================================================
// Merged-state shoot-date validation (Sprint 2 hardening of Sprint 1 patch)
// =============================================================================

describe("ProjectService.update — merged shoot-date validation", () => {
  // The Zod refine on UpdateProjectInput only catches mismatches when BOTH
  // dates are in the same patch. A producer who first sets shootStart in
  // patch A, then shootEnd in patch B, can land an invalid pair unless we
  // re-validate against the merged DB state inside the service.
  it("rejects a patch whose shootEnd is before the existing shootStart in DB", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(
        makeProjectRow({ shootStart: new Date("2026-06-15T00:00:00Z") }),
      ),
    );

    await expect(
      svc.update("u1", "pr1", { shootEnd: "2026-06-01T00:00:00Z" }),
    ).rejects.toBeInstanceOf(ProjectNotEditableError);
    expect(repo.update).not.toHaveBeenCalled();
  });

  it("rejects a patch whose shootStart is after the existing shootEnd in DB", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ shootEnd: new Date("2026-06-15T00:00:00Z") })),
    );

    await expect(
      svc.update("u1", "pr1", { shootStart: "2026-07-01T00:00:00Z" }),
    ).rejects.toBeInstanceOf(ProjectNotEditableError);
    expect(repo.update).not.toHaveBeenCalled();
  });

  it("allows a patch that clears shootStart even if existing shootEnd would be orphaned", async () => {
    // Clearing one end of the range is always safe — the constraint is
    // "end >= start when both present", not "both must be set".
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(
        makeProjectRow({
          shootStart: new Date("2026-06-15T00:00:00Z"),
          shootEnd: new Date("2026-06-20T00:00:00Z"),
        }),
      ),
    );
    repo.update.mockResolvedValue(withRoles(makeProjectRow()));

    await svc.update("u1", "pr1", { shootStart: null });

    expect(repo.update).toHaveBeenCalledWith(
      "pr1",
      { shootStart: null },
      GUARDED_WRITE,
    );
  });

  it("allows a patch that updates one end of the range to a still-valid value", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(
        makeProjectRow({
          shootStart: new Date("2026-06-15T00:00:00Z"),
          shootEnd: new Date("2026-06-20T00:00:00Z"),
        }),
      ),
    );
    repo.update.mockResolvedValue(withRoles(makeProjectRow()));

    await svc.update("u1", "pr1", { shootEnd: "2026-06-25T00:00:00Z" });

    expect(repo.update).toHaveBeenCalled();
  });
});

// =============================================================================
// Role mutations — Sprint 2
// -----------------------------------------------------------------------------
// addRole / updateRole / deleteRole all flow through the parent project for
// ownership + state-machine guards. Sprint 2 only allows mutations on DRAFT
// projects; PUBLISHED freezes everything; PENDING_REVIEW locks the producer
// out while admin acts; CLOSED + REJECTED are terminal-ish until Sprint 3
// wires the REJECTED → DRAFT auto-bump.
// =============================================================================

const validAddRoleInput: AddRoleInput = {
  title: "بطل أول",
  headcount: 1,
  gender: "MALE",
  category: "ACTOR",
  requiredSkills: [],
  preferredSkills: [],
  dialects: ["EGYPTIAN"],
  payStatus: "PAID",
  payAmountEgp: 50000,
  description: "دور رئيسي محوري للقصة.",
};

describe("ProjectService.addRole", () => {
  it("attaches a role to a DRAFT project the actor owns", async () => {
    const { svc, repo, roleRepo, producers } = makeService();
    repo.findById.mockResolvedValue(withRoles(makeProjectRow()));
    roleRepo.create.mockResolvedValue(makeRoleRow());

    const view = await svc.addRole("u1", "pr1", validAddRoleInput);

    expect(view.id).toBe("r1");
    expect(view.title).toBe("بطل أول");
    expect(producers.findByUserId).toHaveBeenCalledWith("u1");
    expect(roleRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        project: { connect: { id: "pr1" } },
        title: validAddRoleInput.title,
        category: "ACTOR",
        payStatus: "PAID",
        payAmountEgp: 50000,
      }),
      {},
    );
  });

  it("rejects ADD when project is PENDING_REVIEW", async () => {
    const { svc, repo, roleRepo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: "PENDING_REVIEW" })),
    );

    await expect(
      svc.addRole("u1", "pr1", validAddRoleInput),
    ).rejects.toBeInstanceOf(ProjectNotEditableError);
    expect(roleRepo.create).not.toHaveBeenCalled();
  });

  it("adds a role to a live project and sends the project back to review (QA 2026-11-02)", async () => {
    const { svc, repo, roleRepo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: "PUBLISHED", rolesFrozen: true })),
    );
    roleRepo.create.mockResolvedValue(makeRoleRow());
    const view = await svc.addRole("u1", "pr1", validAddRoleInput);
    expect(view.id).toBe("r1");
    expect(roleRepo.create).toHaveBeenCalledWith(expect.anything(), {
      sendProjectToReview: "pr1",
    });
  });

  it("adds a role to a draft without touching review", async () => {
    const { svc, repo, roleRepo } = makeService();
    repo.findById.mockResolvedValue(withRoles(makeProjectRow()));
    roleRepo.create.mockResolvedValue(makeRoleRow());
    await svc.addRole("u1", "pr1", validAddRoleInput);
    expect(roleRepo.create).toHaveBeenCalledWith(expect.anything(), {});
  });

  it("rejects ADD when DRAFT but rolesFrozen flag is set (defensive)", async () => {
    // The status guard and the rolesFrozen guard are independent — even if a
    // project somehow ends up in DRAFT with rolesFrozen=true, the OR-form
    // condition must still block. Anchors the defensive branch so a
    // refactor that drops the rolesFrozen check would fail this spec.
    const { svc, repo, roleRepo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: "DRAFT", rolesFrozen: true })),
    );

    await expect(
      svc.addRole("u1", "pr1", validAddRoleInput),
    ).rejects.toBeInstanceOf(ProjectNotEditableError);
    expect(roleRepo.create).not.toHaveBeenCalled();
  });

  it("rejects ADD when project is CLOSED", async () => {
    const { svc, repo, roleRepo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: "CLOSED" })),
    );

    await expect(
      svc.addRole("u1", "pr1", validAddRoleInput),
    ).rejects.toBeInstanceOf(ProjectNotEditableError);
    expect(roleRepo.create).not.toHaveBeenCalled();
  });

  it("rejects ADD on REJECTED — producer must patch body first to auto-bump to DRAFT", async () => {
    // Sprint 3 final decision: only update() (project body patch) triggers
    // the REJECTED → DRAFT auto-bump. Direct role mutations on REJECTED
    // remain blocked so the producer always passes through "I acknowledge
    // the rejection by editing something" before role composition can shift.
    // Once the producer patches the body, status flips to DRAFT and
    // rolesFrozen flips to false, at which point addRole works normally.
    const { svc, repo, roleRepo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: "REJECTED", rolesFrozen: true })),
    );

    await expect(
      svc.addRole("u1", "pr1", validAddRoleInput),
    ).rejects.toBeInstanceOf(ProjectNotEditableError);
    expect(roleRepo.create).not.toHaveBeenCalled();
  });

  it("throws NotFoundError when project belongs to a different producer (no leak)", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ producerId: "p-other" })),
    );

    await expect(
      svc.addRole("u1", "pr1", validAddRoleInput),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("throws ForbiddenError when actor has no producer profile", async () => {
    const { svc } = makeService(null);
    await expect(
      svc.addRole("u1", "pr1", validAddRoleInput),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("throws NotFoundError when project does not exist", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(null);
    await expect(
      svc.addRole("u1", "pr1", validAddRoleInput),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});

// Owner rule 2026-12-17: roles only until the project's apply deadline, by the
// shared Cairo-day rule. January, so Cairo is UTC+2: the 15th's Cairo day runs
// 2026-01-14T22:00Z → 2026-01-15T22:00Z.
describe("ProjectService.addRole — the project's deadline (owner rule 2026-12-17)", () => {
  // The DateField encoding of the 15th: 02:00 in Cairo, on the 15th.
  const DEADLINE = new Date("2026-01-15T00:00:00.000Z");
  const DEADLINE_PASSED = {
    code: "PROJECT_ROLE_DEADLINE_PASSED",
    status: 409,
    params: { applyDeadline: "2026-01-15T00:00:00.000Z" },
  };

  afterEach(() => jest.useRealTimers());

  function serviceFor(project: Partial<Project>, now: string) {
    jest.useFakeTimers({ now: new Date(now) });
    const made = makeService();
    made.repo.findById.mockResolvedValue(
      withRoles(makeProjectRow(project as Partial<Project>)),
    );
    made.roleRepo.create.mockResolvedValue(makeRoleRow());
    return made;
  }

  it.each(["DRAFT", "PUBLISHED"] as const)(
    "adds a role to a %s project before its deadline day",
    async (status) => {
      const { svc, roleRepo } = serviceFor(
        { status, applyDeadline: DEADLINE } as Partial<Project>,
        "2026-01-13T10:00:00.000Z",
      );
      await svc.addRole("u1", "pr1", validAddRoleInput);
      expect(roleRepo.create).toHaveBeenCalled();
    },
  );

  it("adds a role late on the deadline day itself (23:30 in Cairo)", async () => {
    const { svc, roleRepo } = serviceFor(
      { applyDeadline: DEADLINE } as Partial<Project>,
      "2026-01-15T21:30:00.000Z",
    );
    await svc.addRole("u1", "pr1", validAddRoleInput);
    expect(roleRepo.create).toHaveBeenCalled();
  });

  it("adds a role up to the last instant of the deadline day (23:59:59.999 in Cairo)", async () => {
    const { svc, roleRepo } = serviceFor(
      { applyDeadline: DEADLINE } as Partial<Project>,
      "2026-01-15T21:59:59.999Z",
    );
    await svc.addRole("u1", "pr1", validAddRoleInput);
    expect(roleRepo.create).toHaveBeenCalled();
  });

  it.each(["DRAFT", "PUBLISHED"] as const)(
    "refuses a %s project from the first instant of the next Cairo day (409 PROJECT_ROLE_DEADLINE_PASSED)",
    async (status) => {
      const { svc, roleRepo } = serviceFor(
        { status, applyDeadline: DEADLINE } as Partial<Project>,
        "2026-01-15T22:00:00.000Z",
      );
      await expect(
        svc.addRole("u1", "pr1", validAddRoleInput),
      ).rejects.toMatchObject({
        ...DEADLINE_PASSED,
        message:
          "The deadline for this project has passed. Move the deadline to add roles.",
      });
      // Nothing written — and a live project is not sent back to review.
      expect(roleRepo.create).not.toHaveBeenCalled();
    },
  );

  it("refuses days after the deadline too", async () => {
    const { svc } = serviceFor(
      { status: "PUBLISHED", applyDeadline: DEADLINE } as Partial<Project>,
      "2026-03-01T09:00:00.000Z",
    );
    await expect(
      svc.addRole("u1", "pr1", validAddRoleInput),
    ).rejects.toMatchObject(DEADLINE_PASSED);
  });

  it("goes by the Cairo day whatever time of day the client encoded", async () => {
    // Cairo midnight of the 15th is still the 14th in UTC.
    const cairoMidnight = new Date("2026-01-14T22:00:00.000Z");
    const open = serviceFor(
      { applyDeadline: cairoMidnight } as Partial<Project>,
      "2026-01-15T21:59:00.000Z",
    );
    await open.svc.addRole("u1", "pr1", validAddRoleInput);
    expect(open.roleRepo.create).toHaveBeenCalled();

    const closed = serviceFor(
      { applyDeadline: cairoMidnight } as Partial<Project>,
      "2026-01-15T22:00:00.000Z",
    );
    await expect(
      closed.svc.addRole("u1", "pr1", validAddRoleInput),
    ).rejects.toMatchObject({
      code: "PROJECT_ROLE_DEADLINE_PASSED",
      params: { applyDeadline: "2026-01-14T22:00:00.000Z" },
    });
  });

  it.each(["DRAFT", "PUBLISHED"] as const)(
    "has no limit on a %s project without a deadline (legacy rows)",
    async (status) => {
      const { svc, roleRepo } = serviceFor(
        { status, applyDeadline: null } as Partial<Project>,
        "2030-01-01T00:00:00.000Z",
      );
      await svc.addRole("u1", "pr1", validAddRoleInput);
      expect(roleRepo.create).toHaveBeenCalled();
    },
  );

  it.each([
    ["CLOSED", {}],
    ["PENDING_REVIEW", {}],
    ["REJECTED", { rolesFrozen: true }],
    ["DRAFT", { rolesFrozen: true }],
  ] as const)(
    "answers PROJECT_NOT_EDITABLE, not the deadline, on a %s project past it",
    async (status, extra) => {
      const { svc, roleRepo } = serviceFor(
        { status, applyDeadline: DEADLINE, ...extra } as Partial<Project>,
        "2026-02-01T10:00:00.000Z",
      );
      await expect(
        svc.addRole("u1", "pr1", validAddRoleInput),
      ).rejects.toMatchObject({ code: "PROJECT_NOT_EDITABLE", status: 409 });
      expect(roleRepo.create).not.toHaveBeenCalled();
    },
  );

  it("still answers 404 to a non-owner of a project past its deadline", async () => {
    const { svc } = serviceFor(
      { producerId: "p-other", applyDeadline: DEADLINE } as Partial<Project>,
      "2026-02-01T10:00:00.000Z",
    );
    await expect(
      svc.addRole("u1", "pr1", validAddRoleInput),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it.each([
    ["late on the deadline day", "2026-01-15T21:30:00.000Z", true],
    [
      "at the first instant of the next Cairo day",
      "2026-01-15T22:00:00.000Z",
      false,
    ],
  ])(
    "getOne says canAddRoles the same way, %s",
    async (_label, now, expected) => {
      const { svc } = serviceFor(
        { status: "PUBLISHED", applyDeadline: DEADLINE } as Partial<Project>,
        now,
      );
      expect((await svc.getOne("u1", "pr1")).canAddRoles).toBe(expected);
    },
  );
});

describe("ProjectService.updateRole", () => {
  it("patches a role on a DRAFT project the actor owns", async () => {
    const { svc, roleRepo } = makeService();
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow(),
      project: makeProjectRow(),
    });
    roleRepo.update.mockResolvedValue(makeRoleRow({ title: "بطل أول معدل" }));

    const view = await svc.updateRole("u1", "r1", { title: "بطل أول معدل" });

    expect(view.title).toBe("بطل أول معدل");
    expect(roleRepo.update).toHaveBeenCalledWith("r1", {
      title: "بطل أول معدل",
    });
  });

  it("emits role.skills_updated when a skill list changes (Q2.8, QA P-26)", async () => {
    const { svc, roleRepo } = makeService();
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow({ requiredSkills: ["تمثيل"], preferredSkills: [] }),
      project: makeProjectRow({ status: "DRAFT" }),
    });
    roleRepo.update.mockResolvedValue(
      makeRoleRow({ requiredSkills: ["تمثيل", "غناء"], preferredSkills: [] }),
    );
    await svc.updateRole("u1", "r1", { requiredSkills: ["تمثيل", "غناء"] });
    const emit = (svc as unknown as { events: { emitAsync: jest.Mock } }).events
      .emitAsync;
    expect(emit).toHaveBeenCalledWith(
      "role.skills_updated",
      expect.objectContaining({
        roleId: "r1",
        requiredSkills: ["تمثيل", "غناء"],
      }),
    );
  });

  it("does not emit when only non-skill fields change", async () => {
    const { svc, roleRepo } = makeService();
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow(),
      project: makeProjectRow({ status: "DRAFT" }),
    });
    roleRepo.update.mockResolvedValue(makeRoleRow({ title: "x" }));
    await svc.updateRole("u1", "r1", { title: "x" });
    const emit = (svc as unknown as { events: { emitAsync: jest.Mock } }).events
      .emitAsync;
    expect(emit).not.toHaveBeenCalledWith(
      "role.skills_updated",
      expect.anything(),
    );
  });

  it("patches a live role; a text change sends the project back to review (decision G)", async () => {
    const { svc, roleRepo, repo } = makeService();
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow({ requiredSkills: [], preferredSkills: [] }),
      project: makeProjectRow({ status: "PUBLISHED" }),
    });
    roleRepo.update.mockResolvedValue(makeRoleRow({ title: "Lead (revised)" }));
    await svc.updateRole("u1", "r1", { title: "Lead (revised)" });
    // The flip rides the role write's transaction and is guarded on
    // PUBLISHED there — never a separate, unguarded project write that a
    // concurrent close could be overwritten by.
    expect(roleRepo.update).toHaveBeenCalledWith(
      "r1",
      expect.objectContaining({ title: "Lead (revised)" }),
      { sendProjectToReview: "pr1" },
    );
    expect(repo.update).not.toHaveBeenCalled();
  });

  it("patches a role on a PUBLISHED project even though submit froze its roles", async () => {
    const { svc, roleRepo, repo } = makeService();
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow({ requiredSkills: [], preferredSkills: [] }),
      project: makeProjectRow({ status: "PUBLISHED", rolesFrozen: true }),
    });
    roleRepo.update.mockResolvedValue(makeRoleRow({ headcount: 3 }));
    const view = await svc.updateRole("u1", "r1", { headcount: 3 });
    expect(view.headcount).toBe(3);
    expect(roleRepo.update).toHaveBeenCalled();
    // A headcount change is not text: no re-review (decision G rule).
    expect(repo.update).not.toHaveBeenCalled();
  });

  it.each([
    ["pay", { payAmountEgp: 2000 }],
    ["gender", { gender: "FEMALE" as const }],
    ["age", { ageMin: 30 }],
    // Decision 14: who a role is for includes how they look — same rule.
    ["height", { heightMinCm: 175 }],
    ["weight", { weightMaxKg: 80 }],
  ])(
    "sends the project back to review when a live role's %s changes (QA 2026-11-02)",
    async (_label, patch) => {
      const { svc, roleRepo } = makeService();
      roleRepo.findByIdWithProject.mockResolvedValue({
        ...makeRoleRow({
          requiredSkills: [],
          preferredSkills: [],
          payStatus: "PAID",
          payAmountEgp: 1000,
        }),
        project: makeProjectRow({ status: "PUBLISHED" }),
      });
      roleRepo.update.mockResolvedValue(makeRoleRow());
      await svc.updateRole("u1", "r1", patch);
      expect(roleRepo.update).toHaveBeenCalledWith("r1", expect.anything(), {
        sendProjectToReview: "pr1",
      });
    },
  );

  it("refuses an under-18 bound on an ADULT role patched across two calls", async () => {
    const { svc, roleRepo } = makeService();
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow({
        requiredSkills: [],
        preferredSkills: [],
        ageGroup: "ADULT",
        ageMin: 20,
        ageMax: 30,
      }),
      project: makeProjectRow(),
    });
    await expect(
      svc.updateRole("u1", "r1", { ageMin: 15 }),
    ).rejects.toMatchObject({ code: "ROLE_AGE_BELOW_ADULT", status: 400 });
    expect(roleRepo.update).not.toHaveBeenCalled();
  });

  it("refuses an under-18 bound on a role with no ageGroup", async () => {
    const { svc, roleRepo } = makeService();
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow({
        requiredSkills: [],
        preferredSkills: [],
        ageGroup: null,
        ageMin: 20,
        ageMax: 30,
      }),
      project: makeProjectRow(),
    });
    await expect(
      svc.updateRole("u1", "r1", { ageMin: 15 }),
    ).rejects.toMatchObject({ code: "ROLE_AGE_BELOW_ADULT", status: 400 });
    expect(roleRepo.update).not.toHaveBeenCalled();
  });

  it("rejects PATCH on a role whose parent project is PENDING_REVIEW", async () => {
    const { svc, roleRepo } = makeService();
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow(),
      project: makeProjectRow({ status: "PENDING_REVIEW" }),
    });

    await expect(
      svc.updateRole("u1", "r1", { title: "late edit" }),
    ).rejects.toBeInstanceOf(RoleNotEditableError);
  });

  it("rejects PATCH when rolesFrozen flag is set even if status is DRAFT (defensive)", async () => {
    // A DRAFT project with rolesFrozen=true shouldn't actually exist — but
    // if the flag is set, honor it. Cheap, surface-level invariant guard.
    const { svc, roleRepo } = makeService();
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow(),
      project: makeProjectRow({ status: "DRAFT", rolesFrozen: true }),
    });

    await expect(
      svc.updateRole("u1", "r1", { title: "x" }),
    ).rejects.toBeInstanceOf(RoleNotEditableError);
  });

  it("rejects when the new payStatus is non-PAID but DB still has payAmountEgp set and patch does not clear it", async () => {
    // The within-patch refine catches `{ payStatus: 'UNPAID', payAmountEgp: 100 }`.
    // The merged-state check here catches `{ payStatus: 'UNPAID' }` when DB
    // already has payAmountEgp=50000 — service must require an explicit null.
    const { svc, roleRepo } = makeService();
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow({ payStatus: "PAID", payAmountEgp: 50000 }),
      project: makeProjectRow(),
    });

    await expect(
      svc.updateRole("u1", "r1", { payStatus: "UNPAID" }),
    ).rejects.toBeInstanceOf(RoleNotEditableError);
  });

  it("accepts payStatus flip when the patch also clears payAmountEgp", async () => {
    const { svc, roleRepo } = makeService();
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow({ payStatus: "PAID", payAmountEgp: 50000 }),
      project: makeProjectRow(),
    });
    roleRepo.update.mockResolvedValue(
      makeRoleRow({ payStatus: "UNPAID", payAmountEgp: null }),
    );

    await svc.updateRole("u1", "r1", {
      payStatus: "UNPAID",
      payAmountEgp: null,
    });

    expect(roleRepo.update).toHaveBeenCalledWith("r1", {
      payStatus: "UNPAID",
      payAmountEgp: null,
    });
  });

  it("throws NotFoundError when role belongs to a different producer (no leak)", async () => {
    const { svc, roleRepo } = makeService();
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow(),
      project: makeProjectRow({ producerId: "p-other" }),
    });

    await expect(
      svc.updateRole("u1", "r1", { title: "x" }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("throws ForbiddenError when actor has no producer profile", async () => {
    const { svc } = makeService(null);
    await expect(
      svc.updateRole("u1", "r1", { title: "x" }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("throws NotFoundError when role does not exist", async () => {
    const { svc, roleRepo } = makeService();
    roleRepo.findByIdWithProject.mockResolvedValue(null);
    await expect(
      svc.updateRole("u1", "r1", { title: "x" }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("rejects a skill that lands in both lists once the patch is merged with the row", async () => {
    // The within-patch refine catches a patch carrying BOTH lists. This is
    // the other half: patching only preferredSkills to something the stored
    // requiredSkills already contains would double-count that skill in the
    // applicant ranking.
    const { svc, roleRepo } = makeService();
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow({ requiredSkills: ["تمثيل"] }),
      project: makeProjectRow(),
    });

    await expect(
      svc.updateRole("u1", "r1", { preferredSkills: ["تمثيل"] }),
    ).rejects.toBeInstanceOf(RoleNotEditableError);
  });

  it("accepts a preferred skill the required list does not already hold", async () => {
    const { svc, roleRepo } = makeService();
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow({ requiredSkills: ["تمثيل"] }),
      project: makeProjectRow(),
    });
    roleRepo.update.mockResolvedValue(
      makeRoleRow({ requiredSkills: ["تمثيل"] }),
    );

    await svc.updateRole("u1", "r1", { preferredSkills: ["غناء"] });

    expect(roleRepo.update).toHaveBeenCalledWith("r1", {
      preferredSkills: { set: ["غناء"] },
    });
  });

  it("rejects merged ageMin/ageMax inversion (patch ageMax < DB ageMin)", async () => {
    const { svc, roleRepo } = makeService();
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow({ ageMin: 30, ageMax: 40 }),
      project: makeProjectRow(),
    });

    await expect(
      svc.updateRole("u1", "r1", { ageMax: 25 }),
    ).rejects.toBeInstanceOf(RoleNotEditableError);
  });
});

describe("ProjectService.deleteRole", () => {
  it("hard-deletes a role on a DRAFT project the actor owns", async () => {
    const { svc, roleRepo } = makeService();
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow(),
      project: makeProjectRow(),
    });
    roleRepo.delete.mockResolvedValue(undefined);

    await svc.deleteRole("u1", "r1");

    expect(roleRepo.delete).toHaveBeenCalledWith("r1");
  });

  it("refuses a role on a DRAFT that was once published (QA 2026-11-02 P0)", async () => {
    const { svc, roleRepo } = makeService();
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow(),
      project: makeProjectRow({
        status: "DRAFT",
        firstPublishedAt: new Date("2026-10-01T00:00:00Z"),
      }),
    });
    await expect(svc.deleteRole("u1", "r1")).rejects.toMatchObject({
      code: "ROLE_NOT_DELETABLE",
      status: 409,
      params: { reason: "EVER_PUBLISHED" },
    });
    expect(roleRepo.delete).not.toHaveBeenCalled();
  });

  it("rejects DELETE on PENDING_REVIEW (admin must act, role data is in flight)", async () => {
    const { svc, roleRepo } = makeService();
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow(),
      project: makeProjectRow({ status: "PENDING_REVIEW" }),
    });

    await expect(svc.deleteRole("u1", "r1")).rejects.toBeInstanceOf(
      RoleNotDeletableError,
    );
    expect(roleRepo.delete).not.toHaveBeenCalled();
  });

  it("rejects DELETE on PUBLISHED — must use close-role instead (Sprint 4)", async () => {
    const { svc, roleRepo } = makeService();
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow(),
      project: makeProjectRow({ status: "PUBLISHED", rolesFrozen: true }),
    });

    await expect(svc.deleteRole("u1", "r1")).rejects.toBeInstanceOf(
      RoleNotDeletableError,
    );
  });

  it("rejects DELETE on CLOSED", async () => {
    const { svc, roleRepo } = makeService();
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow(),
      project: makeProjectRow({ status: "CLOSED" }),
    });

    await expect(svc.deleteRole("u1", "r1")).rejects.toBeInstanceOf(
      RoleNotDeletableError,
    );
  });

  it("throws NotFoundError when role belongs to a different producer (no leak)", async () => {
    const { svc, roleRepo } = makeService();
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow(),
      project: makeProjectRow({ producerId: "p-other" }),
    });

    await expect(svc.deleteRole("u1", "r1")).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it("throws ForbiddenError when actor has no producer profile", async () => {
    const { svc } = makeService(null);
    await expect(svc.deleteRole("u1", "r1")).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });

  it("throws NotFoundError when role does not exist", async () => {
    const { svc, roleRepo } = makeService();
    roleRepo.findByIdWithProject.mockResolvedValue(null);
    await expect(svc.deleteRole("u1", "r1")).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});

// =============================================================================
// Close / reopen a single role (ON-SET producer screens)
// =============================================================================
describe("ProjectService.closeRole", () => {
  it("closes an open role on a live project and returns the RoleView", async () => {
    const { svc, roleRepo, repo } = makeService();
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow(),
      project: makeProjectRow({ status: "PUBLISHED", rolesFrozen: true }),
    });
    const closedAt = new Date("2026-11-02T10:00:00Z");
    roleRepo.close.mockResolvedValue(makeRoleRow({ closedAt }));

    const view = await svc.closeRole("u1", "r1");

    expect(roleRepo.close).toHaveBeenCalledWith("r1", expect.any(Date));
    expect(view.closedAt).toBe(closedAt.toISOString());
    // Closing is not a content change — the project stays live.
    expect(roleRepo.update).not.toHaveBeenCalled();
    expect(repo.update).not.toHaveBeenCalled();
  });

  it("is idempotent: an already-closed role comes back unchanged", async () => {
    const { svc, roleRepo } = makeService();
    const closedAt = new Date("2026-11-01T10:00:00Z");
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow({ closedAt }),
      project: makeProjectRow({ status: "CLOSED" }),
    });

    const view = await svc.closeRole("u1", "r1");

    expect(view.closedAt).toBe(closedAt.toISOString());
    expect(roleRepo.close).not.toHaveBeenCalled();
  });

  it.each(["DRAFT", "PENDING_REVIEW", "REJECTED"] as const)(
    "refuses an open role on a %s project (409 ROLE_NOT_CLOSABLE)",
    async (status) => {
      const { svc, roleRepo } = makeService();
      roleRepo.findByIdWithProject.mockResolvedValue({
        ...makeRoleRow(),
        project: makeProjectRow({ status }),
      });
      await expect(svc.closeRole("u1", "r1")).rejects.toMatchObject({
        code: "ROLE_NOT_CLOSABLE",
        status: 409,
      });
      expect(roleRepo.close).not.toHaveBeenCalled();
    },
  );

  it("404s on another producer's role", async () => {
    const { svc, roleRepo } = makeService();
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow(),
      project: makeProjectRow({ producerId: "p-other", status: "PUBLISHED" }),
    });
    await expect(svc.closeRole("u1", "r1")).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});

describe("ProjectService.reopenRole", () => {
  const FUTURE = new Date(Date.now() + 30 * 24 * 3600 * 1000);
  // Round 4 (G): a deadline has passed once its Cairo day is over, so the
  // fixture sits two days back rather than one.
  const PAST = new Date(Date.now() - 2 * 24 * 3600 * 1000);

  function closedRoleOn(project: Partial<Project>) {
    return {
      ...makeRoleRow({ closedAt: new Date("2026-11-01T10:00:00Z") }),
      project: makeProjectRow({ status: "PUBLISHED", ...project }),
    };
  }

  it("reopens a closed role on a live project that hasn't ended", async () => {
    const { svc, roleRepo } = makeService();
    roleRepo.findByIdWithProject.mockResolvedValue(
      closedRoleOn({
        shootEnd: FUTURE,
        applyDeadline: FUTURE,
      } as Partial<Project>),
    );
    roleRepo.reopen.mockResolvedValue(makeRoleRow({ closedAt: null }));

    const view = await svc.reopenRole("u1", "r1");

    expect(roleRepo.reopen).toHaveBeenCalledWith("r1", expect.any(Date));
    expect(view.closedAt).toBeNull();
  });

  it("reopens through the whole deadline day in Cairo (round 4, G)", async () => {
    jest.useFakeTimers({ now: new Date("2026-07-15T20:30:00.000Z") });
    try {
      const { svc, roleRepo } = makeService();
      // Deadline on the 15th, stored at 00:00Z; it is 23:30 there in Cairo.
      roleRepo.findByIdWithProject.mockResolvedValue(
        closedRoleOn({
          applyDeadline: new Date("2026-07-15T00:00:00.000Z"),
        } as Partial<Project>),
      );
      roleRepo.reopen.mockResolvedValue(makeRoleRow({ closedAt: null }));

      await svc.reopenRole("u1", "r1");

      expect(roleRepo.reopen).toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it("is idempotent: an open role comes back unchanged", async () => {
    const { svc, roleRepo } = makeService();
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow(),
      project: makeProjectRow({ status: "PUBLISHED" }),
    });
    const view = await svc.reopenRole("u1", "r1");
    expect(view.closedAt).toBeNull();
    expect(roleRepo.reopen).not.toHaveBeenCalled();
  });

  it.each([
    ["the project is closed", { status: "CLOSED" }, "PROJECT_NOT_PUBLISHED"],
    ["the shoot has ended", { shootEnd: PAST }, "SHOOT_ENDED"],
    ["the apply deadline passed", { applyDeadline: PAST }, "DEADLINE_PASSED"],
  ] as const)(
    "refuses when %s (409 ROLE_NOT_REOPENABLE)",
    async (_label, project, reason) => {
      const { svc, roleRepo } = makeService();
      roleRepo.findByIdWithProject.mockResolvedValue(
        closedRoleOn(project as Partial<Project>),
      );
      await expect(svc.reopenRole("u1", "r1")).rejects.toMatchObject({
        code: "ROLE_NOT_REOPENABLE",
        status: 409,
        params: { reason },
      });
      expect(roleRepo.reopen).not.toHaveBeenCalled();
    },
  );

  it("refuses a legacy role that targets under-18s (no minor roles)", async () => {
    const { svc, roleRepo } = makeService();
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow({
        closedAt: new Date("2026-11-01T10:00:00Z"),
        ageMin: 10,
        ageMax: 14,
      }),
      project: makeProjectRow({ status: "PUBLISHED" }),
    });
    await expect(svc.reopenRole("u1", "r1")).rejects.toMatchObject({
      code: "ROLE_AGE_BELOW_ADULT",
      status: 400,
    });
    expect(roleRepo.reopen).not.toHaveBeenCalled();
  });
});

describe("UX phase B7: roles for guardian-managed minors", () => {
  const VERIFIED = {
    id: "p1",
    userId: "u1",
    verified: true,
    verificationExpiresAt: null,
  };
  const KID_ROLE = {
    ...validAddRoleInput,
    ageGroup: "KID" as const,
    ageMin: 8,
    ageMax: 12,
  };

  it("switch on: a verified owner adds a KID role", async () => {
    const { svc, repo, roleRepo } = makeService(VERIFIED, true);
    repo.findById.mockResolvedValue(withRoles(makeProjectRow()));
    roleRepo.create.mockResolvedValue(makeRoleRow());

    await svc.addRole("u1", "pr1", KID_ROLE);

    expect(roleRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({ ageGroup: "KID", ageMin: 8, ageMax: 12 }),
      {},
    );
  });

  it.each([
    ["no upper age", { ageMax: undefined }, "ageMax"],
    ["an upper age of 18", { ageMax: 18 }, "ageMax"],
  ] as const)(
    "switch on: a KID role with %s is ROLE_KID_AGE_RANGE",
    async (_label, patch, field) => {
      const { svc, repo, roleRepo } = makeService(VERIFIED, true);
      repo.findById.mockResolvedValue(withRoles(makeProjectRow()));

      await expect(
        svc.addRole("u1", "pr1", { ...KID_ROLE, ...patch }),
      ).rejects.toMatchObject({
        code: "ROLE_KID_AGE_RANGE",
        status: 400,
        params: { field },
      });
      expect(roleRepo.create).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["unverified", { verified: false }],
    ["past its expiry", { verificationExpiresAt: new Date("2026-01-01") }],
  ])(
    "switch on: a producer %s cannot add a KID role",
    async (_label, patch) => {
      const { svc, repo, roleRepo } = makeService(
        { ...VERIFIED, ...patch },
        true,
      );
      repo.findById.mockResolvedValue(withRoles(makeProjectRow()));

      await expect(svc.addRole("u1", "pr1", KID_ROLE)).rejects.toMatchObject({
        code: "PRODUCER_NOT_VERIFIED",
        status: 403,
      });
      expect(roleRepo.create).not.toHaveBeenCalled();
    },
  );

  it("switch on: turning a role into a KID role checks its stored ages", async () => {
    const { svc, roleRepo } = makeService(VERIFIED, true);
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow({ ageMin: 25, ageMax: 35 }),
      project: makeProjectRow(),
    });

    await expect(
      svc.updateRole("u1", "r1", { ageGroup: "KID" }),
    ).rejects.toMatchObject({
      code: "ROLE_KID_AGE_RANGE",
      params: { field: "ageMax" },
    });

    roleRepo.update.mockResolvedValue(makeRoleRow());
    await svc.updateRole("u1", "r1", {
      ageGroup: "KID",
      ageMin: 8,
      ageMax: 12,
    });
    expect(roleRepo.update).toHaveBeenCalledWith(
      "r1",
      expect.objectContaining({ ageGroup: "KID", ageMin: 8, ageMax: 12 }),
    );
  });

  it("switch on: an unverified owner cannot edit a KID role", async () => {
    const { svc, roleRepo } = makeService(
      { ...VERIFIED, verified: false },
      true,
    );
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow({ ageGroup: "KID", ageMin: 8, ageMax: 12 }),
      project: makeProjectRow(),
    });

    await expect(
      svc.updateRole("u1", "r1", { title: "New title" }),
    ).rejects.toMatchObject({ code: "PRODUCER_NOT_VERIFIED" });
    expect(roleRepo.update).not.toHaveBeenCalled();
  });

  it("switch on: an under-18 age on a role for adults names its field", async () => {
    const { svc, roleRepo } = makeService(VERIFIED, true);
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow(),
      project: makeProjectRow(),
    });

    await expect(
      svc.updateRole("u1", "r1", { ageMin: 12 }),
    ).rejects.toMatchObject({
      code: "ROLE_AGE_BELOW_ADULT",
      params: { field: "ageMin" },
    });
  });

  // B7 review, nit (c): the PATCH answer carries `params.issues` as the
  // create's (the schema's) does, issue for issue.
  it("switch on: a PATCH's ROLE_AGE_BELOW_ADULT carries the create's params.issues", async () => {
    const { svc, roleRepo } = makeService(VERIFIED, true);
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow(),
      project: makeProjectRow(),
    });
    const created = AddRoleInputSchema.safeParse({
      ...validAddRoleInput,
      ageMin: 12,
      ageMax: 14,
    });
    expect(created.success).toBe(false);
    const createIssues = created.success ? [] : created.error.issues;

    const error = await svc
      .updateRole("u1", "r1", { ageMin: 12 })
      .catch((e: unknown) => e);
    expect(error).toMatchObject({
      code: "ROLE_AGE_BELOW_ADULT",
      params: { field: "ageMin", issues: createIssues },
    });
  });

  it("switch off: a stored under-18 age answers without params, as before", async () => {
    const { svc, roleRepo } = makeService(VERIFIED, false);
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow({ ageMin: 12, ageMax: 30 }),
      project: makeProjectRow(),
    });
    const error = await svc
      .updateRole("u1", "r1", { title: "New title" })
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "ROLE_AGE_BELOW_ADULT" });
    expect((error as { params?: unknown }).params).toEqual({});
  });

  it("reopening a closed KID role: refused as before with the switch off, allowed on", async () => {
    const closedKid = {
      ...makeRoleRow({
        closedAt: new Date("2026-11-01T10:00:00Z"),
        ageGroup: "KID",
        ageMin: 8,
        ageMax: 12,
      }),
      project: makeProjectRow({ status: "PUBLISHED" }),
    };

    const off = makeService(VERIFIED, false);
    off.roleRepo.findByIdWithProject.mockResolvedValue(closedKid);
    await expect(off.svc.reopenRole("u1", "r1")).rejects.toMatchObject({
      code: "ROLE_AGE_BELOW_ADULT",
    });

    const on = makeService(VERIFIED, true);
    on.roleRepo.findByIdWithProject.mockResolvedValue(closedKid);
    on.roleRepo.reopen.mockResolvedValue(makeRoleRow({ closedAt: null }));
    await on.svc.reopenRole("u1", "r1");
    expect(on.roleRepo.reopen).toHaveBeenCalled();
  });

  // UX phase B6: a team member acts for the project's producer, so a role
  // for guardian-managed minors needs the owner's badge, not the member's.
  describe("a team member (UX phase B6)", () => {
    const LIVE = { verified: true, verificationExpiresAt: null };
    const NONE = { verified: false, verificationExpiresAt: null };
    function asEditor(
      member: Partial<ProducerProfile>,
      owner: Partial<ProducerProfile>,
    ) {
      const made = makeService({ id: "p1", userId: "u1", ...member }, true);
      made.team.members["pr1:u1"] = "EDITOR";
      const project = makeProjectRow({ producerId: "p2" });
      made.repo.findById.mockResolvedValue(withRoles(project));
      made.roleRepo.findByIdWithProject.mockResolvedValue({
        ...makeRoleRow({ ageGroup: "KID", ageMin: 8, ageMax: 12 }),
        project,
      });
      made.producers.findById.mockResolvedValue({
        id: "p2",
        userId: "u2",
        ...owner,
      });
      return made;
    }

    it("adds and edits a KID role on a verified owner's project, unverified themselves", async () => {
      const { svc, roleRepo, producers } = asEditor(NONE, LIVE);
      roleRepo.create.mockResolvedValue(makeRoleRow());
      roleRepo.update.mockResolvedValue(makeRoleRow());

      await svc.addRole("u1", "pr1", KID_ROLE);
      await svc.updateRole("u1", "r1", { title: "New title" });

      expect(producers.findById).toHaveBeenCalledWith("p2");
      expect(roleRepo.create).toHaveBeenCalled();
      expect(roleRepo.update).toHaveBeenCalled();
    });

    it("is refused while the owner is not verified, verified themselves", async () => {
      const { svc, roleRepo } = asEditor(LIVE, NONE);

      await expect(svc.addRole("u1", "pr1", KID_ROLE)).rejects.toMatchObject({
        code: "PRODUCER_NOT_VERIFIED",
        status: 403,
      });
      await expect(
        svc.updateRole("u1", "r1", { title: "New title" }),
      ).rejects.toMatchObject({ code: "PRODUCER_NOT_VERIFIED" });
      expect(roleRepo.create).not.toHaveBeenCalled();
      expect(roleRepo.update).not.toHaveBeenCalled();
    });
  });
});

describe("ProjectService.submit with a legacy minor role", () => {
  it("refuses with ROLE_AGE_BELOW_ADULT", async () => {
    const { svc, repo } = makeService({
      id: "p1",
      userId: "u1",
      verified: true,
    });
    repo.findById.mockResolvedValue(
      withRoles(
        makeProjectRow({
          status: "DRAFT",
          shootStart: new Date("2030-06-01T08:00:00Z"),
        }),
        [makeRoleRow({ ageMin: 8, ageMax: 12 })],
      ),
    );
    await expect(svc.submit("u1", "pr1", {})).rejects.toMatchObject({
      code: "ROLE_AGE_BELOW_ADULT",
      status: 400,
    });
    expect(repo.submit).not.toHaveBeenCalled();
  });
});

// =============================================================================
// Sprint 3 — submit (approve / reject / listForAdmin moved to
// ProjectModerationService, QA 2026-11-02)
// =============================================================================
describe("ProjectService.submit", () => {
  it("flips DRAFT → PENDING_REVIEW + freezes roles when producer is verified and project has a role", async () => {
    const { svc, repo } = makeService({
      id: "p1",
      userId: "u1",
      verified: true,
    });
    repo.findById.mockResolvedValue(
      withRoles(
        // ON-SET Phase 8 (D2): a submit needs a shoot start date, and
        // round 4 (G) an apply deadline.
        makeProjectRow({
          status: "DRAFT",
          shootStart: new Date("2030-06-01T08:00:00Z"),
          applyDeadline: FUTURE_DEADLINE,
        }),
        [makeRoleRow()],
      ),
    );
    repo.submit.mockImplementation(async (_id, data) =>
      withRoles(makeProjectRow({ status: "DRAFT", ...data }), [makeRoleRow()]),
    );

    const result = await svc.submit("u1", "pr1", {});

    expect(repo.submit).toHaveBeenCalledWith(
      "pr1",
      {
        status: "PENDING_REVIEW",
        // Control Room: the review queue waits from the submit.
        submittedAt: expect.any(Date),
        rolesFrozen: true,
        // UX phase B3b: a re-publish of an archived project clears the flag.
        archivedAt: null,
      },
      // UX phase B5: no ticks sent, none stored.
      { userId: "u1", items: [] },
      // UX phase B6: the owner's write is not limited to unarchived rows.
      { unarchivedOnly: false },
    );
    expect(result.status).toBe("PENDING_REVIEW");
  });

  // Round 4 set 2 (owner Q4): an unverified producer may submit; the first
  // admin approval is what waits for the business verification.
  // UX phase B5: the publish tick rides the guarded submit write.
  it("hands the publish tick to the submit write", async () => {
    const { svc, repo } = makeService({
      id: "p1",
      userId: "u1",
      verified: true,
    });
    repo.findById.mockResolvedValue(
      withRoles(
        makeProjectRow({
          status: "DRAFT",
          shootStart: new Date("2030-06-01T08:00:00Z"),
          applyDeadline: FUTURE_DEADLINE,
        }),
        [makeRoleRow()],
      ),
    );
    repo.submit.mockResolvedValue(
      withRoles(makeProjectRow({ status: "PENDING_REVIEW" }), [makeRoleRow()]),
    );
    const consents = [
      { kind: "PROJECT_LEGITIMATE_CASTING", version: "2026-12-21" },
    ] as const;

    await svc.submit("u1", "pr1", { consents: [...consents] });

    expect(repo.submit).toHaveBeenCalledWith(
      "pr1",
      expect.anything(),
      { userId: "u1", items: consents },
      { unarchivedOnly: false },
    );
  });

  // UX phase B5: the write is guarded on DRAFT, so the loser of two
  // concurrent submits gets the usual 409 instead of a second submit.
  it("answers PROJECT_INVALID_TRANSITION when the guarded write matched nothing", async () => {
    const { svc, repo } = makeService({
      id: "p1",
      userId: "u1",
      verified: true,
    });
    repo.findById.mockResolvedValue(
      withRoles(
        makeProjectRow({
          status: "DRAFT",
          shootStart: new Date("2030-06-01T08:00:00Z"),
          applyDeadline: FUTURE_DEADLINE,
        }),
        [makeRoleRow()],
      ),
    );
    repo.submit.mockResolvedValue(null);

    await expect(svc.submit("u1", "pr1", {})).rejects.toBeInstanceOf(
      ProjectInvalidTransitionError,
    );
  });

  it("lets an unverified producer submit for review", async () => {
    const { svc, repo } = makeService({
      id: "p1",
      userId: "u1",
      verified: false,
    });
    repo.findById.mockResolvedValue(
      withRoles(
        makeProjectRow({
          status: "DRAFT",
          shootStart: new Date("2030-06-01T08:00:00Z"),
          applyDeadline: FUTURE_DEADLINE,
        }),
        [makeRoleRow()],
      ),
    );
    repo.submit.mockImplementation(async (_id, data) =>
      withRoles(makeProjectRow({ status: "DRAFT", ...data }), [makeRoleRow()]),
    );

    const result = await svc.submit("u1", "pr1", {});

    expect(result.status).toBe("PENDING_REVIEW");
    expect(repo.submit).toHaveBeenCalledTimes(1);
  });

  it("throws ProjectRequiresRoleError when project has zero roles", async () => {
    const { svc, repo } = makeService({
      id: "p1",
      userId: "u1",
      verified: true,
    });
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: "DRAFT" }), []),
    );

    await expect(svc.submit("u1", "pr1", {})).rejects.toBeInstanceOf(
      ProjectRequiresRoleError,
    );
    expect(repo.submit).not.toHaveBeenCalled();
  });

  it("throws ProjectInvalidTransitionError when status is not DRAFT", async () => {
    const { svc, repo } = makeService({
      id: "p1",
      userId: "u1",
      verified: true,
    });
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: "PENDING_REVIEW" }), [makeRoleRow()]),
    );

    await expect(svc.submit("u1", "pr1", {})).rejects.toBeInstanceOf(
      ProjectInvalidTransitionError,
    );
    expect(repo.submit).not.toHaveBeenCalled();
  });

  it("throws NotFoundError when project belongs to a different producer (no leak)", async () => {
    const { svc, repo } = makeService({
      id: "p1",
      userId: "u1",
      verified: true,
    });
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ producerId: "p-other" }), [makeRoleRow()]),
    );

    await expect(svc.submit("u1", "pr1", {})).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(repo.submit).not.toHaveBeenCalled();
  });

  it("throws ProducerProfileRequiredError when actor has no producer profile", async () => {
    const { svc, repo } = makeService(null);
    // expectOwnership goes first — no producer = ForbiddenError there.
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: "DRAFT" })),
    );

    await expect(svc.submit("u1", "pr1", {})).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });
});

// =============================================================================
// ON-SET Phase 7 — apply deadlines.
// =============================================================================

/** ON-SET Phase 8 (D2): every successful submit needs a shoot start date. */
const FUTURE_SHOOT = new Date("2030-06-01T08:00:00Z");

describe("ProjectService — apply deadline at submit", () => {
  const verified = { id: "p1", userId: "u1", verified: true };

  it("rejects a submit whose deadline has already passed", async () => {
    // A draft can sit for weeks. The date only becomes a promise to talent
    // at submit, so that is where it has to hold.
    const { svc, repo } = makeService(verified);
    repo.findById.mockResolvedValue(
      withRoles(
        makeProjectRow({
          applyDeadline: new Date("2020-01-01T00:00:00Z"),
          // ON-SET Phase 8 requires a shoot start at submit; this test is
          // about the deadline, so give it a valid one.
          shootStart: new Date("2030-01-01T00:00:00Z"),
        }),
        [makeRoleRow()],
      ),
    );

    await expect(svc.submit("u1", "pr1", {})).rejects.toMatchObject({
      code: "PROJECT_APPLY_DEADLINE_PAST",
      status: 409,
    });
    expect(repo.submit).not.toHaveBeenCalled();
  });

  it("accepts a submit whose deadline is still ahead", async () => {
    const future = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const { svc, repo } = makeService(verified);
    repo.findById.mockResolvedValue(
      withRoles(
        makeProjectRow({ applyDeadline: future, shootStart: FUTURE_SHOOT }),
        [makeRoleRow()],
      ),
    );
    repo.submit.mockResolvedValue(
      withRoles(makeProjectRow({ status: "PENDING_REVIEW" })),
    );

    await svc.submit("u1", "pr1", {});

    expect(repo.submit).toHaveBeenCalled();
  });

  it("refuses a submit with no deadline at all (round 4, G)", async () => {
    const { svc, repo } = makeService(verified);
    repo.findById.mockResolvedValue(
      withRoles(
        makeProjectRow({ applyDeadline: null, shootStart: FUTURE_SHOOT }),
        [makeRoleRow()],
      ),
    );

    await expect(svc.submit("u1", "pr1", {})).rejects.toMatchObject({
      code: "PROJECT_APPLY_DEADLINE_REQUIRED",
      status: 409,
    });
    expect(repo.submit).not.toHaveBeenCalled();
  });
});

describe("ProjectService — merged deadline vs shootStart", () => {
  it("rejects a deadline smuggled past shootStart across two patches", async () => {
    // The per-patch Zod refine only fires when both fields appear together.
    // Set shootStart first, then applyDeadline alone, and it never sees the
    // pair — merged state is what closes it.
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(
        makeProjectRow({ shootStart: new Date("2030-09-01T00:00:00Z") }),
      ),
    );

    await expect(
      svc.update("u1", "pr1", { applyDeadline: "2030-09-15T00:00:00.000Z" }),
    ).rejects.toMatchObject({
      code: "PROJECT_APPLY_DEADLINE_AFTER_SHOOT",
      status: 409,
    });
    expect(repo.update).not.toHaveBeenCalled();
  });

  it("refuses moving a draft's deadline to a past day (round 4, G)", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(withRoles(makeProjectRow()));

    await expect(
      svc.update("u1", "pr1", { applyDeadline: "2020-01-01T00:00:00.000Z" }),
    ).rejects.toMatchObject({ code: "PROJECT_APPLY_DEADLINE_PAST" });
    expect(repo.update).not.toHaveBeenCalled();
  });

  it("does not re-judge a draft deadline that drifted into the past when the patch leaves it alone", async () => {
    // Blocking every intermediate save because a stored date drifted into
    // the past would fight the producer; submit is where it has to hold.
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(
        makeProjectRow({ applyDeadline: new Date("2020-01-01T00:00:00Z") }),
      ),
    );
    repo.update.mockResolvedValue(withRoles(makeProjectRow()));

    await svc.update("u1", "pr1", { title: "Renamed" });

    expect(repo.update).toHaveBeenCalledWith(
      "pr1",
      { title: "Renamed" },
      GUARDED_WRITE,
    );
  });
});

describe("ProjectService.reopenApplications", () => {
  const future = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

  it("reopens auto-closed roles against a future deadline", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: "PUBLISHED" })),
    );
    repo.reopenAutoClosedRoles.mockResolvedValue({
      reopened: 2,
      project: withRoles(makeProjectRow({ status: "PUBLISHED" })),
    });

    await svc.reopenApplications("u1", "pr1", { applyDeadline: future });

    expect(repo.reopenAutoClosedRoles).toHaveBeenCalledWith(
      "pr1",
      new Date(future),
    );
  });

  it("rejects a new deadline that is already in the past", async () => {
    // Reopening onto a past date hands the roles straight back to the
    // hourly sweep — a "fixed it" that un-fixes itself within the hour.
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: "PUBLISHED" })),
    );

    await expect(
      svc.reopenApplications("u1", "pr1", {
        applyDeadline: "2020-01-01T00:00:00.000Z",
      }),
    ).rejects.toMatchObject({
      code: "PROJECT_APPLY_DEADLINE_PAST",
      status: 409,
    });
    expect(repo.reopenAutoClosedRoles).not.toHaveBeenCalled();
  });

  it("accepts a new deadline of today — it stays open until the Cairo day ends", async () => {
    jest.useFakeTimers({ now: new Date("2026-07-15T12:00:00.000Z") });
    try {
      const { svc, repo } = makeService();
      repo.findById.mockResolvedValue(
        withRoles(makeProjectRow({ status: "PUBLISHED" })),
      );
      repo.reopenAutoClosedRoles.mockResolvedValue({
        reopened: 1,
        project: withRoles(makeProjectRow({ status: "PUBLISHED" })),
      });

      await svc.reopenApplications("u1", "pr1", {
        applyDeadline: "2026-07-15T00:00:00.000Z",
      });

      expect(repo.reopenAutoClosedRoles).toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it("rejects reopening a project that is not published", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: "DRAFT" })),
    );

    await expect(
      svc.reopenApplications("u1", "pr1", { applyDeadline: future }),
    ).rejects.toMatchObject({ code: "PROJECT_INVALID_TRANSITION" });
  });

  it("rejects a deadline after shootStart", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(
        makeProjectRow({
          status: "PUBLISHED",
          shootStart: new Date(Date.now() + 24 * 60 * 60 * 1000),
        }),
      ),
    );

    await expect(
      svc.reopenApplications("u1", "pr1", { applyDeadline: future }),
    ).rejects.toMatchObject({
      code: "PROJECT_APPLY_DEADLINE_AFTER_SHOOT",
      status: 409,
    });
    expect(repo.reopenAutoClosedRoles).not.toHaveBeenCalled();
  });

  // B7 review, finding 1: the bulk reopen applies the owner check the
  // single-role reopen applies, so it cannot bring back a KID role while
  // the project's owner is not verified now.
  describe("UX phase B7: a KID role among the auto-closed roles", () => {
    const autoClosed = (overrides: Partial<Role>) =>
      makeRoleRow({
        closedAt: new Date("2026-11-01T10:00:00Z"),
        autoClosedAt: new Date("2026-11-01T10:00:00Z"),
        ...overrides,
      } as Partial<Role>);
    const kid = autoClosed({ ageGroup: "KID", ageMin: 8, ageMax: 12 });
    const VERIFIED = {
      id: "p1",
      userId: "u1",
      verified: true,
      verificationExpiresAt: null,
    };
    const LAPSED = {
      ...VERIFIED,
      verificationExpiresAt: new Date("2026-01-01T00:00:00Z"),
    };
    function reopenWith(
      profile: Partial<ProducerProfile>,
      roles: Role[],
      guardianMinors: boolean,
    ) {
      const made = makeService(profile, guardianMinors);
      const project = withRoles(makeProjectRow({ status: "PUBLISHED" }), roles);
      made.repo.findById.mockResolvedValue(project);
      made.repo.reopenAutoClosedRoles.mockResolvedValue({
        reopened: roles.length,
        project,
      });
      return made;
    }

    it("switch on: an owner not verified now gets 403 PRODUCER_NOT_VERIFIED and nothing reopens", async () => {
      for (const profile of [{ ...VERIFIED, verified: false }, LAPSED]) {
        const { svc, repo } = reopenWith(profile, [autoClosed({}), kid], true);
        await expect(
          svc.reopenApplications("u1", "pr1", { applyDeadline: future }),
        ).rejects.toMatchObject({
          code: "PRODUCER_NOT_VERIFIED",
          status: 403,
          title: "Verify your account to cast guardian-managed minors",
        });
        expect(repo.reopenAutoClosedRoles).not.toHaveBeenCalled();
      }
    });

    it("switch on: a team member is told it is the owner's badge", async () => {
      const made = makeService({ ...VERIFIED, id: "p9", userId: "u1" }, true);
      made.team.members["pr1:u1"] = "EDITOR";
      const project = withRoles(
        makeProjectRow({ status: "PUBLISHED", producerId: "p2" }),
        [kid],
      );
      made.repo.findById.mockResolvedValue(project);
      made.producers.findById.mockResolvedValue({
        id: "p2",
        userId: "u2",
        verified: false,
        verificationExpiresAt: null,
      });
      await expect(
        made.svc.reopenApplications("u1", "pr1", { applyDeadline: future }),
      ).rejects.toMatchObject({
        code: "PRODUCER_NOT_VERIFIED",
        title:
          "The project owner's account must be verified to cast guardian-managed minors",
      });
      expect(made.producers.findById).toHaveBeenCalledWith("p2");
      expect(made.repo.reopenAutoClosedRoles).not.toHaveBeenCalled();
    });

    it("switch on: a verified owner reopens them", async () => {
      const { svc, repo } = reopenWith(VERIFIED, [kid], true);
      await svc.reopenApplications("u1", "pr1", { applyDeadline: future });
      expect(repo.reopenAutoClosedRoles).toHaveBeenCalled();
    });

    it("switch on: a KID role closed by hand, or a legacy KID role, needs no badge", async () => {
      const unverified = { ...VERIFIED, verified: false };
      const byHand = makeRoleRow({
        closedAt: new Date("2026-11-01T10:00:00Z"),
        autoClosedAt: null,
        ageGroup: "KID",
        ageMin: 8,
        ageMax: 12,
      } as Partial<Role>);
      const legacy = autoClosed({ ageGroup: "KID", ageMin: 20, ageMax: 30 });
      const { svc, repo } = reopenWith(unverified, [byHand, legacy], true);
      await svc.reopenApplications("u1", "pr1", { applyDeadline: future });
      expect(repo.reopenAutoClosedRoles).toHaveBeenCalled();
    });

    it("switch off: the badge is not read; the answer is today's", async () => {
      const { svc, repo, producers } = reopenWith(
        { ...VERIFIED, verified: false },
        [kid],
        false,
      );
      await svc.reopenApplications("u1", "pr1", { applyDeadline: future });
      expect(repo.reopenAutoClosedRoles).toHaveBeenCalled();
      expect(producers.findById).not.toHaveBeenCalled();
    });
  });

  it("refuses when nothing was auto-closed", async () => {
    // Silently succeeding would tell the producer their casting call is
    // live again when nothing changed. It also protects roles the producer
    // closed deliberately — those carry closedAt with autoClosedAt null and
    // the repo query never matches them.
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: "PUBLISHED" })),
    );
    repo.reopenAutoClosedRoles.mockResolvedValue({
      reopened: 0,
      project: withRoles(makeProjectRow({ status: "PUBLISHED" })),
    });

    await expect(
      svc.reopenApplications("u1", "pr1", { applyDeadline: future }),
    ).rejects.toMatchObject({ code: "PROJECT_NOTHING_TO_REOPEN" });
  });
});

// =============================================================================
// Production round 4 (G) — required project dates. The apply deadline is a
// Cairo calendar day: required at submit, PAST when its day is before today,
// AFTER_SHOOT when its day is after the shoot-start day. Same day is allowed
// both ways. All three are 409, like PROJECT_SHOOT_DATES_REQUIRED.
// =============================================================================

describe("ProjectService — apply deadline rules (round 4, G)", () => {
  const verified = { id: "p1", userId: "u1", verified: true };
  // 12:00 on 2026-07-15 in Cairo (UTC+3).
  const NOW = new Date("2026-07-15T09:00:00.000Z");
  const day = (d: string): Date => new Date(`${d}T00:00:00.000Z`);
  const iso = (d: string): string => day(d).toISOString();
  const SHOOT = day("2026-08-01");

  beforeEach(() => jest.useFakeTimers({ now: NOW }));
  afterEach(() => jest.useRealTimers());

  function submittable(overrides: Partial<Project>) {
    return withRoles(makeProjectRow({ shootStart: SHOOT, ...overrides }), [
      makeRoleRow(),
    ]);
  }

  describe("submit", () => {
    it.each([
      ["missing", null, "PROJECT_APPLY_DEADLINE_REQUIRED"],
      ["on a past day", day("2026-07-14"), "PROJECT_APPLY_DEADLINE_PAST"],
      [
        "after the shoot-start day",
        day("2026-08-02"),
        "PROJECT_APPLY_DEADLINE_AFTER_SHOOT",
      ],
    ])("refuses a deadline %s (409)", async (_label, applyDeadline, code) => {
      const { svc, repo } = makeService(verified);
      repo.findById.mockResolvedValue(submittable({ applyDeadline }));

      await expect(svc.submit("u1", "pr1", {})).rejects.toMatchObject({
        code,
        status: 409,
      });
      expect(repo.submit).not.toHaveBeenCalled();
    });

    it.each([
      ["today", day("2026-07-15")],
      [
        "on the shoot-start day, late in the Cairo day",
        new Date("2026-08-01T20:00:00Z"),
      ],
    ])("accepts a deadline %s", async (_label, applyDeadline) => {
      const { svc, repo } = makeService(verified);
      repo.findById.mockResolvedValue(submittable({ applyDeadline }));
      repo.submit.mockResolvedValue(
        withRoles(makeProjectRow({ status: "PENDING_REVIEW" })),
      );

      await svc.submit("u1", "pr1", {});

      expect(repo.submit).toHaveBeenCalledWith(
        "pr1",
        expect.objectContaining({ status: "PENDING_REVIEW" }),
        { userId: "u1", items: [] },
        { unarchivedOnly: false },
      );
    });
  });

  describe("create", () => {
    it("opens a draft without a deadline", async () => {
      const { svc, repo } = makeService();
      repo.create.mockResolvedValue(withRoles(makeProjectRow()));

      await svc.createForUser("u1", validInput);

      expect(repo.create).toHaveBeenCalledWith(
        expect.objectContaining({ applyDeadline: null }),
      );
    });

    it.each([
      [
        "on a past day",
        { applyDeadline: iso("2026-07-14") },
        "PROJECT_APPLY_DEADLINE_PAST",
      ],
      [
        "after the shoot-start day",
        {
          shootStart: iso("2026-08-01"),
          applyDeadline: iso("2026-08-02"),
        },
        "PROJECT_APPLY_DEADLINE_AFTER_SHOOT",
      ],
      [
        "after the first listed day of a DAYS shoot",
        {
          shootMode: "DAYS" as const,
          shootDays: ["2026-08-01", "2026-08-10"],
          applyDeadline: iso("2026-08-05"),
        },
        "PROJECT_APPLY_DEADLINE_AFTER_SHOOT",
      ],
    ])("refuses a deadline %s", async (_label, dates, code) => {
      const { svc, repo } = makeService();

      await expect(
        svc.createForUser("u1", { ...validInput, ...dates }),
      ).rejects.toMatchObject({ code, status: 409 });
      expect(repo.create).not.toHaveBeenCalled();
    });

    it("accepts a deadline of today and one on the shoot-start day", async () => {
      const { svc, repo } = makeService();
      repo.create.mockResolvedValue(withRoles(makeProjectRow()));

      await svc.createForUser("u1", {
        ...validInput,
        applyDeadline: iso("2026-07-15"),
      });
      await svc.createForUser("u1", {
        ...validInput,
        shootStart: iso("2026-08-01"),
        applyDeadline: "2026-08-01T20:00:00.000Z",
      });

      expect(repo.create).toHaveBeenCalledTimes(2);
    });
  });

  describe("update", () => {
    function live(overrides: Partial<Project> = {}) {
      return withRoles(
        makeProjectRow({
          status: "PUBLISHED",
          shootStart: SHOOT,
          ...overrides,
        }),
      );
    }

    it.each([
      ["past", day("2026-06-01")],
      ["missing", null],
    ])(
      "still edits a live project whose legacy deadline is %s when the dates are left alone",
      async (_label, applyDeadline) => {
        const { svc, repo } = makeService();
        repo.findById.mockResolvedValue(live({ applyDeadline }));
        repo.update.mockResolvedValue(live({ status: "PENDING_REVIEW" }));

        await svc.update("u1", "pr1", {
          title: "A new title",
          addressLine: "12 Nile St",
        });

        expect(repo.update).toHaveBeenCalledWith(
          "pr1",
          expect.objectContaining({ title: "A new title" }),
          GUARDED_WRITE,
        );
      },
    );

    it("lets a client re-send the stored (past) deadline, even re-encoded", async () => {
      // The logistics screen sends every date back; the same Cairo day as
      // Cairo midnight is not a change.
      const { svc, repo } = makeService();
      repo.findById.mockResolvedValue(
        live({ applyDeadline: day("2026-06-01") }),
      );
      repo.update.mockResolvedValue(live());

      await svc.update("u1", "pr1", {
        applyDeadline: "2026-05-31T21:00:00.000Z",
        shootStart: SHOOT.toISOString(),
        addressLine: "12 Nile St",
      });

      expect(repo.update).toHaveBeenCalled();
    });

    it("refuses clearing a live project's deadline", async () => {
      const { svc, repo } = makeService();
      repo.findById.mockResolvedValue(
        live({ applyDeadline: day("2026-07-20") }),
      );

      await expect(
        svc.update("u1", "pr1", { applyDeadline: null }),
      ).rejects.toMatchObject({
        code: "PROJECT_APPLY_DEADLINE_REQUIRED",
        status: 409,
      });
      expect(repo.update).not.toHaveBeenCalled();
    });

    it("lets a draft clear its deadline", async () => {
      const { svc, repo } = makeService();
      repo.findById.mockResolvedValue(
        withRoles(makeProjectRow({ applyDeadline: day("2026-07-20") })),
      );
      repo.update.mockResolvedValue(withRoles(makeProjectRow()));

      await svc.update("u1", "pr1", { applyDeadline: null });

      expect(repo.update).toHaveBeenCalledWith(
        "pr1",
        { applyDeadline: null },
        GUARDED_WRITE,
      );
    });

    it("moves a live deadline to today without re-review", async () => {
      const { svc, repo } = makeService();
      repo.findById.mockResolvedValue(
        live({ applyDeadline: day("2026-07-20") }),
      );
      repo.update.mockResolvedValue(live());

      await svc.update("u1", "pr1", { applyDeadline: iso("2026-07-15") });

      const patch = repo.update.mock.calls[0][1];
      expect(patch.applyDeadline).toEqual(day("2026-07-15"));
      expect(patch.status).toBeUndefined();
    });

    it("refuses moving a live shoot start before its deadline", async () => {
      const { svc, repo } = makeService();
      repo.findById.mockResolvedValue(
        live({ applyDeadline: day("2026-07-25") }),
      );

      await expect(
        svc.update("u1", "pr1", { shootStart: iso("2026-07-20") }),
      ).rejects.toMatchObject({ code: "PROJECT_APPLY_DEADLINE_AFTER_SHOOT" });
      expect(repo.update).not.toHaveBeenCalled();
    });

    it("moves the shoot of a call whose deadline already passed", async () => {
      const { svc, repo } = makeService();
      repo.findById.mockResolvedValue(
        live({ applyDeadline: day("2026-07-01") }),
      );
      repo.update.mockResolvedValue(live());

      await svc.update("u1", "pr1", { shootStart: iso("2026-08-08") });

      expect(repo.update).toHaveBeenCalled();
    });

    it("accepts a deadline on the same Cairo day as the shoot start, later in the day", async () => {
      // The old instant comparison refused this pair.
      const { svc, repo } = makeService();
      repo.findById.mockResolvedValue(
        withRoles(makeProjectRow({ shootStart: SHOOT })),
      );
      repo.update.mockResolvedValue(withRoles(makeProjectRow()));

      await svc.update("u1", "pr1", {
        applyDeadline: "2026-08-01T20:00:00.000Z",
      });

      expect(repo.update).toHaveBeenCalled();
    });
  });
});

// =============================================================================
// ON-SET Phase 8 (D2) — shoot dates required at submit, not at create.
// =============================================================================

describe("ProjectService — shoot dates at submit", () => {
  const verified = { id: "p1", userId: "u1", verified: true };

  it("rejects a submit with no shoot start date", async () => {
    // The T-2 reminder and the shoot-day notification both key off this
    // field. A published project without one is invisible to them.
    const { svc, repo } = makeService(verified);
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ shootStart: null }), [makeRoleRow()]),
    );

    await expect(svc.submit("u1", "pr1", {})).rejects.toMatchObject({
      code: "PROJECT_SHOOT_DATES_REQUIRED",
    });
    expect(repo.submit).not.toHaveBeenCalled();
  });

  it("accepts a submit with a start but no end — a one-day shoot", async () => {
    const { svc, repo } = makeService(verified);
    repo.findById.mockResolvedValue(
      withRoles(
        makeProjectRow({
          shootStart: FUTURE_SHOOT,
          shootEnd: null,
          applyDeadline: FUTURE_DEADLINE,
        }),
        [makeRoleRow()],
      ),
    );
    repo.submit.mockResolvedValue(
      withRoles(makeProjectRow({ status: "PENDING_REVIEW" })),
    );

    await svc.submit("u1", "pr1", {});

    expect(repo.submit).toHaveBeenCalled();
  });

  it("still lets a DRAFT be created and patched without dates", async () => {
    // The whole point of checking at submit: a producer scaffolds a project
    // before they know the schedule, and fighting them on every intermediate
    // save would push them to invent a date.
    const { svc, repo } = makeService(verified);
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ shootStart: null })),
    );
    repo.update.mockResolvedValue(withRoles(makeProjectRow()));

    await svc.update("u1", "pr1", { title: "Renamed" });

    expect(repo.update).toHaveBeenCalledWith(
      "pr1",
      { title: "Renamed" },
      GUARDED_WRITE,
    );
  });

  it("reports the missing dates before validating the deadline", async () => {
    // With neither present, the shoot date is the more fundamental gap — a
    // deadline cannot be judged against a schedule that does not exist yet.
    const { svc, repo } = makeService(verified);
    repo.findById.mockResolvedValue(
      withRoles(
        makeProjectRow({
          shootStart: null,
          applyDeadline: new Date("2020-01-01T00:00:00Z"),
        }),
        [makeRoleRow()],
      ),
    );

    await expect(svc.submit("u1", "pr1", {})).rejects.toMatchObject({
      code: "PROJECT_SHOOT_DATES_REQUIRED",
    });
  });
});

// =============================================================================
// Production round 2 (decision 14) — role height and weight ranges.
// =============================================================================

describe("ProjectService — role height and weight", () => {
  it("writes the ranges on add and reads them back", async () => {
    const { svc, repo, roleRepo } = makeService();
    repo.findById.mockResolvedValue(withRoles(makeProjectRow()));
    roleRepo.create.mockResolvedValue(
      makeRoleRow({ heightMinCm: 170, heightMaxCm: 185, weightMaxKg: 80 }),
    );

    const view = await svc.addRole("u1", "pr1", {
      ...validAddRoleInput,
      heightMinCm: 170,
      heightMaxCm: 185,
      weightMaxKg: 80,
    });

    expect(roleRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        heightMinCm: 170,
        heightMaxCm: 185,
        weightMinKg: null,
        weightMaxKg: 80,
      }),
      {},
    );
    expect(view).toMatchObject({
      heightMinCm: 170,
      heightMaxCm: 185,
      weightMinKg: null,
      weightMaxKg: 80,
    });
  });

  it("stores null for a role that asks for no look", async () => {
    const { svc, repo, roleRepo } = makeService();
    repo.findById.mockResolvedValue(withRoles(makeProjectRow()));
    roleRepo.create.mockResolvedValue(makeRoleRow());

    const view = await svc.addRole("u1", "pr1", validAddRoleInput);

    expect(roleRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        heightMinCm: null,
        heightMaxCm: null,
        weightMinKg: null,
        weightMaxKg: null,
      }),
      {},
    );
    expect(view.heightMinCm).toBeNull();
  });

  it("patches and clears a side", async () => {
    const { svc, roleRepo } = makeService();
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow({ heightMinCm: 170, heightMaxCm: 185 }),
      project: makeProjectRow(),
    });
    roleRepo.update.mockResolvedValue(makeRoleRow({ heightMaxCm: 185 }));

    await svc.updateRole("u1", "r1", { heightMinCm: null, weightMinKg: 50 });

    expect(roleRepo.update).toHaveBeenCalledWith("r1", {
      heightMinCm: null,
      weightMinKg: 50,
    });
  });

  it.each([
    ["height", { heightMinCm: 190 }, { heightMaxCm: 180 }],
    ["weight", { weightMaxKg: 50 }, { weightMinKg: 60 }],
  ])(
    "refuses a %s range inverted across the stored row and the patch",
    async (_label, patch, stored) => {
      const { svc, roleRepo } = makeService();
      roleRepo.findByIdWithProject.mockResolvedValue({
        ...makeRoleRow(stored),
        project: makeProjectRow(),
      });

      await expect(svc.updateRole("u1", "r1", patch)).rejects.toBeInstanceOf(
        RoleNotEditableError,
      );
      expect(roleRepo.update).not.toHaveBeenCalled();
    },
  );
});

// =============================================================================
// Production round 2 (decision 6) — the location is optional until submit.
// =============================================================================

describe("ProjectService — location at submit", () => {
  const verified = { id: "p1", userId: "u1", verified: true };

  it.each([
    ["no city", { city: null }],
    ["no governorate", { governorate: null }],
    ["no location at all", { city: null, governorate: null }],
  ])("rejects a submit with %s", async (_label, location) => {
    // Every talent-facing read prints where the shoot is, and discovery,
    // match scoring and saved-search alerts filter on the governorate. A
    // casting call reaches none of them without passing this gate.
    const { svc, repo } = makeService(verified);
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ shootStart: FUTURE_SHOOT, ...location }), [
        makeRoleRow(),
      ]),
    );

    await expect(svc.submit("u1", "pr1", {})).rejects.toMatchObject({
      code: "PROJECT_LOCATION_REQUIRED",
      status: 409,
    });
    expect(repo.submit).not.toHaveBeenCalled();
  });

  it("submits once both are set", async () => {
    const { svc, repo } = makeService(verified);
    repo.findById.mockResolvedValue(
      withRoles(
        makeProjectRow({
          shootStart: FUTURE_SHOOT,
          applyDeadline: FUTURE_DEADLINE,
        }),
        [makeRoleRow()],
      ),
    );
    repo.submit.mockResolvedValue(
      withRoles(makeProjectRow({ status: "PENDING_REVIEW" })),
    );

    await svc.submit("u1", "pr1", {});

    expect(repo.submit).toHaveBeenCalledWith(
      "pr1",
      expect.objectContaining({ status: "PENDING_REVIEW" }),
      { userId: "u1", items: [] },
      { unarchivedOnly: false },
    );
  });

  it("opens a draft with no location and reads it back as null", async () => {
    const { svc, repo } = makeService();
    repo.create.mockResolvedValue(
      withRoles(makeProjectRow({ city: null, governorate: null })),
    );
    const {
      city: _city,
      governorate: _governorate,
      ...noLocation
    } = validInput;

    const view = await svc.createForUser("u1", noLocation);

    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({ city: null, governorate: null }),
    );
    expect(view.city).toBeNull();
    expect(view.governorate).toBeNull();
  });

  it("checks a city patched onto a draft with no governorate against the taxonomy only", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ city: null, governorate: null })),
    );
    repo.update.mockResolvedValue(withRoles(makeProjectRow()));

    await svc.update("u1", "pr1", { city: "Sheikh Zayed" });

    expect(repo.update).toHaveBeenCalledWith(
      "pr1",
      { city: "Sheikh Zayed" },
      GUARDED_WRITE,
    );
  });

  it("refuses a governorate patched under a stored city it does not contain", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ city: "Maadi", governorate: null })),
    );

    await expect(
      svc.update("u1", "pr1", { governorate: "Giza" }),
    ).rejects.toMatchObject({ code: "PROJECT_CITY_INVALID", status: 400 });
  });
});

// =============================================================================
// ON-SET Phase 9 — close.
//
// The load-bearing assertion in this block is the one that does NOT happen:
// a project with an ACCEPTED booking must come back refused with the
// repository never touched. "Close" is a producer tidying a dashboard, and
// no dashboard action may cancel a day a talent has already cleared.
// =============================================================================

function makeBlocker(overrides: Record<string, unknown> = {}) {
  return {
    id: "bk1",
    status: "ACCEPTED" as const,
    role: { id: "r1", title: "بطل أول" },
    talent: { id: "t1", displayName: "Nour" },
    ...overrides,
  };
}

describe("ProjectService.close", () => {
  it("closes a published project with no live bookings", async () => {
    const { svc, repo } = makeService();
    const closed = withRoles(
      makeProjectRow({
        status: "CLOSED",
        closedAt: new Date("2026-08-07T10:00:00Z"),
      }),
    );
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: "PUBLISHED" })),
    );
    repo.findLiveBookings.mockResolvedValue([]);
    repo.closeProject.mockResolvedValue({
      raced: false,
      project: closed,
      rolesClosed: 2,
    });

    const view = await svc.close("u1", "pr1");

    expect(view.status).toBe("CLOSED");
    expect(view.closedAt).toBe("2026-08-07T10:00:00.000Z");
    expect(repo.closeProject).toHaveBeenCalledWith("pr1", expect.any(Date), [
      "ISSUED",
      "ACCEPTED",
    ]);
  });

  it("refuses to close over an ACCEPTED booking and writes nothing", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: "PUBLISHED" })),
    );
    repo.findLiveBookings.mockResolvedValue([makeBlocker()]);

    await expect(svc.close("u1", "pr1")).rejects.toMatchObject({
      code: "PROJECT_HAS_LIVE_BOOKINGS",
    });
    expect(repo.closeProject).not.toHaveBeenCalled();
  });

  it("refuses over an ISSUED offer too — an outstanding offer still binds", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: "PUBLISHED" })),
    );
    repo.findLiveBookings.mockResolvedValue([
      makeBlocker({ id: "bk2", status: "ISSUED" }),
    ]);

    await expect(svc.close("u1", "pr1")).rejects.toMatchObject({
      code: "PROJECT_HAS_LIVE_BOOKINGS",
    });
    expect(repo.closeProject).not.toHaveBeenCalled();
  });

  it("names the blocking bookings so the producer knows what to deal with", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: "PUBLISHED" })),
    );
    repo.findLiveBookings.mockResolvedValue([
      makeBlocker(),
      makeBlocker({
        id: "bk2",
        status: "ISSUED",
        talent: { id: "t2", displayName: "Omar" },
      }),
    ]);

    await expect(svc.close("u1", "pr1")).rejects.toMatchObject({
      params: {
        liveBookingCount: 2,
        blockers: [
          { bookingId: "bk1", status: "ACCEPTED", talentDisplayName: "Nour" },
          { bookingId: "bk2", status: "ISSUED", talentDisplayName: "Omar" },
        ],
      },
    });
  });

  it("caps the named blockers but keeps the true total", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: "PUBLISHED" })),
    );
    repo.findLiveBookings.mockResolvedValue(
      Array.from({ length: 9 }, (_, i) => makeBlocker({ id: `bk${i}` })),
    );

    await expect(svc.close("u1", "pr1")).rejects.toMatchObject({
      params: { liveBookingCount: 9 },
    });
    // A wall of nine names is not a to-do list; the count carries the total.
    const err = await svc
      .close("u1", "pr1")
      .then(() => null)
      .catch((e: ProjectHasLiveBookingsError) => e);
    expect(err?.params.blockers).toHaveLength(5);
  });

  it("refuses when a booking is issued between the check and the transaction", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: "PUBLISHED" })),
    );
    // Clear on the first look, occupied by the time the transaction runs.
    repo.findLiveBookings
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([makeBlocker({ status: "ISSUED" })]);
    repo.closeProject.mockResolvedValue({ raced: true, liveBookingCount: 1 });

    await expect(svc.close("u1", "pr1")).rejects.toMatchObject({
      code: "PROJECT_HAS_LIVE_BOOKINGS",
      params: { liveBookingCount: 1 },
    });
  });

  // UX phase B3b: CLOSED left this list (a repeated finish answers 200).
  it.each(["DRAFT", "PENDING_REVIEW", "REJECTED"] as const)(
    "refuses to close a %s project",
    async (status) => {
      const { svc, repo } = makeService();
      repo.findById.mockResolvedValue(withRoles(makeProjectRow({ status })));

      await expect(svc.close("u1", "pr1")).rejects.toMatchObject({
        code: "PROJECT_INVALID_TRANSITION",
      });
      expect(repo.findLiveBookings).not.toHaveBeenCalled();
    },
  );

  it("404s for a non-owner rather than leaking that the project exists", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(
        makeProjectRow({ status: "PUBLISHED", producerId: "someone-else" }),
      ),
    );

    await expect(svc.close("u1", "pr1")).rejects.toBeInstanceOf(NotFoundError);
  });

  // --- UX phase B3b (Finish) ------------------------------------------------
  it("answers a CLOSED project with 200 unchanged, writing nothing", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(
        makeProjectRow({
          status: "CLOSED",
          closedAt: new Date("2026-08-07T10:00:00Z"),
        }),
      ),
    );

    const view = await svc.close("u1", "pr1");

    expect(view).toMatchObject({
      status: "CLOSED",
      closedAt: "2026-08-07T10:00:00.000Z",
    });
    expect(repo.findLiveBookings).not.toHaveBeenCalled();
    expect(repo.closeProject).not.toHaveBeenCalled();
  });

  it.each([
    ["an archived draft", "DRAFT", new Date("2026-08-01T10:00:00Z")],
    ["a draft once live (a rejected live edit, edited)", "DRAFT", null],
    ["a rejected live edit", "REJECTED", null],
  ] as const)(
    "closes %s like a published project",
    async (_, status, archivedAt) => {
      const { svc, repo } = makeService();
      repo.findById.mockResolvedValue(
        withRoles(
          makeProjectRow({
            status,
            archivedAt,
            firstPublishedAt: new Date("2026-07-01T10:00:00Z"),
          }),
        ),
      );
      repo.findLiveBookings.mockResolvedValue([]);
      repo.closeProject.mockResolvedValue({
        raced: false,
        project: withRoles(makeProjectRow({ status: "CLOSED" })),
        rolesClosed: 1,
      });

      const view = await svc.close("u1", "pr1");

      expect(view).toMatchObject({ status: "CLOSED", archivedAt: null });
      expect(repo.closeProject).toHaveBeenCalled();
    },
  );

  it.each(["DRAFT", "REJECTED"] as const)(
    "still refuses a %s project that was never live",
    async (status) => {
      const { svc, repo } = makeService();
      repo.findById.mockResolvedValue(
        withRoles(makeProjectRow({ status, firstPublishedAt: null })),
      );
      await expect(svc.close("u1", "pr1")).rejects.toMatchObject({
        code: "PROJECT_INVALID_TRANSITION",
      });
      expect(repo.closeProject).not.toHaveBeenCalled();
    },
  );

  it("answers 200 when a concurrent close got there first", async () => {
    const { svc, repo } = makeService();
    repo.findById
      .mockResolvedValueOnce(withRoles(makeProjectRow({ status: "PUBLISHED" })))
      .mockResolvedValueOnce(withRoles(makeProjectRow({ status: "CLOSED" })));
    repo.findLiveBookings.mockResolvedValue([]);
    repo.closeProject.mockResolvedValue({ raced: false, stale: true });

    await expect(svc.close("u1", "pr1")).resolves.toMatchObject({
      status: "CLOSED",
    });
  });

  it("answers 409 when a live edit sent the project to review first", async () => {
    const { svc, repo } = makeService();
    repo.findById
      .mockResolvedValueOnce(withRoles(makeProjectRow({ status: "PUBLISHED" })))
      .mockResolvedValueOnce(
        withRoles(makeProjectRow({ status: "PENDING_REVIEW" })),
      );
    repo.findLiveBookings.mockResolvedValue([]);
    repo.closeProject.mockResolvedValue({ raced: false, stale: true });

    await expect(svc.close("u1", "pr1")).rejects.toMatchObject({
      code: "PROJECT_INVALID_TRANSITION",
    });
  });
});

// =============================================================================
// UX phase B3b — archive a live project back to drafts.
// =============================================================================

describe("ProjectService.archive", () => {
  const archivedAt = new Date("2026-08-07T10:00:00Z");
  const archivedRow = () =>
    withRoles(makeProjectRow({ status: "DRAFT", archivedAt }));

  it("archives a published project with no live bookings", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: "PUBLISHED", rolesFrozen: true })),
    );
    repo.findLiveBookings.mockResolvedValue([]);
    repo.archiveProject.mockResolvedValue({
      outcome: "ARCHIVED",
      project: archivedRow(),
    });

    const view = await svc.archive("u1", "pr1");

    expect(view).toMatchObject({
      status: "DRAFT",
      rolesFrozen: false,
      archivedAt: "2026-08-07T10:00:00.000Z",
    });
    expect(repo.archiveProject).toHaveBeenCalledWith("pr1", expect.any(Date), [
      "ISSUED",
      "ACCEPTED",
    ]);
  });

  it("refuses over an ISSUED or ACCEPTED booking, naming them, and writes nothing", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: "PUBLISHED" })),
    );
    repo.findLiveBookings.mockResolvedValue([
      makeBlocker(),
      makeBlocker({ id: "bk2", status: "ISSUED" }),
    ]);

    await expect(svc.archive("u1", "pr1")).rejects.toMatchObject({
      code: "PROJECT_HAS_LIVE_BOOKINGS",
      params: {
        liveBookingCount: 2,
        blockers: [{ bookingId: "bk1" }, { bookingId: "bk2" }],
      },
    });
    expect(repo.archiveProject).not.toHaveBeenCalled();
  });

  it("refuses when a booking lands between the check and the transaction", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: "PUBLISHED" })),
    );
    repo.findLiveBookings
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([makeBlocker({ status: "ISSUED" })]);
    repo.archiveProject.mockResolvedValue({ outcome: "LIVE_BOOKINGS" });

    await expect(svc.archive("u1", "pr1")).rejects.toMatchObject({
      code: "PROJECT_HAS_LIVE_BOOKINGS",
      params: { liveBookingCount: 1 },
    });
  });

  it("answers an archived draft with 200 unchanged, writing nothing", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(archivedRow());

    await expect(svc.archive("u1", "pr1")).resolves.toMatchObject({
      status: "DRAFT",
      archivedAt: "2026-08-07T10:00:00.000Z",
    });
    expect(repo.findLiveBookings).not.toHaveBeenCalled();
    expect(repo.archiveProject).not.toHaveBeenCalled();
  });

  it.each(["DRAFT", "PENDING_REVIEW", "REJECTED", "CLOSED"] as const)(
    "refuses to archive a %s project",
    async (status) => {
      const { svc, repo } = makeService();
      repo.findById.mockResolvedValue(withRoles(makeProjectRow({ status })));

      await expect(svc.archive("u1", "pr1")).rejects.toMatchObject({
        code: "PROJECT_INVALID_TRANSITION",
      });
      expect(repo.archiveProject).not.toHaveBeenCalled();
    },
  );

  it("answers 200 when a concurrent archive got there first", async () => {
    const { svc, repo } = makeService();
    repo.findById
      .mockResolvedValueOnce(withRoles(makeProjectRow({ status: "PUBLISHED" })))
      .mockResolvedValueOnce(archivedRow());
    repo.findLiveBookings.mockResolvedValue([]);
    repo.archiveProject.mockResolvedValue({ outcome: "STALE" });

    await expect(svc.archive("u1", "pr1")).resolves.toMatchObject({
      status: "DRAFT",
      archivedAt: "2026-08-07T10:00:00.000Z",
    });
  });

  it.each(["CLOSED", "PENDING_REVIEW"] as const)(
    "answers 409 when the project became %s first",
    async (status) => {
      const { svc, repo } = makeService();
      repo.findById
        .mockResolvedValueOnce(
          withRoles(makeProjectRow({ status: "PUBLISHED" })),
        )
        .mockResolvedValueOnce(withRoles(makeProjectRow({ status })));
      repo.findLiveBookings.mockResolvedValue([]);
      repo.archiveProject.mockResolvedValue({ outcome: "STALE" });

      await expect(svc.archive("u1", "pr1")).rejects.toMatchObject({
        code: "PROJECT_INVALID_TRANSITION",
      });
    },
  );

  it("404s for another producer's project", async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(
        makeProjectRow({ status: "PUBLISHED", producerId: "someone-else" }),
      ),
    );

    await expect(svc.archive("u1", "pr1")).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(repo.archiveProject).not.toHaveBeenCalled();
  });
});

// =============================================================================
// ON-SET Phase 9 — dashboard stats + mark-seen.
// =============================================================================

describe("ProjectService.statsForProject", () => {
  const stats = {
    projectId: "pr1",
    submitted: 4,
    shortlisted: 2,
    booked: 1,
    rejected: 5,
    newCount: 3,
    roles: [
      {
        roleId: "r1",
        title: "بطل أول",
        submitted: 4,
        shortlisted: 2,
        booked: 1,
        rejected: 5,
        newCount: 3,
        withTape: 0 as const,
      },
    ],
  };

  it("returns the aggregate for a project the caller owns", async () => {
    const { svc, repo } = makeService();
    repo.statsForProducer.mockResolvedValue([stats]);

    await expect(svc.statsForProject("u1", "pr1")).resolves.toEqual(stats);
    expect(repo.statsForProducer).toHaveBeenCalledWith(
      "p1",
      ["SUBMITTED", "SHORTLISTED"],
      ["pr1"],
    );
  });

  it("404s on a project the caller does not own, without running the aggregate", async () => {
    const { svc, repo, team } = makeService();
    team.projects.pr1 = { producerId: "p2", userId: "u2" };

    await expect(svc.statsForProject("u1", "pr1")).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(repo.statsForProducer).not.toHaveBeenCalled();
  });

  it("counts a member's project under its owner (UX phase B6)", async () => {
    const { svc, repo, team } = makeService();
    team.projects.pr1 = { producerId: "p2", userId: "u2" };
    team.members["pr1:u1"] = "VIEWER";
    repo.statsForProducer.mockResolvedValue([stats]);

    await expect(svc.statsForProject("u1", "pr1")).resolves.toEqual(stats);
    expect(repo.statsForProducer).toHaveBeenCalledWith(
      "p2",
      ["SUBMITTED", "SHORTLISTED"],
      ["pr1"],
    );
  });

  it("returns zeroes for a project with no roles yet", async () => {
    // The aggregate is keyed on roles, so a roleless project produces no
    // row at all. An empty dashboard must read as empty, not as broken.
    const { svc, repo } = makeService();
    repo.statsForProducer.mockResolvedValue([]);

    await expect(svc.statsForProject("u1", "pr1")).resolves.toEqual({
      projectId: "pr1",
      submitted: 0,
      shortlisted: 0,
      booked: 0,
      rejected: 0,
      newCount: 0,
      roles: [],
    });
  });

  it("requires a producer profile", async () => {
    const { svc } = makeService(null);

    await expect(svc.statsForProject("u1", "pr1")).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });
});

describe("ProjectService.statsForOwnProjects", () => {
  it("asks for every project, unscoped", async () => {
    const { svc, repo } = makeService();

    await svc.statsForOwnProjects("u1");

    expect(repo.statsForProducer).toHaveBeenCalledWith("p1", [
      "SUBMITTED",
      "SHORTLISTED",
    ]);
  });

  it("adds member projects, one aggregate per owner (UX phase B6)", async () => {
    const { svc, repo, team } = makeService();
    team.projects.pa = { producerId: "p2", userId: "u2" };
    team.projects.pb = { producerId: "p3", userId: "u3" };
    team.projects.pc = { producerId: "p2", userId: "u2" };
    team.members["pa:u1"] = "VIEWER";
    team.members["pb:u1"] = "EDITOR";
    team.members["pc:u1"] = "REVIEWER";
    repo.statsForProducer.mockImplementation(
      async (producerId: string, _live: unknown, ids?: string[]) =>
        (ids ?? ["own"]).map((projectId) => ({ projectId, producerId })),
    );

    const rows = await svc.statsForOwnProjects("u1");

    expect(rows.map((r) => r.projectId)).toEqual(["own", "pa", "pc", "pb"]);
    expect(repo.statsForProducer).toHaveBeenCalledWith(
      "p2",
      ["SUBMITTED", "SHORTLISTED"],
      ["pa", "pc"],
    );
    expect(repo.statsForProducer).toHaveBeenCalledWith(
      "p3",
      ["SUBMITTED", "SHORTLISTED"],
      ["pb"],
    );
  });
});

describe("ProjectService.markApplicationsSeen", () => {
  it("stamps every unseen application on the project", async () => {
    const { svc, repo } = makeService();
    repo.markApplicationsSeen.mockResolvedValue(7);

    await expect(svc.markApplicationsSeen("u1", "pr1", {})).resolves.toEqual({
      marked: 7,
    });
    expect(repo.markApplicationsSeen).toHaveBeenCalledWith(
      "p1",
      "pr1",
      expect.any(Date),
      undefined,
    );
  });

  it("scopes to one role when asked", async () => {
    const { svc, repo } = makeService();
    repo.markApplicationsSeen.mockResolvedValue(2);

    await svc.markApplicationsSeen("u1", "pr1", { roleId: "r1" });

    expect(repo.markApplicationsSeen).toHaveBeenCalledWith(
      "p1",
      "pr1",
      expect.any(Date),
      "r1",
    );
  });

  it("is idempotent — a repeat marks nothing", async () => {
    const { svc, repo } = makeService();
    repo.markApplicationsSeen.mockResolvedValue(0);

    await expect(svc.markApplicationsSeen("u1", "pr1", {})).resolves.toEqual({
      marked: 0,
    });
  });

  it("404s on a project the caller does not own, without writing", async () => {
    // A bulk write keyed on a client-supplied id — the one place an
    // ownership slip would let a producer stamp someone else's inbox read.
    const { svc, repo, team } = makeService();
    team.projects.pr1 = { producerId: "p2", userId: "u2" };

    await expect(
      svc.markApplicationsSeen("u1", "pr1", {}),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(repo.markApplicationsSeen).not.toHaveBeenCalled();
  });

  it("lets any team member stamp the shared seen flag, under the owner (UX phase B6)", async () => {
    const { svc, repo, team } = makeService();
    team.projects.pr1 = { producerId: "p2", userId: "u2" };
    team.members["pr1:u1"] = "VIEWER";

    await svc.markApplicationsSeen("u1", "pr1", {});

    expect(repo.markApplicationsSeen).toHaveBeenCalledWith(
      "p2",
      "pr1",
      expect.any(Date),
      undefined,
    );
  });
});

// UX phase B3a: a role's look and level criteria are stored key by key,
// read back as null when unset, and — like gender, age and the look ranges —
// send a live project back to review when they change.
describe("ProjectService — role criteria (UX phase B3a)", () => {
  const CRITERIA = {
    eyeColor: "BLACK",
    hairColor: "BALD",
    build: "ATHLETIC",
    clothingSize: "M",
    languageLevel: "بطلاقة",
    experienceLevel: "خبرة متوسطة",
    professionalLevel: "مؤهل",
    licenceLevel: "معايا رخصة",
    stuntLevel: "معتمد",
    accentLevel: "جاهز للأداء",
  } as const;

  it("writes every criterion on add and reads them back", async () => {
    const { svc, repo, roleRepo } = makeService();
    repo.findById.mockResolvedValue(withRoles(makeProjectRow()));
    roleRepo.create.mockResolvedValue(makeRoleRow({ ...CRITERIA }));

    const view = await svc.addRole("u1", "pr1", {
      ...validAddRoleInput,
      ...CRITERIA,
    });

    expect(roleRepo.create).toHaveBeenCalledWith(
      expect.objectContaining(CRITERIA),
      {},
    );
    expect(view).toMatchObject(CRITERIA);
  });

  it("writes no criterion a role leaves out, and reads them as null", async () => {
    const { svc, repo, roleRepo } = makeService();
    repo.findById.mockResolvedValue(withRoles(makeProjectRow()));
    roleRepo.create.mockResolvedValue(makeRoleRow());

    const view = await svc.addRole("u1", "pr1", validAddRoleInput);

    const data = roleRepo.create.mock.calls[0][0] as Record<string, unknown>;
    for (const key of Object.keys(CRITERIA)) {
      expect(data).not.toHaveProperty(key);
      expect(view[key as keyof typeof view]).toBeNull();
    }
  });

  it("patches and clears criteria key by key", async () => {
    const { svc, roleRepo } = makeService();
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow({ eyeColor: "BROWN", languageLevel: "متوسط" }),
      project: makeProjectRow(),
    });
    roleRepo.update.mockResolvedValue(makeRoleRow());

    await svc.updateRole("u1", "r1", {
      eyeColor: null,
      languageLevel: "لغة أم",
    });

    expect(roleRepo.update).toHaveBeenCalledWith("r1", {
      eyeColor: null,
      languageLevel: "لغة أم",
    });
  });

  it.each([
    ["a look criterion", { eyeColor: "BLACK" as const }],
    ["a level criterion", { licenceLevel: "معايا رخصة" }],
    ["a cleared criterion", { build: null }],
  ])(
    "sends a live project back to review when %s changes",
    async (_label, patch) => {
      const { svc, roleRepo } = makeService();
      roleRepo.findByIdWithProject.mockResolvedValue({
        ...makeRoleRow({
          requiredSkills: [],
          preferredSkills: [],
          build: "SLIM",
        }),
        project: makeProjectRow({ status: "PUBLISHED" }),
      });
      roleRepo.update.mockResolvedValue(makeRoleRow());
      await svc.updateRole("u1", "r1", patch);
      expect(roleRepo.update).toHaveBeenCalledWith("r1", expect.anything(), {
        sendProjectToReview: "pr1",
      });
    },
  );

  it("keeps a live project live when a patch re-sends the stored criteria", async () => {
    const { svc, roleRepo, repo } = makeService();
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow({
        requiredSkills: [],
        preferredSkills: [],
        eyeColor: "BLACK",
        stuntLevel: "معتمد",
      }),
      project: makeProjectRow({ status: "PUBLISHED" }),
    });
    roleRepo.update.mockResolvedValue(makeRoleRow());
    await svc.updateRole("u1", "r1", {
      eyeColor: "BLACK",
      stuntLevel: "معتمد",
    });
    expect(roleRepo.update).toHaveBeenCalledWith("r1", {
      eyeColor: "BLACK",
      stuntLevel: "معتمد",
    });
    expect(repo.update).not.toHaveBeenCalled();
  });

  // Shipped builds know MALE/FEMALE/OTHER on a role.
  it.each([
    ["OTHER", "OTHER"],
    ["NON_BINARY", "OTHER"],
    ["FEMALE", "FEMALE"],
  ])("gives a stored role gender %s as %s", async (stored, shown) => {
    const { svc, repo, roleRepo } = makeService();
    repo.findById.mockResolvedValue(withRoles(makeProjectRow()));
    roleRepo.create.mockResolvedValue(
      makeRoleRow({ gender: stored as Role["gender"] }),
    );
    const view = await svc.addRole("u1", "pr1", validAddRoleInput);
    expect(view.gender).toBe(shown);
  });
});
