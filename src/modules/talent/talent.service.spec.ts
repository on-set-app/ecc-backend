import type { TalentProfile } from '@prisma/client';

import { ForbiddenError, NotFoundError } from '../../common/errors/app-error';
import { TalentProfileExistsError } from '../../common/errors/domain-errors';

import { TalentService } from './talent.service';
import type { TalentRepository } from './talent.repository';

type RepoMock = {
  findByUserId: jest.Mock;
  findById: jest.Mock;
  create: jest.Mock;
  update: jest.Mock;
};

function makeRepo(): RepoMock {
  return {
    findByUserId: jest.fn(),
    findById: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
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
    openToTravel: false,
    completeness: 0,
    lastActiveAt: now,
    visibility: 'PUBLIC',
    hideAge: false,
    locationPrecision: 'CITY',
    blockedProducers: [],
    isMinor: false,
    guardianName: null,
    guardianPhone: null,
    guardianConsentUrl: null,
    guardianConsentStatus: null,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    ...overrides,
  };
}

describe('TalentService', () => {
  it('creates a profile and marks minors', async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(null);
    repo.create.mockImplementation(async (data) => ({ id: 't1', ...data }));

    const svc = new TalentService(repo as unknown as TalentRepository);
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

  it('rejects duplicate profile creation', async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(baseProfile());
    const svc = new TalentService(repo as unknown as TalentRepository);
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

    const svc = new TalentService(repo as unknown as TalentRepository);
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
    const svc = new TalentService(repo as unknown as TalentRepository);
    await expect(svc.updateOwn('u1', { bio: 'x' })).rejects.toBeInstanceOf(NotFoundError);
  });

  it('public view hides age for minors', async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(baseProfile({ isMinor: true }));
    const svc = new TalentService(repo as unknown as TalentRepository);
    const view = await svc.getPublicView('t1');
    expect(view.age).toBeNull();
    expect(view.ageBucket).toBeNull();
  });

  it('public view hides city when locationPrecision=GOVERNORATE', async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(baseProfile({ locationPrecision: 'GOVERNORATE' }));
    const svc = new TalentService(repo as unknown as TalentRepository);
    const view = await svc.getPublicView('t1');
    expect(view.city).toBeNull();
  });

  it('forbids public view when profile is HIDDEN and viewer is not owner', async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(baseProfile({ visibility: 'HIDDEN' }));
    const svc = new TalentService(repo as unknown as TalentRepository);
    await expect(svc.getPublicView('t1', 'otherUser')).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('allows owner to view a HIDDEN profile', async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(baseProfile({ visibility: 'HIDDEN' }));
    const svc = new TalentService(repo as unknown as TalentRepository);
    const view = await svc.getPublicView('t1', 'u1');
    expect(view.id).toBe('t1');
  });

  it('blocks a producer by appending to blockedProducers', async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(baseProfile({ blockedProducers: ['p1'] }));
    repo.update.mockImplementation(async (id, data) => ({ ...baseProfile(), ...data, id }));

    const svc = new TalentService(repo as unknown as TalentRepository);
    await svc.blockProducer('u1', 'p2');

    expect(repo.update).toHaveBeenCalledWith('t1', {
      blockedProducers: { set: ['p1', 'p2'] },
    });
  });

  it('block is idempotent when producer already blocked', async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(baseProfile({ blockedProducers: ['p1'] }));
    const svc = new TalentService(repo as unknown as TalentRepository);
    await svc.blockProducer('u1', 'p1');
    expect(repo.update).not.toHaveBeenCalled();
  });

  it('unblocks a producer by removing from blockedProducers', async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(baseProfile({ blockedProducers: ['p1', 'p2'] }));
    repo.update.mockImplementation(async (id, data) => ({ ...baseProfile(), ...data, id }));

    const svc = new TalentService(repo as unknown as TalentRepository);
    await svc.unblockProducer('u1', 'p1');

    expect(repo.update).toHaveBeenCalledWith('t1', {
      blockedProducers: { set: ['p2'] },
    });
  });

  it('unblock is idempotent when producer not blocked', async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(baseProfile({ blockedProducers: ['p1'] }));
    const svc = new TalentService(repo as unknown as TalentRepository);
    await svc.unblockProducer('u1', 'p2');
    expect(repo.update).not.toHaveBeenCalled();
  });

  it('block/unblock throw NotFound when profile missing', async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(null);
    const svc = new TalentService(repo as unknown as TalentRepository);
    await expect(svc.blockProducer('u1', 'p1')).rejects.toBeInstanceOf(NotFoundError);
    await expect(svc.unblockProducer('u1', 'p1')).rejects.toBeInstanceOf(NotFoundError);
  });
});
