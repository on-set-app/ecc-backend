import type { Project, Role } from '@prisma/client';

import { DiscoveryService } from './discovery.service';
import type { DiscoverableRoleRow, DiscoveryRepository } from './discovery.repository';

// =============================================================================
// DiscoveryService — covers the read path:
//   1. Empty result → nextCursor null
//   2. Fewer than limit → nextCursor null
//   3. Exactly limit + 1 → nextCursor non-null + items capped at limit
//   4. Cursor passed through to repo
//   5. Filters passed through to repo (category / gender / governorate)
//   6. Mapper produces DiscoverRoleView shape with project embed
// =============================================================================

function makeRepo() {
  return {
    listOpen: jest.fn(),
    findOpenById: jest.fn(),
    findApplicationStatus: jest.fn().mockResolvedValue(null),
    findApplicationStatusesForTalent: jest.fn().mockResolvedValue([]),
  };
}

function makeTalents(profile: { id: string; userId: string } | null = null) {
  return {
    findByUserId: jest.fn().mockResolvedValue(profile),
  };
}

function makeRow(overrides: Partial<Role> & { id: string }, project?: Partial<Project>): DiscoverableRoleRow {
  const base: Omit<Role, 'id'> = {
    projectId: 'pr1',
    title: 'Lead role',
    headcount: 1,
    gender: 'MALE',
    ageMin: 25,
    ageMax: 40,
    category: 'ACTOR',
    requiredSkills: [],
    dialects: [],
    payStatus: 'PAID',
    payAmountEgp: 50000,
    description: 'Description text',
    closedAt: null,
    createdAt: new Date('2026-05-01T00:00:00Z'),
  } as unknown as Omit<Role, 'id'>;
  return {
    ...base,
    ...overrides,
    project: {
      id: 'pr1',
      producerId: 'p1',
      title: 'Test Project',
      type: 'FILM',
      description: 'Project description',
      city: 'Cairo',
      governorate: 'Cairo',
      status: 'PUBLISHED',
      shootStart: null,
      shootEnd: null,
      moderatedAt: null,
      moderatedBy: null,
      rejectionReason: null,
      rolesFrozen: false,
      createdAt: new Date(),
      updatedAt: new Date(),
      deletedAt: null,
      // Producer joined by the repo include — embedded directly so the
      // mapper can read role.project.producer.{id,companyName,verified}.
      producer: {
        id: 'p1',
        userId: 'u-prod',
        companyName: 'Test Studio',
        companyType: 'studio',
        city: 'Cairo',
        governorate: 'Cairo',
        verified: true,
        canSearchTalent: true,
        firstProjectApprovedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        deletedAt: null,
        website: null,
      },
      ...project,
    } as unknown as Project,
  } as unknown as DiscoverableRoleRow;
}

function makeService(talentProfile: { id: string; userId: string } | null = null) {
  const repo = makeRepo();
  const talents = makeTalents(talentProfile);
  const svc = new DiscoveryService(
    repo as unknown as DiscoveryRepository,
    talents as unknown as ConstructorParameters<typeof DiscoveryService>[1],
  );
  return { svc, repo, talents };
}

describe('DiscoveryService.listOpenRoles', () => {
  it('returns empty + null cursor when repo returns no rows', async () => {
    const { svc, repo } = makeService();
    repo.listOpen.mockResolvedValue([]);

    const result = await svc.listOpenRoles('u1', { limit: 20 });

    expect(result.items).toEqual([]);
    expect(result.nextCursor).toBeNull();
  });

  it('returns all items + null cursor when repo returns fewer than limit + 1', async () => {
    const { svc, repo } = makeService();
    repo.listOpen.mockResolvedValue([makeRow({ id: 'r1' }), makeRow({ id: 'r2' })]);

    const result = await svc.listOpenRoles('u1', { limit: 20 });

    expect(result.items).toHaveLength(2);
    expect(result.nextCursor).toBeNull();
  });

  it('caps at limit and emits nextCursor when repo returns limit + 1', async () => {
    const { svc, repo } = makeService();
    const rows = Array.from({ length: 21 }, (_, i) => makeRow({ id: `r${i + 1}` }));
    repo.listOpen.mockResolvedValue(rows);

    const result = await svc.listOpenRoles('u1', { limit: 20 });

    expect(result.items).toHaveLength(20);
    expect(result.nextCursor).not.toBeNull();
  });

  it('forwards filters to the repository (category / gender / governorate / cursor)', async () => {
    const { svc, repo } = makeService();
    repo.listOpen.mockResolvedValue([]);

    await svc.listOpenRoles('u1', {
      limit: 10,
      category: 'MODEL',
      gender: 'FEMALE',
      governorate: 'Alexandria',
      // base64url-encoded `{id:"r-prev"}` cursor
      cursor: Buffer.from('{"id":"r-prev"}', 'utf8').toString('base64url'),
    });

    expect(repo.listOpen).toHaveBeenCalledWith({
      limit: 10,
      category: 'MODEL',
      gender: 'FEMALE',
      governorate: 'Alexandria',
      cursorId: 'r-prev',
    });
  });

  it('maps role + project to DiscoverRoleView wire shape', async () => {
    const { svc, repo } = makeService();
    repo.listOpen.mockResolvedValue([
      makeRow(
        {
          id: 'r1',
          title: 'Hero role',
          payAmountEgp: 75000,
          description: 'Detailed description',
        },
        { title: 'Heroes Movie', type: 'FILM', city: 'Cairo' },
      ),
    ]);

    const result = await svc.listOpenRoles('u1', { limit: 20 });

    expect(result.items[0]).toEqual(
      expect.objectContaining({
        id: 'r1',
        title: 'Hero role',
        category: 'ACTOR',
        gender: 'MALE',
        ageMin: 25,
        ageMax: 40,
        payStatus: 'PAID',
        payAmountEgp: 75000,
        headcount: 1,
        description: 'Detailed description',
        project: expect.objectContaining({
          id: 'pr1',
          title: 'Heroes Movie',
          type: 'FILM',
          city: 'Cairo',
        }),
      }),
    );
  });

  it('passes undefined cursorId when no cursor provided', async () => {
    const { svc, repo } = makeService();
    repo.listOpen.mockResolvedValue([]);

    await svc.listOpenRoles('u1', { limit: 20 });

    expect(repo.listOpen).toHaveBeenCalledWith(
      expect.objectContaining({ cursorId: undefined }),
    );
  });
});
