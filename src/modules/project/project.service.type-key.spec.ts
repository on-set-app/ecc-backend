import type { Project } from "@prisma/client";

import {
  ErrorCodes,
  PROJECT_TYPE_TAXONOMY_SEED,
  type ProjectTypeTaxonomyView,
} from "@shared";

import { fakeProjectAccess } from "../../../test/helpers/project-access";
import type { ProducerRepository } from "../producer/producer.repository";
import type {
  ProjectTypeGroupTreeRow,
  ProjectTypeTaxonomyRepository,
} from "../project-type-taxonomy/project-type-taxonomy.repository";
import { ProjectTypeTaxonomyService } from "../project-type-taxonomy/project-type-taxonomy.service";
import { GuardianMinors } from "../guardian/guardian-minors";

import type { ProjectWithRoles } from "./project.mapper";
import type { ProjectRepository } from "./project.repository";
import { ProjectService } from "./project.service";
import type { RoleRepository } from "./role.repository";

// =============================================================================
// Round 4 set 3 (contract §3.3): a project's type key on create and update,
// with every legacy/new combination, against the real taxonomy service.
// =============================================================================

const T = new Date("2026-12-16T10:00:00.000Z");

/** The provisional list (SOCIAL archived) + finer TV keys + an archived group. */
const TAXONOMY: ProjectTypeTaxonomyView = {
  revision: 5,
  groups: [
    {
      ...PROJECT_TYPE_TAXONOMY_SEED.groups[0],
      types: [
        ...PROJECT_TYPE_TAXONOMY_SEED.groups[0].types.map((type) => ({
          ...type,
          archived: type.key === "SOCIAL",
        })),
        {
          id: "pt_talk",
          key: "TALK_SHOW",
          label: { ar: "توك شو", en: "Talk show" },
          archived: false,
          legacyType: "TV",
        },
        {
          id: "pt_series",
          key: "SERIES",
          label: { ar: "مسلسل", en: "Series" },
          archived: true,
          legacyType: "TV",
        },
      ],
    },
    {
      id: "ptg_old",
      slug: "old",
      name: { ar: "قديم", en: "Old" },
      archived: true,
      types: [
        {
          id: "pt_docu",
          key: "DOCU",
          label: { ar: "وثائقي", en: "Documentary" },
          archived: false,
          legacyType: "FILM",
        },
      ],
    },
  ],
};

function rowsFrom(view: ProjectTypeTaxonomyView): ProjectTypeGroupTreeRow[] {
  return view.groups.map((group, groupPosition) => ({
    id: group.id,
    slug: group.slug,
    nameAr: group.name.ar,
    nameEn: group.name.en,
    position: groupPosition,
    archivedAt: group.archived ? T : null,
    createdAt: T,
    updatedAt: T,
    types: group.types.map((type, position) => ({
      id: type.id,
      key: type.key,
      labelAr: type.label.ar,
      labelEn: type.label.en,
      legacyType: type.legacyType,
      groupId: group.id,
      position,
      archivedAt: type.archived ? T : null,
      createdAt: T,
      updatedAt: T,
    })),
  }));
}

function project(overrides: Partial<Project> = {}): ProjectWithRoles {
  return {
    heldAt: null,
    heldFromStatus: null,
    id: "pr1",
    producerId: "p1",
    title: "Cairo Nights",
    type: "TV",
    typeKey: "TALK_SHOW",
    description: "A long enough description.",
    city: "Cairo",
    governorate: "Cairo",
    addressLine: null,
    coverUrl: null,
    shootStart: null,
    shootEnd: null,
    shootMode: "RANGE",
    shootDays: [],
    lat: null,
    lng: null,
    status: "DRAFT",
    applyDeadline: null,
    moderatedAt: null,
    moderatedBy: null,
    rejectionReason: null,
    rolesFrozen: false,
    closedAt: null,
    archivedAt: null,
    firstPublishedAt: null,
    submittedAt: null,
    hiddenAt: null,
    hiddenReason: null,
    hiddenBy: null,
    approvedSnapshot: null,
    createdAt: T,
    updatedAt: T,
    deletedAt: null,
    ...overrides,
    roles: [],
  };
}

function setup(current: ProjectWithRoles = project()) {
  const repo = {
    findById: jest.fn().mockResolvedValue(current),
    create: jest.fn(async (data: { type: string }) =>
      project({ type: data.type as Project["type"] }),
    ),
    update: jest.fn(async () => current),
    findLiveApplicants: jest.fn().mockResolvedValue([]),
  };
  const producers = {
    findByUserId: jest.fn().mockResolvedValue({ id: "p1", userId: "u1" }),
  };
  const taxonomyRepo = {
    readRevision: jest.fn(async () => TAXONOMY.revision),
    readSnapshot: jest.fn(async () => ({
      revision: TAXONOMY.revision,
      groups: rowsFrom(TAXONOMY),
    })),
  };
  const svc = new ProjectService(
    repo as unknown as ProjectRepository,
    {} as RoleRepository,
    producers as unknown as ProducerRepository,
    { emitAsync: jest.fn() } as unknown as ConstructorParameters<
      typeof ProjectService
    >[3],
    {} as ConstructorParameters<typeof ProjectService>[4],
    new ProjectTypeTaxonomyService(
      taxonomyRepo as unknown as ProjectTypeTaxonomyRepository,
    ),
    fakeProjectAccess().access,
    GuardianMinors.fixed(false),
  );
  return { svc, repo };
}

const BASE = {
  title: "Cairo Nights",
  description: "A long enough description.",
};

const invalid = (typeKey: string, archived: boolean) => ({
  code: ErrorCodes.PROJECT_TYPE_INVALID,
  status: 400,
  params: { typeKey, archived },
});

