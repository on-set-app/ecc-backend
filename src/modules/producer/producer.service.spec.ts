import type { ProducerProfile } from '@prisma/client';

import { NotFoundError } from '../../common/errors/app-error';
import { ProducerProfileExistsError } from '../../common/errors/domain-errors';

import { ProducerService } from './producer.service';
import type { ProducerRepository } from './producer.repository';

type RepoMock = {
  findByUserId: jest.Mock;
  findById: jest.Mock;
  create: jest.Mock;
  update: jest.Mock;
  findTrustFacts: jest.Mock;
};

function makeRepo(): RepoMock {
  return {
    findByUserId: jest.fn(),
    findById: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    // ON-SET Phase 6 trust card inputs. Default to "nothing checked, nothing
    // published" so existing assertions read the honest empty state.
    findTrustFacts: jest.fn().mockResolvedValue({
      referenceNumber: null,
      verifiedAt: null,
      projectsCount: 0,
    }),
  };
}

function baseProfile(overrides: Partial<ProducerProfile> = {}): ProducerProfile {
  const now = new Date('2026-04-18T00:00:00Z');
  return {
    id: 'p1',
    userId: 'u1',
    companyName: 'Acme',
    companyType: 'studio',
    city: 'Cairo',
    governorate: 'Cairo',
    website: null,
    verified: false,
    firstProjectApprovedAt: null,
    canSearchTalent: false,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    // Sprint 8: rating cache columns
    ratingAvg: null,
    ratingCount: 0,
    // ON-SET Phase 6: paid-on-time attestation cache
    paidOnTimeCount: 0,
    paidAttestationCount: 0,
    ...overrides,
  };
}

describe('ProducerService', () => {
  it('creates a producer profile', async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(null);
    repo.create.mockImplementation(async ({ data }) => ({ id: 'p1', ...data }));
    const svc = new ProducerService(repo as unknown as ProducerRepository);

    await svc.createForUser('u1', {
      companyName: 'Acme',
      companyType: 'studio',
      city: 'Cairo',
      governorate: 'Cairo',
    });

    expect(repo.create).toHaveBeenCalledTimes(1);
  });

  it('rejects duplicate creation', async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(baseProfile());
    const svc = new ProducerService(repo as unknown as ProducerRepository);
    await expect(
      svc.createForUser('u1', {
        companyName: 'Acme',
        companyType: 'studio',
        city: 'Cairo',
        governorate: 'Cairo',
      }),
    ).rejects.toBeInstanceOf(ProducerProfileExistsError);
  });

  it('updates only provided fields', async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(baseProfile());
    repo.update.mockImplementation(async (id, data) => ({ ...baseProfile(), id, ...data }));
    const svc = new ProducerService(repo as unknown as ProducerRepository);

    const updated = await svc.updateOwn('u1', { website: 'https://example.com' });

    expect(repo.update).toHaveBeenCalledWith('p1', { website: 'https://example.com' });
    expect(updated.website).toBe('https://example.com');
  });

  it('throws NotFound when updating without a profile', async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(null);
    const svc = new ProducerService(repo as unknown as ProducerRepository);
    await expect(svc.updateOwn('u1', { companyName: 'x' })).rejects.toBeInstanceOf(NotFoundError);
  });

  it('returns public view without email/city', async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(baseProfile({ website: 'https://a.test' }));
    const svc = new ProducerService(repo as unknown as ProducerRepository);
    const view = await svc.getPublicView('p1');
    expect(view).toMatchObject({
      id: 'p1',
      companyName: 'Acme',
      governorate: 'Cairo',
      verified: false,
      website: 'https://a.test',
    });
    expect(view).not.toHaveProperty('city');
  });

  it('gives the owner the SAME trust facts the public read shows', async () => {
    // Regression guard: /producers/me used the bare mapper and reported
    // projectsCount 0 with null licence details, while the public route
    // reported the real ones — the same DTO telling two different stories.
    const repo = makeRepo();
    const checked = new Date('2026-06-12T00:00:00Z');
    repo.findByUserId.mockResolvedValue(baseProfile());
    repo.findById.mockResolvedValue(baseProfile());
    repo.findTrustFacts.mockResolvedValue({
      referenceNumber: '4471',
      verifiedAt: checked,
      projectsCount: 7,
    });
    const svc = new ProducerService(repo as unknown as ProducerRepository);

    const own = await svc.getOwnPublicView('u1');
    const pub = await svc.getPublicView('p1');

    expect(own.referenceNumber).toBe('4471');
    expect(own.projectsCount).toBe(7);
    expect(own.verifiedAt).toBe(checked.toISOString());
    expect(own).toEqual(pub);
  });

  describe('getPublicProfile (Credits/Productions refactor)', () => {
    it('returns rich profile with city + memberSince', async () => {
      const repo = makeRepo();
      const created = new Date('2024-06-01T00:00:00Z');
      repo.findById.mockResolvedValue(baseProfile({ createdAt: created }));
      const svc = new ProducerService(repo as unknown as ProducerRepository);

      const profile = await svc.getPublicProfile('p1');

      expect(profile).toMatchObject({
        id: 'p1',
        companyName: 'Acme',
        city: 'Cairo',
        memberSince: created.toISOString(),
      });
    });

    it('throws NotFound for a non-existent producer', async () => {
      const repo = makeRepo();
      repo.findById.mockResolvedValue(null);
      const svc = new ProducerService(repo as unknown as ProducerRepository);
      await expect(svc.getPublicProfile('p1')).rejects.toBeInstanceOf(NotFoundError);
    });

    it('throws NotFound for a soft-deleted producer (do not surface deleted profiles)', async () => {
      const repo = makeRepo();
      repo.findById.mockResolvedValue(
        baseProfile({ deletedAt: new Date('2026-01-01T00:00:00Z') }),
      );
      const svc = new ProducerService(repo as unknown as ProducerRepository);
      await expect(svc.getPublicProfile('p1')).rejects.toBeInstanceOf(NotFoundError);
    });
  });
});
