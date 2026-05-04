import type { Project, ProducerProfile, Role } from '@prisma/client';

import { ForbiddenError, NotFoundError } from '../../common/errors/app-error';
import {
  ProducerProfileRequiredError,
  ProjectNotEditableError,
} from '../../common/errors/domain-errors';
import type { ProducerRepository } from '../producer/producer.repository';

import { ProjectService } from './project.service';
import type { ProjectWithRoles } from './project.mapper';
import type { ProjectRepository } from './project.repository';

// =============================================================================
// Mock factories — same shape as verification.service.spec, in keeping with
// the established pattern: explicit factory functions, not Jest auto-mocking.
// =============================================================================

function makeRepo() {
  return {
    findById: jest.fn(),
    listForProducer: jest.fn(),
    listForAdmin: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
  };
}

function makeProducerRepo(profile: Partial<ProducerProfile> | null = { id: 'p1', userId: 'u1' }) {
  return {
    findByUserId: jest.fn().mockResolvedValue(profile),
    findById: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
  };
}

function makeProjectRow(overrides: Partial<Project> = {}): Project {
  return {
    id: 'pr1',
    producerId: 'p1',
    titleAr: 'تجربة أداء',
    titleEn: null,
    type: 'FILM',
    descriptionAr: 'وصف للمشروع تجريبي للاختبار.',
    descriptionEn: null,
    shootStart: null,
    shootEnd: null,
    city: 'Cairo',
    governorate: 'Cairo',
    status: 'DRAFT',
    moderatedAt: null,
    moderatedBy: null,
    rejectionReason: null,
    rolesFrozen: false,
    createdAt: new Date('2026-05-01T00:00:00Z'),
    updatedAt: new Date('2026-05-01T00:00:00Z'),
    deletedAt: null,
    ...overrides,
  } as Project;
}

function withRoles(p: Project, roles: Role[] = []): ProjectWithRoles {
  return { ...p, roles } as ProjectWithRoles;
}

function makeService(profile: Partial<ProducerProfile> | null = { id: 'p1', userId: 'u1' }) {
  const repo = makeRepo();
  const producers = makeProducerRepo(profile);
  const svc = new ProjectService(
    repo as unknown as ProjectRepository,
    producers as unknown as ProducerRepository,
  );
  return { svc, repo, producers };
}

const validInput = {
  titleAr: 'تجربة أداء',
  type: 'FILM' as const,
  descriptionAr: 'وصف للمشروع تجريبي للاختبار.',
  city: 'Cairo',
  governorate: 'Cairo',
};

describe('ProjectService.createForUser', () => {
  it('creates a DRAFT for a producer with a profile', async () => {
    const { svc, repo, producers } = makeService();
    repo.create.mockResolvedValue(makeProjectRow());

    const view = await svc.createForUser('u1', validInput);

    expect(view.id).toBe('pr1');
    expect(view.status).toBe('DRAFT');
    expect(view.producerId).toBe('p1');
    expect(producers.findByUserId).toHaveBeenCalledWith('u1');
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        producer: { connect: { id: 'p1' } },
        titleAr: validInput.titleAr,
        type: 'FILM',
      }),
    );
  });

  it('throws PRODUCER_PROFILE_REQUIRED when the user has no producer profile', async () => {
    const { svc, repo } = makeService(null);

    await expect(svc.createForUser('u1', validInput)).rejects.toBeInstanceOf(
      ProducerProfileRequiredError,
    );
    expect(repo.create).not.toHaveBeenCalled();
  });

  it('does NOT require the producer to be verified at create-time', async () => {
    // Verification is enforced at submit, not create — keeps onboarding
    // frictionless. This test guards against a regression where someone
    // hoists the verified check up to create.
    const { svc, repo } = makeService({ id: 'p1', userId: 'u1', verified: false });
    repo.create.mockResolvedValue(makeProjectRow());

    const view = await svc.createForUser('u1', validInput);

    expect(view.status).toBe('DRAFT');
    expect(repo.create).toHaveBeenCalled();
  });
});

