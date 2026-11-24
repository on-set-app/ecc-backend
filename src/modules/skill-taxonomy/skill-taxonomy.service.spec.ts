import type {
  SkillGroupTreeRow,
  SkillTaxonomyRepository,
} from "./skill-taxonomy.repository";
import { SkillTaxonomyService } from "./skill-taxonomy.service";

const T = new Date("2026-11-25T10:00:00.000Z");

function tree(value: string): SkillGroupTreeRow[] {
  return [
    {
      id: "g1",
      slug: "perform",
      icon: "theatermasks",
      nameAr: "أداء",
      nameEn: "Performance",
      audience: "ALL",
      position: 0,
      archivedAt: null,
      createdAt: T,
      updatedAt: T,
      sections: [
        {
          id: "s1",
          groupId: "g1",
          titleAr: null,
          titleEn: null,
          levels: "PRO",
          position: 0,
          createdAt: T,
          updatedAt: T,
          skills: [
            {
              id: "k1",
              value,
              labelAr: value,
              labelEn: "Skill",
              sectionId: "s1",
              position: 0,
              warn: false,
              hideForKids: false,
              archivedAt: null,
              createdAt: T,
              updatedAt: T,
            },
          ],
        },
      ],
    },
  ];
}

function setup() {
  let revision = 1;
  const repo = {
    readRevision: jest.fn(async () => revision),
    readSnapshot: jest.fn(async () => ({
      revision,
      groups: tree(`skill-r${revision}`),
    })),
  };
  const service = new SkillTaxonomyService(
    repo as unknown as SkillTaxonomyRepository,
  );
  return {
    repo,
    service,
    bump: () => {
      revision += 1;
    },
  };
}

describe("SkillTaxonomyService", () => {
  it("loads the tree once per revision and serves it from memory", async () => {
    const { repo, service } = setup();

    const first = await service.snapshot();
    const second = await service.snapshot();

    expect(first.view.revision).toBe(1);
    expect(second).toBe(first);
    expect(repo.readSnapshot).toHaveBeenCalledTimes(1);
    // Each call still checks the revision — that is how instances converge.
    expect(repo.readRevision).toHaveBeenCalledTimes(2);
  });

  it("reloads when another instance bumped the revision", async () => {
    const { repo, service, bump } = setup();
    await service.snapshot();

    bump();
    const fresh = await service.snapshot();

    expect(fresh.revision).toBe(2);
    expect(fresh.index.has("skill-r2")).toBe(true);
    expect(fresh.index.has("skill-r1")).toBe(false);
    expect(repo.readSnapshot).toHaveBeenCalledTimes(2);
  });

  it("shares one load between concurrent callers", async () => {
    const { repo, service } = setup();

    const results = await Promise.all([
      service.snapshot(),
      service.snapshot(),
      service.snapshot(),
    ]);

    expect(new Set(results).size).toBe(1);
    expect(repo.readSnapshot).toHaveBeenCalledTimes(1);
  });

  it("does not hand out a load that started before a newer revision", async () => {
    const { repo, service, bump } = setup();
    // The first load reads revision 1 although the caller already saw 2.
    repo.readRevision.mockResolvedValueOnce(2);
    repo.readSnapshot.mockResolvedValueOnce({
      revision: 1,
      groups: tree("skill-r1"),
    });
    bump();

    const snapshot = await service.snapshot();

    expect(snapshot.revision).toBe(2);
    expect(repo.readSnapshot).toHaveBeenCalledTimes(2);
  });

  it("skips the revision read when the caller already has it", async () => {
    const { repo, service } = setup();
    await service.snapshot();
    repo.readRevision.mockClear();

    const snapshot = await service.snapshot(1);

    expect(snapshot.revision).toBe(1);
    expect(repo.readRevision).not.toHaveBeenCalled();
  });

  it("builds the value index the validators use", async () => {
    const { service } = setup();
    const index = await service.index();
    expect(index.get("skill-r1")).toMatchObject({
      skillId: "k1",
      groupSlug: "perform",
      levels: "PRO",
      archived: false,
    });
  });
});
