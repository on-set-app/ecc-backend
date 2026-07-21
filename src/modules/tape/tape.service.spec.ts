import type { EventEmitter2 } from '@nestjs/event-emitter';

import { Events } from '@shared';

import { ForbiddenError, NotFoundError } from '../../common/errors/app-error';
import {
  MediaUploadMismatchError,
  TapeRequestExistsError,
  TapeRequestInvalidTransitionError,
  TapeRequestNotAllowedError,
} from '../../common/errors/domain-errors';
import type { R2Service } from '../../infra/media/r2.service';
import type { ProducerRepository } from '../producer/producer.repository';
import type { TalentRepository } from '../talent/talent.repository';

import {
  type TapeRequestRepository,
  type TapeRequestWithEmbeds,
} from './tape.repository';
import { TapeService } from './tape.service';

// =============================================================================
// TapeService spec — ownership leak guards, application-state gate, single
// open request, key-prefix ownership on submit, sanitized decline reasons,
// cancel transitions, participant-only reads, event emission.
// =============================================================================

const PRODUCER = { id: 'p1', userId: 'u-prod', companyName: 'Mizan Studios' };
const TALENT = { id: 't1', userId: 'u-talent', displayName: 'Sara Test' };

const APPLICATION = {
  id: 'app1',
  status: 'SUBMITTED',
  talentId: 't1',
  role: {
    id: 'r1',
    title: 'Lead',
    project: { title: 'Cairo Nights', producerId: 'p1' },
  },
  talent: { userId: 'u-talent', displayName: 'Sara Test' },
};

const PARTICIPANTS = {
  id: 'app1',
  talent: { userId: 'u-talent' },
  role: { project: { producer: { userId: 'u-prod' } } },
};

function makeTapeRow(
  overrides: Partial<TapeRequestWithEmbeds> = {},
): TapeRequestWithEmbeds {
  return {
    id: 'tr1',
    applicationId: 'app1',
    talentId: 't1',
    producerId: 'p1',
    instructions: 'Read scene 4, medium shot, neutral background.',
    sides: null,
    dueAt: null,
    status: 'REQUESTED',
    videoUrl: null,
    thumbUrl: null,
    durationMs: null,
    declineReason: null,
    createdAt: new Date('2026-01-01T10:00:00Z'),
    submittedAt: null,
    declinedAt: null,
    cancelledAt: null,
    application: {
      role: {
        id: 'r1',
        title: 'Lead',
        projectId: 'proj1',
        project: { title: 'Cairo Nights' },
      },
    },
    producer: {
      id: 'p1',
      companyName: 'Mizan Studios',
      verified: true,
      userId: 'u-prod',
    },
    talent: {
      id: 't1',
      displayName: 'Sara Test',
      userId: 'u-talent',
      mediaAssets: [],
    },
    ...overrides,
  } as TapeRequestWithEmbeds;
}

function makeService(overrides: {
  application?: typeof APPLICATION | null;
  request?: TapeRequestWithEmbeds | null;
} = {}) {
  const repo = {
    findApplicationForTape: jest
      .fn()
      .mockResolvedValue(
        overrides.application === undefined ? APPLICATION : overrides.application,
      ),
    findApplicationParticipants: jest.fn().mockResolvedValue(PARTICIPANTS),
    findRequestedByApplication: jest.fn().mockResolvedValue(null),
    findById: jest
      .fn()
      .mockResolvedValue(
        overrides.request === undefined ? makeTapeRow() : overrides.request,
      ),
    create: jest.fn().mockResolvedValue(makeTapeRow()),
    update: jest.fn().mockImplementation((_id: string, data: object) =>
      Promise.resolve(makeTapeRow(data as Partial<TapeRequestWithEmbeds>)),
    ),
    listRequestedForTalent: jest.fn().mockResolvedValue([]),
    listByApplication: jest.fn().mockResolvedValue([makeTapeRow()]),
  };
  const producers = { findByUserId: jest.fn().mockResolvedValue(PRODUCER) };
  const talents = { findByUserId: jest.fn().mockResolvedValue(TALENT) };
  const r2 = {
    publicUrlFor: jest.fn((key: string) => `https://cdn.test/${key}`),
  };
  const events = { emit: jest.fn() };
  const service = new TapeService(
    repo as unknown as TapeRequestRepository,
    producers as unknown as ProducerRepository,
    talents as unknown as TalentRepository,
    r2 as unknown as R2Service,
    events as unknown as EventEmitter2,
  );
  return { service, repo, producers, talents, r2, events };
}

