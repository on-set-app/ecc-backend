import { ErrorCodes } from "@shared";

import type {
  ProjectTypeGroupTreeRow,
  ProjectTypeTaxonomyRepository,
} from "./project-type-taxonomy.repository";
import { ProjectTypeTaxonomyService } from "./project-type-taxonomy.service";

const T = new Date("2026-12-16T10:00:00.000Z");

function tree(
  key: string,
  archived: { type?: boolean; group?: boolean } = {},
): ProjectTypeGroupTreeRow[] {
  return [
    {
      id: "g1",
      slug: "film",
      nameAr: "سينما",
      nameEn: "Film",
      position: 0,
      archivedAt: archived.group ? T : null,
      createdAt: T,
      updatedAt: T,
      types: [
        {
          id: "t1",
          key,
          labelAr: "فيلم",
          labelEn: "Film",
          legacyType: "FILM",
          groupId: "g1",
          position: 0,
          archivedAt: archived.type ? T : null,
          createdAt: T,
          updatedAt: T,
        },
      ],
    },
  ];
}

function setup(groups: (revision: number) => ProjectTypeGroupTreeRow[]) {
  let revision = 1;
  const repo = {
    readRevision: jest.fn(async () => revision),
    readSnapshot: jest.fn(async () => ({ revision, groups: groups(revision) })),
  };
  const service = new ProjectTypeTaxonomyService(
    repo as unknown as ProjectTypeTaxonomyRepository,
  );
  return {
    repo,
    service,
    bump: () => {
      revision += 1;
    },
  };
}

describe("ProjectTypeTaxonomyService", () => {
  it("loads the tree once per revision and reloads when it moves", async () => {
    const { repo, service, bump } = setup((r) => tree(`KEY_R${r}`));

    const first = await service.snapshot();
    expect(await service.snapshot()).toBe(first);
    expect(repo.readSnapshot).toHaveBeenCalledTimes(1);

    bump();
    const fresh = await service.snapshot();
    expect(fresh.revision).toBe(2);
    expect(fresh.index.has("KEY_R2")).toBe(true);
    expect(repo.readSnapshot).toHaveBeenCalledTimes(2);
  });

  it("shares one load between concurrent callers", async () => {
    const { repo, service } = setup(() => tree("FILM"));
    const results = await Promise.all([
      service.snapshot(),
      service.snapshot(),
      service.snapshot(),
    ]);
    expect(new Set(results).size).toBe(1);
    expect(repo.readSnapshot).toHaveBeenCalledTimes(1);
  });

  it("does not hand out a load that started before a newer revision", async () => {
    const { repo, service, bump } = setup((r) => tree(`KEY_R${r}`));
    repo.readRevision.mockResolvedValueOnce(2);
    repo.readSnapshot.mockResolvedValueOnce({
      revision: 1,
      groups: tree("KEY_R1"),
    });
    bump();

    expect((await service.snapshot()).revision).toBe(2);
    expect(repo.readSnapshot).toHaveBeenCalledTimes(2);
  });

  it("maps rows to the wire view", async () => {
    const { service } = setup(() => tree("FILM", { type: true }));
    expect(await service.view()).toEqual({
      revision: 1,
      groups: [
        {
          id: "g1",
          slug: "film",
          name: { ar: "سينما", en: "Film" },
          archived: false,
          types: [
            {
              id: "t1",
              key: "FILM",
              label: { ar: "فيلم", en: "Film" },
              archived: true,
              legacyType: "FILM",
            },
          ],
        },
      ],
    });
  });

  describe("settable", () => {
    it("returns a live type's entry", async () => {
      const { service } = setup(() => tree("FILM"));
      await expect(service.settable("FILM")).resolves.toMatchObject({
        key: "FILM",
        legacyType: "FILM",
      });
    });

    it.each([
      ["an unknown key", "NOPE", {}, false],
      ["an archived type", "FILM", { type: true }, true],
      ["a type in an archived group", "FILM", { group: true }, true],
    ])("refuses %s", async (_label, key, archived, flag) => {
      const { service } = setup(() => tree("FILM", archived));
      await expect(service.settable(key)).rejects.toMatchObject({
        code: ErrorCodes.PROJECT_TYPE_INVALID,
        status: 400,
        params: { typeKey: key, archived: flag },
      });
    });

    it("still finds archived entries for stored keys", async () => {
      const { service } = setup(() => tree("FILM", { type: true }));
      expect((await service.entry("FILM"))?.archived).toBe(true);
      expect(await service.entry("NOPE")).toBeUndefined();
    });
  });
});