describe("ProjectService.createForUser — project type", () => {
  it("stores a live typeKey with its legacyType", async () => {
    const { svc, repo } = setup();
    await svc.createForUser("u1", { ...BASE, typeKey: "TALK_SHOW" });
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "TV",
        typeEntry: { connect: { key: "TALK_SHOW" } },
      }),
    );
  });

  it.each([
    ["an unknown key", "PODCAST", false],
    ["an archived type", "SERIES", true],
    ["a type in an archived group", "DOCU", true],
  ])("refuses %s with PROJECT_TYPE_INVALID", async (_label, key, archived) => {
    const { svc, repo } = setup();
    await expect(
      svc.createForUser("u1", { ...BASE, typeKey: key }),
    ).rejects.toMatchObject(invalid(key, archived));
    expect(repo.create).not.toHaveBeenCalled();
  });

  it("stores a set-2 build's legacy type as its mapped key", async () => {
    const { svc, repo } = setup();
    await svc.createForUser("u1", { ...BASE, type: "SHORT_FILM" });
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "SHORT_FILM",
        typeEntry: { connect: { key: "SHORT_FILM" } },
      }),
    );
  });

  it("keeps set-2 builds working when the mapped key was archived", async () => {
    const { svc, repo } = setup();
    await svc.createForUser("u1", { ...BASE, type: "SOCIAL" });
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({ typeEntry: { connect: { key: "SOCIAL" } } }),
    );
  });

  it("lets typeKey win over a legacy type, storing the key's legacyType", async () => {
    const { svc, repo } = setup();
    await svc.createForUser("u1", {
      ...BASE,
      typeKey: "TALK_SHOW",
      type: "FILM",
    });
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "TV",
        typeEntry: { connect: { key: "TALK_SHOW" } },
      }),
    );
  });

  it("refuses a create that names no type (400 VALIDATION_FAILED)", async () => {
    const { svc, repo } = setup();
    await expect(svc.createForUser("u1", BASE)).rejects.toMatchObject({
      code: ErrorCodes.VALIDATION_FAILED,
      status: 400,
    });
    expect(repo.create).not.toHaveBeenCalled();
  });
});

describe("ProjectService.update — project type", () => {
  const patchOf = (repo: ReturnType<typeof setup>["repo"]) =>
    (repo.update.mock.calls[0] as unknown[])[1] as Record<string, unknown>;

  it("leaves the type alone when the patch does not mention it", async () => {
    const { svc, repo } = setup();
    await svc.update("u1", "pr1", { title: "New title" });
    expect(patchOf(repo)).not.toHaveProperty("typeKey");
    expect(patchOf(repo)).not.toHaveProperty("type");
  });

  it("sets a new live key and its legacyType", async () => {
    const { svc, repo } = setup();
    await svc.update("u1", "pr1", { typeKey: "FILM" });
    expect(patchOf(repo)).toMatchObject({ typeKey: "FILM", type: "FILM" });
  });

  it.each([
    ["unknown", "PODCAST", false],
    ["archived", "SERIES", true],
  ])("refuses a new %s key", async (_label, key, archived) => {
    const { svc, repo } = setup();
    await expect(
      svc.update("u1", "pr1", { typeKey: key }),
    ).rejects.toMatchObject(invalid(key, archived));
    expect(repo.update).not.toHaveBeenCalled();
  });

  it("keeps a project whose type was archived since editable", async () => {
    const { svc, repo } = setup(project({ type: "TV", typeKey: "SERIES" }));
    await svc.update("u1", "pr1", { typeKey: "SERIES", title: "Renamed" });
    expect(patchOf(repo)).not.toHaveProperty("typeKey");
    await svc.update("u1", "pr1", { title: "Again" });
    expect(repo.update).toHaveBeenCalledTimes(2);
  });

  it("ignores a set-2 build re-sending the current legacy type (keeps the finer key)", async () => {
    const { svc, repo } = setup();
    await svc.update("u1", "pr1", { type: "TV", title: "New title" });
    expect(patchOf(repo)).not.toHaveProperty("typeKey");
    expect(patchOf(repo)).not.toHaveProperty("type");
  });

  it("maps a different legacy type to its key", async () => {
    const { svc, repo } = setup();
    await svc.update("u1", "pr1", { type: "COMMERCIAL" });
    expect(patchOf(repo)).toMatchObject({
      typeKey: "COMMERCIAL",
      type: "COMMERCIAL",
    });
  });

  it("lets typeKey win over a legacy type", async () => {
    const { svc, repo } = setup();
    await svc.update("u1", "pr1", { typeKey: "FILM", type: "EVENT" });
    expect(patchOf(repo)).toMatchObject({ typeKey: "FILM", type: "FILM" });
  });

  describe("on a live project", () => {
    const live = () => project({ status: "PUBLISHED" });

    it("sends a key change back to review", async () => {
      const { svc, repo } = setup(live());
      await svc.update("u1", "pr1", { typeKey: "FILM" });
      expect(patchOf(repo)).toMatchObject({
        typeKey: "FILM",
        status: "PENDING_REVIEW",
      });
    });

    it("sends a finer key with the same legacyType back to review too", async () => {
      const { svc, repo } = setup(
        project({ status: "PUBLISHED", typeKey: "TV" }),
      );
      await svc.update("u1", "pr1", { typeKey: "TALK_SHOW" });
      expect(patchOf(repo)).toMatchObject({
        typeKey: "TALK_SHOW",
        type: "TV",
        status: "PENDING_REVIEW",
      });
    });

    it("does not re-review a set-2 build re-sending the same legacy type", async () => {
      const { svc, repo } = setup(live());
      await svc.update("u1", "pr1", { type: "TV", addressLine: "12 Nile St" });
      expect(patchOf(repo).status).toBeUndefined();
    });
  });
});
