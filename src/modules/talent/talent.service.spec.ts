import type { TalentProfile } from '@prisma/client';

import { ForbiddenError, NotFoundError } from '../../common/errors/app-error';
import { TalentProfileExistsError } from '../../common/errors/domain-errors';
import type { ProducerRepository } from '../producer/producer.repository';

import { TalentService } from './talent.service';
import type { TalentRepository } from './talent.repository';

type RepoMock = {
  findByUserId: jest.Mock;
  findById: jest.Mock;
  create: jest.Mock;
  update: jest.Mock;
  search: jest.Mock;
};

// Sprint 3: TalentService now requires ProducerRepository for the
// canSearchTalent gate on search(). Tests that don't exercise search() pass
// a stub that will throw if accidentally invoked.
function makeProducerStub(verifiedAndSearchable = false) {
  return {
    findByUserId: jest.fn().mockResolvedValue(
      verifiedAndSearchable
        ? { id: 'p1', userId: 'u1', verified: true, canSearchTalent: true }
        : null,
    ),
    findById: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
  };
}

function makeRepo(): RepoMock {
  return {
    findByUserId: jest.fn(),
    findById: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    search: jest.fn(),
  };
}

function baseProfile(overrides: Partial<TalentProfile> = {}): TalentProfile {
  const now = new Date('2026-04-18T00:00:00Z');
  return {
    id: 't1',
    userId: 'u1',
    displayName: 'Layla',
    bio: null,
    categories: ['ACTOR'],
    gender: 'FEMALE',
    dob: new Date('2000-04-18'),
    city: 'Cairo',
    governorate: 'Cairo',
    heightCm: null,
    languages: [],
    dialects: [],
    skills: [],
    skillsDetailed: [],
    openToTravel: false,
    completeness: 0,
    lastActiveAt: now,
    visibility: 'PUBLIC',
    hideAge: false,
    locationPrecision: 'CITY',
    blockedProducers: [],
    socialLinks: [],
    isMinor: false,
    guardianName: null,
    guardianPhone: null,
    guardianConsentUrl: null,
    guardianConsentStatus: null,
    stageName: null,
    slug: null,
    weightKg: null,
    clothingSize: null,
    shoeSizeEu: null,
    hairColor: null,
    hairTexture: null,
    hairLength: null,
    eyeColor: null,
    hasTattoo: null,
    tattooLocation: null,
    eyewear: null,
    hasBraces: null,
    isUnionMember: null,
    hasPassport: null,
    travelReadiness: null,
    fears: [],
    lookChanges: [],
    bloodType: null,
    maritalStatus: null,
    educationLevel: null,
    allergies: null,
    scars: null,
    skinTone: null,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    // Sprint 8: rating cache columns
    ratingAvg: null,
    ratingCount: 0,
    ratingRecommendPct: null,
    ...overrides,
  };
}