const CREATE_INPUT = { instructions: 'Read scene 4, medium shot.' };

describe('TapeService.create', () => {
  it('creates the request and notifies the talent', async () => {
    const { service, events } = makeService();
    const view = await service.create('u-prod', 'app1', CREATE_INPUT);
    expect(view.id).toBe('tr1');
    expect(view.role?.projectTitle).toBe('Cairo Nights');
    expect(events.emit).toHaveBeenCalledWith(
      Events.TapeRequestCreated,
      expect.objectContaining({
        tapeRequestId: 'tr1',
        applicationId: 'app1',
        recipientUserId: 'u-talent',
      }),
    );
  });

  it('converts dueAt to a Date and passes sides through', async () => {
    const { service, repo } = makeService();
    await service.create('u-prod', 'app1', {
      ...CREATE_INPUT,
      sides: 'INT. CAFE — DAY',
      dueAt: '2026-08-01T12:00:00.000Z',
    });
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        sides: 'INT. CAFE — DAY',
        dueAt: new Date('2026-08-01T12:00:00.000Z'),
      }),
    );
  });

  it('requires a producer profile', async () => {
    const { service, producers } = makeService();
    producers.findByUserId.mockResolvedValueOnce(null);
    await expect(
      service.create('u-x', 'app1', CREATE_INPUT),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("404s on another producer's application (no ownership leak)", async () => {
    const { service } = makeService({
      application: {
        ...APPLICATION,
        role: {
          ...APPLICATION.role,
          project: { ...APPLICATION.role.project, producerId: 'p-other' },
        },
      },
    });
    await expect(
      service.create('u-prod', 'app1', CREATE_INPUT),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('rejects applications outside SUBMITTED/SHORTLISTED', async () => {
    const { service } = makeService({
      application: { ...APPLICATION, status: 'REJECTED' },
    });
    await expect(
      service.create('u-prod', 'app1', CREATE_INPUT),
    ).rejects.toBeInstanceOf(TapeRequestNotAllowedError);
  });

  it('conflicts when a REQUESTED tape request is already open', async () => {
    const { service, repo } = makeService();
    repo.findRequestedByApplication.mockResolvedValueOnce(makeTapeRow());
    await expect(
      service.create('u-prod', 'app1', CREATE_INPUT),
    ).rejects.toBeInstanceOf(TapeRequestExistsError);
  });
});

describe('TapeService.submit', () => {
  const SUBMIT_INPUT = {
    tapeKey: 'talent/t1/tape/01ABC.mp4',
    thumbKey: 'talent/t1/thumb/01DEF.jpg',
    durationMs: 45_000,
  };

  it('persists public URLs + duration and notifies the producer', async () => {
    const { service, repo, events } = makeService();
    const view = await service.submit('u-talent', 'tr1', SUBMIT_INPUT);
    expect(repo.update).toHaveBeenCalledWith(
      'tr1',
      expect.objectContaining({
        status: 'SUBMITTED',
        videoUrl: 'https://cdn.test/talent/t1/tape/01ABC.mp4',
        thumbUrl: 'https://cdn.test/talent/t1/thumb/01DEF.jpg',
        durationMs: 45_000,
        submittedAt: expect.any(Date),
      }),
    );
    expect(view.status).toBe('SUBMITTED');
    expect(events.emit).toHaveBeenCalledWith(
      Events.TapeRequestSubmitted,
      expect.objectContaining({ recipientUserId: 'u-prod' }),
    );
  });

  it("rejects a tape key outside the talent's tape/ prefix", async () => {
    const { service } = makeService();
    await expect(
      service.submit('u-talent', 'tr1', {
        ...SUBMIT_INPUT,
        tapeKey: 'talent/t-other/tape/01ABC.mp4',
      }),
    ).rejects.toBeInstanceOf(MediaUploadMismatchError);
  });

  it("rejects a thumb key outside the talent's thumb/ prefix", async () => {
    const { service } = makeService();
    await expect(
      service.submit('u-talent', 'tr1', {
        ...SUBMIT_INPUT,
        thumbKey: 'talent/t-other/thumb/01DEF.jpg',
      }),
    ).rejects.toBeInstanceOf(MediaUploadMismatchError);
  });

  it("404s on another talent's tape request", async () => {
    const { service } = makeService({
      request: makeTapeRow({ talentId: 't-other' }),
    });
    await expect(
      service.submit('u-talent', 'tr1', SUBMIT_INPUT),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('conflicts when the request already left REQUESTED', async () => {
    const { service } = makeService({
      request: makeTapeRow({ status: 'CANCELLED' }),
    });
    await expect(
      service.submit('u-talent', 'tr1', SUBMIT_INPUT),
    ).rejects.toBeInstanceOf(TapeRequestInvalidTransitionError);
  });
});

describe('TapeService.decline', () => {
  it('declines with a sanitized reason and notifies the producer', async () => {
    const { service, repo, events } = makeService();
    await service.decline('u-talent', 'tr1', {
      reason: 'Not available, call me on 01012345678',
    });
    const updateArg = repo.update.mock.calls[0][1] as {
      status: string;
      declineReason: string;
    };
    expect(updateArg.status).toBe('DECLINED');
    expect(updateArg.declineReason).not.toContain('01012345678');
    expect(updateArg.declineReason).toContain('[hidden]');
    expect(events.emit).toHaveBeenCalledWith(
      Events.TapeRequestDeclined,
      expect.objectContaining({
        recipientUserId: 'u-prod',
        reason: expect.not.stringContaining('01012345678'),
      }),
    );
  });

  it('declines without a reason', async () => {
    const { service, repo, events } = makeService();
    await service.decline('u-talent', 'tr1', {});
    expect(repo.update).toHaveBeenCalledWith(
      'tr1',
      expect.objectContaining({ status: 'DECLINED', declineReason: null }),
    );
    expect(events.emit).toHaveBeenCalledWith(
      Events.TapeRequestDeclined,
      expect.not.objectContaining({ reason: expect.anything() }),
    );
  });

  it('conflicts when already answered', async () => {
    const { service } = makeService({
      request: makeTapeRow({ status: 'SUBMITTED' }),
    });
    await expect(
      service.decline('u-talent', 'tr1', {}),
    ).rejects.toBeInstanceOf(TapeRequestInvalidTransitionError);
  });
});

describe('TapeService.cancel', () => {
  it('cancels a REQUESTED tape request and notifies the talent', async () => {
    const { service, repo, events } = makeService();
    const view = await service.cancel('u-prod', 'tr1');
    expect(repo.update).toHaveBeenCalledWith(
      'tr1',
      expect.objectContaining({
        status: 'CANCELLED',
        cancelledAt: expect.any(Date),
      }),
    );
    expect(view.status).toBe('CANCELLED');
    expect(events.emit).toHaveBeenCalledWith(
      Events.TapeRequestCancelled,
      expect.objectContaining({ recipientUserId: 'u-talent' }),
    );
  });

  it("404s on another producer's tape request", async () => {
    const { service } = makeService({
      request: makeTapeRow({ producerId: 'p-other' }),
    });
    await expect(service.cancel('u-prod', 'tr1')).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it('conflicts when the request already left REQUESTED', async () => {
    const { service } = makeService({
      request: makeTapeRow({ status: 'DECLINED' }),
    });
    await expect(service.cancel('u-prod', 'tr1')).rejects.toBeInstanceOf(
      TapeRequestInvalidTransitionError,
    );
  });
});

describe('TapeService.listForApplication', () => {
  it('returns rows for the talent participant', async () => {
    const { service } = makeService();
    const rows = await service.listForApplication('u-talent', 'app1');
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe('tr1');
  });

  it('returns rows for the producer participant', async () => {
    const { service } = makeService();
    const rows = await service.listForApplication('u-prod', 'app1');
    expect(rows).toHaveLength(1);
  });

  it('404s for non-participants', async () => {
    const { service } = makeService();
    await expect(
      service.listForApplication('u-stranger', 'app1'),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('404s for missing applications', async () => {
    const { service, repo } = makeService();
    repo.findApplicationParticipants.mockResolvedValueOnce(null);
    await expect(
      service.listForApplication('u-talent', 'app-x'),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe('TapeService.listMine', () => {
  it('requires a talent profile', async () => {
    const { service, talents } = makeService();
    talents.findByUserId.mockResolvedValueOnce(null);
    await expect(
      service.listMine('u-x', { limit: 20 }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('pages open requests newest first', async () => {
    const { service, repo } = makeService();
    repo.listRequestedForTalent.mockResolvedValueOnce([
      makeTapeRow({ id: 'tr2' }),
      makeTapeRow({ id: 'tr1' }),
    ]);
    const result = await service.listMine('u-talent', { limit: 1 });
    expect(result.items).toHaveLength(1);
    expect(result.items[0].id).toBe('tr2');
    expect(result.nextCursor).not.toBeNull();
  });
});