describe('ProjectService.update', () => {
  it('patches a DRAFT project the actor owns', async () => {
    const { svc, repo, producers } = makeService();
    repo.findById.mockResolvedValue(withRoles(makeProjectRow()));
    repo.update.mockResolvedValue(
      withRoles(makeProjectRow({ titleAr: 'عنوان جديد' })),
    );

    const view = await svc.update('u1', 'pr1', { titleAr: 'عنوان جديد' });

    expect(view.titleAr).toBe('عنوان جديد');
    expect(producers.findByUserId).toHaveBeenCalled();
    expect(repo.update).toHaveBeenCalledWith('pr1', { titleAr: 'عنوان جديد' });
  });

  it('throws PROJECT_NOT_EDITABLE on PENDING_REVIEW', async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: 'PENDING_REVIEW' })),
    );

    await expect(svc.update('u1', 'pr1', { titleAr: 'late edit' })).rejects.toBeInstanceOf(
      ProjectNotEditableError,
    );
    expect(repo.update).not.toHaveBeenCalled();
  });

  it('throws PROJECT_NOT_EDITABLE on PUBLISHED', async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: 'PUBLISHED' })),
    );

    await expect(svc.update('u1', 'pr1', { titleAr: 'late edit' })).rejects.toBeInstanceOf(
      ProjectNotEditableError,
    );
  });

  it('throws PROJECT_NOT_EDITABLE on CLOSED', async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: 'CLOSED' })),
    );

    await expect(svc.update('u1', 'pr1', { titleAr: 'late edit' })).rejects.toBeInstanceOf(
      ProjectNotEditableError,
    );
  });

  it('throws PROJECT_NOT_EDITABLE on REJECTED — current behavior; Sprint 3 will auto-bump to DRAFT', async () => {
    // Defensive anchor: when Sprint 3 wires the REJECTED → DRAFT auto-bump
    // semantics, this spec must be flipped. Until then, REJECTED is locked
    // alongside the other terminal/in-flight statuses.
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: 'REJECTED' })),
    );

    await expect(svc.update('u1', 'pr1', { titleAr: 'fix and retry' })).rejects.toBeInstanceOf(
      ProjectNotEditableError,
    );
  });

  it('throws NotFoundError when the project does not exist', async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(null);

    await expect(svc.update('u1', 'pr1', { titleAr: 'x' })).rejects.toBeInstanceOf(NotFoundError);
  });

  it('throws NotFoundError when the project belongs to a different producer', async () => {
    // Surface as 404 not 403 so we do not leak existence of other producers' drafts.
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ producerId: 'p-other' })),
    );

    await expect(svc.update('u1', 'pr1', { titleAr: 'x' })).rejects.toBeInstanceOf(NotFoundError);
  });

  it('throws ForbiddenError when the actor has no producer profile', async () => {
    const { svc } = makeService(null);

    await expect(svc.update('u1', 'pr1', { titleAr: 'x' })).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });

  it('translates explicit nulls into Prisma updates that clear the column', async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(withRoles(makeProjectRow()));
    repo.update.mockResolvedValue(withRoles(makeProjectRow()));

    await svc.update('u1', 'pr1', { shootStart: null, shootEnd: null });

    expect(repo.update).toHaveBeenCalledWith('pr1', { shootStart: null, shootEnd: null });
  });
});

describe('ProjectService.listMine', () => {
  it('returns the producer-scoped list, optionally filtered by status', async () => {
    const { svc, repo } = makeService();
    repo.listForProducer.mockResolvedValue([
      withRoles(makeProjectRow({ id: 'pr1' })),
      withRoles(makeProjectRow({ id: 'pr2', status: 'PUBLISHED' })),
    ]);

    const list = await svc.listMine('u1', { status: undefined });

    expect(list).toHaveLength(2);
    expect(repo.listForProducer).toHaveBeenCalledWith('p1', { status: undefined });
  });

  it('passes the status filter through', async () => {
    const { svc, repo } = makeService();
    repo.listForProducer.mockResolvedValue([]);
    await svc.listMine('u1', { status: 'PUBLISHED' });
    expect(repo.listForProducer).toHaveBeenCalledWith('p1', { status: 'PUBLISHED' });
  });

  it('throws PRODUCER_PROFILE_REQUIRED when no producer profile', async () => {
    const { svc } = makeService(null);
    await expect(svc.listMine('u1', { status: undefined })).rejects.toBeInstanceOf(
      ProducerProfileRequiredError,
    );
  });
});

describe('ProjectService.getOne', () => {
  // Sprint 1 surface is owner-only. PublicProjectController in Sprint 3 will
  // own the "anyone can read PUBLISHED + CLOSED" path with its own service
  // method exercised by real production traffic.

  it('returns the project to its owner regardless of status', async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: 'DRAFT' })),
    );
    const view = await svc.getOne('u1', 'pr1');
    expect(view.id).toBe('pr1');
  });

  it('returns the project to its owner even for terminal/locked statuses', async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: 'PUBLISHED' })),
    );
    const view = await svc.getOne('u1', 'pr1');
    expect(view.status).toBe('PUBLISHED');
  });

  it('throws NotFoundError when the project belongs to a different producer (no existence leak)', async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: 'PUBLISHED', producerId: 'p-other' })),
    );
    await expect(svc.getOne('u1', 'pr1')).rejects.toBeInstanceOf(NotFoundError);
  });

  it('throws ForbiddenError when the actor has no producer profile', async () => {
    const { svc } = makeService(null);
    await expect(svc.getOne('u1', 'pr1')).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('throws NotFoundError for a missing project', async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(null);
    await expect(svc.getOne('u1', 'pr1')).rejects.toBeInstanceOf(NotFoundError);
  });
});