describe('TalentService', () => {
  it('creates a profile and marks minors', async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(null);
    repo.create.mockImplementation(async (data) => ({ id: 't1', ...data }));

    const svc = new TalentService(
    repo as unknown as TalentRepository,
    makeProducerStub() as unknown as ProducerRepository,
  );
    const created = await svc.createForUser('u1', {
      displayName: 'Omar',
      dob: '2012-01-01T00:00:00Z',
      gender: 'MALE',
      city: 'Giza',
      governorate: 'Giza',
      categories: ['ACTOR'],
      languages: ['ar'],
      dialects: [],
      skills: [],
      openToTravel: false,
    });

    expect(repo.create).toHaveBeenCalledTimes(1);
    expect((created as unknown as { isMinor: boolean }).isMinor).toBe(true);
  });

  it('mirrors skillsDetailed into the legacy skills column and defaults city (Phase 3 funnel)', async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(null);
    repo.create.mockImplementation(async (data) => ({ id: 't1', ...data }));

    const svc = new TalentService(
      repo as unknown as TalentRepository,
      makeProducerStub() as unknown as ProducerRepository,
    );
    // Canonical taxonomy values: 'جيتار' takes a PRO level; 'طبخ' is
    // unleveled (Practical group).
    await svc.createForUser('u1', {
      displayName: 'Sara',
      dob: '1994-03-18T00:00:00Z',
      gender: 'FEMALE',
      governorate: 'Cairo',
      categories: ['ACTOR'],
      languages: ['ar'],
      dialects: [],
      skills: [],
      skillsDetailed: [{ skill: 'جيتار', level: 'احترافي' }, { skill: 'طبخ' }],
      stageName: 'Sara Star',
      weightKg: 60,
      openToTravel: false,
    });

    const data = repo.create.mock.calls[0][0];
    expect(data.skills).toEqual(['جيتار', 'طبخ']);
    expect(data.skillsDetailed).toEqual([
      { skill: 'جيتار', level: 'احترافي' },
      { skill: 'طبخ' },
    ]);
    expect(data.city).toBe('');
    expect(data.stageName).toBe('Sara Star');
    expect(data.weightKg).toBe(60);
  });

  it('mirrors skillsDetailed on update too', async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(
      baseProfile({ mediaAssets: [] } as unknown as TalentProfile),
    );
    repo.update.mockImplementation(async (id, data) => ({ ...baseProfile(), ...data, id }));

    const svc = new TalentService(
      repo as unknown as TalentRepository,
      makeProducerStub() as unknown as ProducerRepository,
    );
    await svc.updateOwn('u1', {
      skillsDetailed: [{ skill: 'بيانو', level: 'هوبي' }],
    });

    const data = repo.update.mock.calls[0][1];
    expect(data.skills).toEqual(['بيانو']);
    expect(data.skillsDetailed).toEqual([{ skill: 'بيانو', level: 'هوبي' }]);
  });

  it('rejects duplicate profile creation', async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(baseProfile());
    const svc = new TalentService(
    repo as unknown as TalentRepository,
    makeProducerStub() as unknown as ProducerRepository,
  );
    await expect(
      svc.createForUser('u1', {
        displayName: 'x',
        dob: '2000-01-01T00:00:00Z',
        gender: 'MALE',
        city: 'Cairo',
        governorate: 'Cairo',
        categories: ['ACTOR'],
        languages: [],
        dialects: [],
        skills: [],
        openToTravel: false,
      }),
    ).rejects.toBeInstanceOf(TalentProfileExistsError);
  });

  it('updates own profile and recomputes completeness', async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(baseProfile({ mediaAssets: [] } as unknown as TalentProfile));
    repo.update.mockImplementation(async (id, data) => ({ ...baseProfile(), ...data, id }));

    const svc = new TalentService(
    repo as unknown as TalentRepository,
    makeProducerStub() as unknown as ProducerRepository,
  );
    const updated = await svc.updateOwn('u1', {
      displayName: 'New Name',
      bio: 'A longer bio that exceeds the twenty character threshold.',
      categories: ['ACTOR'],
      skills: ['a', 'b', 'c'],
      languages: ['ar'],
    });

    expect((updated as unknown as { completeness: number }).completeness).toBeGreaterThan(0);
  });

  it('throws NotFound when updating a non-existent profile', async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(null);
    const svc = new TalentService(
    repo as unknown as TalentRepository,
    makeProducerStub() as unknown as ProducerRepository,
  );
    await expect(svc.updateOwn('u1', { bio: 'x' })).rejects.toBeInstanceOf(NotFoundError);
  });

  it('public view hides age for minors', async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(baseProfile({ isMinor: true }));
    const svc = new TalentService(
    repo as unknown as TalentRepository,
    makeProducerStub() as unknown as ProducerRepository,
  );
    const view = await svc.getPublicView('t1');
    expect(view.age).toBeNull();
    expect(view.ageBucket).toBeNull();
  });

  it('public view hides city when locationPrecision=GOVERNORATE', async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(baseProfile({ locationPrecision: 'GOVERNORATE' }));
    const svc = new TalentService(
    repo as unknown as TalentRepository,
    makeProducerStub() as unknown as ProducerRepository,
  );
    const view = await svc.getPublicView('t1');
    expect(view.city).toBeNull();
  });

  it('forbids public view when profile is HIDDEN and viewer is not owner', async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(baseProfile({ visibility: 'HIDDEN' }));
    const svc = new TalentService(
    repo as unknown as TalentRepository,
    makeProducerStub() as unknown as ProducerRepository,
  );
    await expect(svc.getPublicView('t1', 'otherUser')).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('allows owner to view a HIDDEN profile', async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(baseProfile({ visibility: 'HIDDEN' }));
    const svc = new TalentService(
    repo as unknown as TalentRepository,
    makeProducerStub() as unknown as ProducerRepository,
  );
    const view = await svc.getPublicView('t1', 'u1');
    expect(view.id).toBe('t1');
  });

  it('blocks a producer by appending to blockedProducers', async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(baseProfile({ blockedProducers: ['p1'] }));
    repo.update.mockImplementation(async (id, data) => ({ ...baseProfile(), ...data, id }));

    const svc = new TalentService(
    repo as unknown as TalentRepository,
    makeProducerStub() as unknown as ProducerRepository,
  );
    await svc.blockProducer('u1', 'p2');

    expect(repo.update).toHaveBeenCalledWith('t1', {
      blockedProducers: { set: ['p1', 'p2'] },
    });
  });

  it('block is idempotent when producer already blocked', async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(baseProfile({ blockedProducers: ['p1'] }));
    const svc = new TalentService(
    repo as unknown as TalentRepository,
    makeProducerStub() as unknown as ProducerRepository,
  );
    await svc.blockProducer('u1', 'p1');
    expect(repo.update).not.toHaveBeenCalled();
  });

  it('unblocks a producer by removing from blockedProducers', async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(baseProfile({ blockedProducers: ['p1', 'p2'] }));
    repo.update.mockImplementation(async (id, data) => ({ ...baseProfile(), ...data, id }));

    const svc = new TalentService(
    repo as unknown as TalentRepository,
    makeProducerStub() as unknown as ProducerRepository,
  );
    await svc.unblockProducer('u1', 'p1');

    expect(repo.update).toHaveBeenCalledWith('t1', {
      blockedProducers: { set: ['p2'] },
    });
  });

  it('unblock is idempotent when producer not blocked', async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(baseProfile({ blockedProducers: ['p1'] }));
    const svc = new TalentService(
    repo as unknown as TalentRepository,
    makeProducerStub() as unknown as ProducerRepository,
  );
    await svc.unblockProducer('u1', 'p2');
    expect(repo.update).not.toHaveBeenCalled();
  });

  it('block/unblock throw NotFound when profile missing', async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(null);
    const svc = new TalentService(
    repo as unknown as TalentRepository,
    makeProducerStub() as unknown as ProducerRepository,
  );
    await expect(svc.blockProducer('u1', 'p1')).rejects.toBeInstanceOf(NotFoundError);
    await expect(svc.unblockProducer('u1', 'p1')).rejects.toBeInstanceOf(NotFoundError);
  });
});

