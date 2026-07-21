import type { EventEmitter2 } from '@nestjs/event-emitter';

import { Events } from '@shared';

import { ForbiddenError, NotFoundError } from '../../common/errors/app-error';
import {
  InvitationExistsError,
  InvitationNotAllowedError,
  InvitationNotPendingError,
} from '../../common/errors/domain-errors';
import type { ApplicationRepository } from '../application/application.repository';
import type { ProducerRepository } from '../producer/producer.repository';
import type { TalentRepository } from '../talent/talent.repository';

import type {
  InvitationRepository,
  InvitationWithEmbeds,
} from './invitation.repository';
import { InvitationService } from './invitation.service';

// =============================================================================
// InvitationService spec — ownership leak guards, open-role gate, talent
// visibility rules, pair conflicts, event emission, decline transitions.
// =============================================================================

const PRODUCER = { id: 'p1', userId: 'u-prod', companyName: 'Mizan Studios' };
const TALENT = {
  id: 't1',
  userId: 'u-talent',
  displayName: 'Sara Test',
  deletedAt: null,
  visibility: 'PUBLIC',
  blockedProducers: [] as string[],
  isMinor: false,
  guardianConsentStatus: null,
};
const OPEN_ROLE = {
  id: 'r1',
  title: 'Lead',
  closedAt: null as Date | null,
  project: { status: 'PUBLISHED', producerId: 'p1', title: 'Cairo Nights' },
};

function makeInvitationRow(
  overrides: Partial<InvitationWithEmbeds> = {},
): InvitationWithEmbeds {
  return {
    id: 'inv1',
    roleId: 'r1',
    talentId: 't1',
    producerId: 'p1',
    note: null,
    status: 'PENDING',
    createdAt: new Date('2026-01-01T10:00:00Z'),
    respondedAt: null,
    role: {
      id: 'r1',
      title: 'Lead',
      projectId: 'proj1',
      category: 'ACTOR',
      payStatus: 'PAID',
      payAmountEgp: 5000,
      project: { title: 'Cairo Nights' },
    },
    producer: { id: 'p1', companyName: 'Mizan Studios', verified: true },
    ...overrides,
  } as InvitationWithEmbeds;
}

function makeService(overrides: {
  role?: typeof OPEN_ROLE | null;
  talent?: typeof TALENT | null;
} = {}) {
  const repo = {
    findByRoleAndTalent: jest.fn().mockResolvedValue(null),
    findRoleForInvite: jest
      .fn()
      .mockResolvedValue(overrides.role === undefined ? OPEN_ROLE : overrides.role),
    findById: jest.fn().mockResolvedValue(makeInvitationRow()),
    create: jest.fn().mockResolvedValue(makeInvitationRow()),
    listPendingForTalent: jest.fn().mockResolvedValue([]),
    decline: jest.fn().mockResolvedValue(undefined),
    markAcceptedByPair: jest.fn(),
  };
  const producers = { findByUserId: jest.fn().mockResolvedValue(PRODUCER) };
  const talents = {
    findByUserId: jest.fn().mockResolvedValue(TALENT),
    findById: jest
      .fn()
      .mockResolvedValue(overrides.talent === undefined ? TALENT : overrides.talent),
  };
  const applications = {
    findByRoleAndTalent: jest.fn().mockResolvedValue(null),
  };
  const events = { emit: jest.fn() };
  const service = new InvitationService(
    repo as unknown as InvitationRepository,
    producers as unknown as ProducerRepository,
    talents as unknown as TalentRepository,
    applications as unknown as ApplicationRepository,
    events as unknown as EventEmitter2,
  );
  return { service, repo, producers, talents, applications, events };
}

const INPUT = { roleId: 'r1', talentId: 't1' };

describe('InvitationService.invite', () => {
  it('creates the invite and notifies the talent', async () => {
    const { service, events } = makeService();
    const view = await service.invite('u-prod', INPUT);
    expect(view.id).toBe('inv1');
    expect(view.role?.projectTitle).toBe('Cairo Nights');
    expect(events.emit).toHaveBeenCalledWith(
      Events.InvitationCreated,
      expect.objectContaining({ recipientUserId: 'u-talent' }),
    );
  });

  it('requires a producer profile', async () => {
    const { service, producers } = makeService();
    producers.findByUserId.mockResolvedValueOnce(null);
    await expect(service.invite('u-x', INPUT)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });

  it("404s on someone else's role (no ownership leak)", async () => {
    const { service } = makeService({
      role: { ...OPEN_ROLE, project: { ...OPEN_ROLE.project, producerId: 'p-other' } },
    });
    await expect(service.invite('u-prod', INPUT)).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it('rejects closed roles', async () => {
    const { service } = makeService({
      role: { ...OPEN_ROLE, closedAt: new Date() },
    });
    await expect(service.invite('u-prod', INPUT)).rejects.toBeInstanceOf(
      InvitationNotAllowedError,
    );
  });

  it('404s when the talent has blocked this producer', async () => {
    const { service } = makeService({
      talent: { ...TALENT, blockedProducers: ['p1'] },
    });
    await expect(service.invite('u-prod', INPUT)).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it('404s for non-PUBLIC talent profiles', async () => {
    const { service } = makeService({
      talent: { ...TALENT, visibility: 'APPLICATIONS_ONLY' },
    });
    await expect(service.invite('u-prod', INPUT)).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it('rejects when the talent already applied', async () => {
    const { service, applications } = makeService();
    applications.findByRoleAndTalent.mockResolvedValueOnce({ id: 'app1' });
    await expect(service.invite('u-prod', INPUT)).rejects.toBeInstanceOf(
      InvitationNotAllowedError,
    );
  });

  it('conflicts on a repeat invite for the same pair', async () => {
    const { service, repo } = makeService();
    repo.findByRoleAndTalent.mockResolvedValueOnce(makeInvitationRow());
    await expect(service.invite('u-prod', INPUT)).rejects.toBeInstanceOf(
      InvitationExistsError,
    );
  });
});

describe('InvitationService.decline', () => {
  it('declines a pending invitation', async () => {
    const { service, repo } = makeService();
    repo.findById
      .mockResolvedValueOnce(makeInvitationRow())
      .mockResolvedValueOnce(makeInvitationRow({ status: 'DECLINED' }));
    const view = await service.decline('u-talent', 'inv1');
    expect(repo.decline).toHaveBeenCalledWith('inv1');
    expect(view.status).toBe('DECLINED');
  });

  it("404s on another talent's invitation", async () => {
    const { service, repo } = makeService();
    repo.findById.mockResolvedValueOnce(makeInvitationRow({ talentId: 't-other' }));
    await expect(service.decline('u-talent', 'inv1')).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it('conflicts when already answered', async () => {
    const { service, repo } = makeService();
    repo.findById.mockResolvedValueOnce(makeInvitationRow({ status: 'ACCEPTED' }));
    await expect(service.decline('u-talent', 'inv1')).rejects.toBeInstanceOf(
      InvitationNotPendingError,
    );
  });
});