// =============================================================================
// Sprint 3 — TalentService.search + canSearchTalent gate
// =============================================================================
describe('TalentService.search', () => {
  // We need access to the actual error classes here; import dynamically so
  // we don't reorder the file's import block.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const {
    ProducerNotApprovedForSearchError,
    ProducerProfileRequiredError,
    // eslint-disable-next-line @typescript-eslint/no-require-imports
  } = require('../../common/errors/domain-errors') as typeof import('../../common/errors/domain-errors');

  it('throws ProducerProfileRequiredError when actor has no producer profile', async () => {
    const repo = makeRepo();
    const producers = makeProducerStub(false); // no profile
    producers.findByUserId.mockResolvedValue(null);
    const svc = new TalentService(
      repo as unknown as TalentRepository,
      producers as unknown as ProducerRepository,
    );

    await expect(
      svc.search('u1', { limit: 20 } as never),
    ).rejects.toBeInstanceOf(ProducerProfileRequiredError);
    expect(repo.search).not.toHaveBeenCalled();
  });

  it('throws ProducerNotApprovedForSearchError when canSearchTalent is false', async () => {
    const repo = makeRepo();
    const producers = makeProducerStub(false);
    producers.findByUserId.mockResolvedValue({
      id: 'p1',
      userId: 'u1',
      verified: true,
      canSearchTalent: false, // gate is closed
    });
    const svc = new TalentService(
      repo as unknown as TalentRepository,
      producers as unknown as ProducerRepository,
    );

    await expect(
      svc.search('u1', { limit: 20 } as never),
    ).rejects.toBeInstanceOf(ProducerNotApprovedForSearchError);
    expect(repo.search).not.toHaveBeenCalled();
  });

  it('returns paginated results when gate is open', async () => {
    const repo = makeRepo();
    // 21 rows (limit + 1) so the service knows there's more.
    const fakeRows = Array.from({ length: 21 }, (_, i) => ({
      id: `t${i + 1}`,
      userId: `u${i + 1}`,
      displayName: `Talent ${i + 1}`,
      categories: ['ACTOR'],
      gender: 'FEMALE',
      city: 'Cairo',
      governorate: 'Cairo',
      visibility: 'PUBLIC',
      languages: [],
      dialects: [],
      skills: [],
      bio: null,
      heightCm: null,
      isMinor: false,
      blockedProducers: [],
      hideAge: false,
      locationPrecision: 'CITY',
      completeness: 50,
      dob: new Date('2000-01-01'),
      createdAt: new Date(),
      updatedAt: new Date(),
      deletedAt: null,
      lastActiveAt: new Date(),
      verifiedAt: null,
      mediaAssets: [],
      openToTravel: false,
    }));
    repo.search.mockResolvedValue(fakeRows);
    const producers = makeProducerStub(true);
    const svc = new TalentService(
      repo as unknown as TalentRepository,
      producers as unknown as ProducerRepository,
    );

    const result = await svc.search('u1', { limit: 20 } as never);

    expect(repo.search).toHaveBeenCalledWith(
      expect.objectContaining({
        limit: 20,
        cursorId: undefined,
      }),
    );
    expect(result.items).toHaveLength(20);
    expect(result.nextCursor).not.toBeNull();
  });

  it('returns null nextCursor when fewer rows than limit are returned', async () => {
    const repo = makeRepo();
    repo.search.mockResolvedValue([]); // zero rows
    const producers = makeProducerStub(true);
    const svc = new TalentService(
      repo as unknown as TalentRepository,
      producers as unknown as ProducerRepository,
    );

    const result = await svc.search('u1', { limit: 20 } as never);

    expect(result.items).toEqual([]);
    expect(result.nextCursor).toBeNull();
  });

  it('converts ageMin/ageMax to dob bounds and passes them to the repo', async () => {
    const repo = makeRepo();
    repo.search.mockResolvedValue([]);
    const producers = makeProducerStub(true);
    producers.findByUserId.mockResolvedValue({
      id: 'p1',
      userId: 'u1',
      verified: true,
      canSearchTalent: true,
    });
    const svc = new TalentService(
      repo as unknown as TalentRepository,
      producers as unknown as ProducerRepository,
    );

    await svc.search('u1', {
      ageMin: 25,
      ageMax: 35,
      limit: 20,
    } as never);

    const callArg = repo.search.mock.calls[0][0];
    expect(callArg.dobMin).toBeInstanceOf(Date);
    expect(callArg.dobMax).toBeInstanceOf(Date);
    // Older bound (dobMin) is dob ≥ 36 years ago; younger bound (dobMax)
    // is dob ≤ 25 years ago. Verify the order: dobMin < dobMax.
    expect(callArg.dobMin.getTime()).toBeLessThan(callArg.dobMax.getTime());
    const now = new Date();
    expect(callArg.dobMax.getFullYear()).toBe(now.getFullYear() - 25);
  });

  it('passes openToTravel through to the repo when set', async () => {
    const repo = makeRepo();
    repo.search.mockResolvedValue([]);
    const producers = makeProducerStub(true);
    producers.findByUserId.mockResolvedValue({
      id: 'p1',
      userId: 'u1',
      verified: true,
      canSearchTalent: true,
    });
    const svc = new TalentService(
      repo as unknown as TalentRepository,
      producers as unknown as ProducerRepository,
    );

    await svc.search('u1', { openToTravel: true, limit: 20 } as never);

    expect(repo.search).toHaveBeenCalledWith(
      expect.objectContaining({ openToTravel: true }),
    );
  });

  it('passes the requesting producer id to the repo so reciprocal blocks can be honored', async () => {
    const repo = makeRepo();
    repo.search.mockResolvedValue([]);
    const producers = makeProducerStub(true);
    producers.findByUserId.mockResolvedValue({
      id: 'p1',
      userId: 'u1',
      verified: true,
      canSearchTalent: true,
    });
    const svc = new TalentService(
      repo as unknown as TalentRepository,
      producers as unknown as ProducerRepository,
    );

    await svc.search('u1', { limit: 20 } as never);

    expect(repo.search).toHaveBeenCalledWith(
      expect.objectContaining({ requestingProducerId: 'p1' }),
    );
  });

  it('projects results to the compact TalentSearchRow shape (no bio / skills / voiceSamples)', async () => {
    const repo = makeRepo();
    repo.search.mockResolvedValue([
      {
        id: 't1',
        userId: 'u1',
        displayName: 'Sara',
        categories: ['ACTOR'],
        gender: 'FEMALE',
        city: 'Cairo',
        governorate: 'Cairo',
        visibility: 'PUBLIC',
        languages: ['Arabic'],
        dialects: ['EGYPTIAN'],
        skills: ['stage-combat'],
        bio: 'A long bio that should not appear in the search row.',
        heightCm: 170,
        isMinor: false,
        blockedProducers: [],
        hideAge: false,
        locationPrecision: 'CITY',
        completeness: 80,
        dob: new Date('1995-06-12T00:00:00Z'),
        createdAt: new Date(),
        updatedAt: new Date(),
        deletedAt: null,
        lastActiveAt: new Date(),
        mediaAssets: [],
        openToTravel: false,
      },
    ]);
    const producers = makeProducerStub(true);
    const svc = new TalentService(
      repo as unknown as TalentRepository,
      producers as unknown as ProducerRepository,
    );

    const result = await svc.search('u1', { limit: 20 } as never);

    expect(result.items).toHaveLength(1);
    const row = result.items[0]!;
    expect(row).not.toHaveProperty('bio');
    expect(row).not.toHaveProperty('skills');
    expect(row).not.toHaveProperty('voiceSamples');
    expect(row).toMatchObject({
      id: 't1',
      displayName: 'Sara',
      governorate: 'Cairo',
    });
  });
});
