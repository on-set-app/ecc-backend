import type { Project, ProducerProfile, Role } from '@prisma/client';

import type { AddRoleInput } from '@shared';

import { ForbiddenError, NotFoundError } from '../../common/errors/app-error';
import {
  ProducerProfileRequiredError,
  ProjectNotEditableError,
  RoleNotDeletableError,
  RoleNotEditableError,
} from '../../common/errors/domain-errors';
import type { ProducerRepository } from '../producer/producer.repository';

import { ProjectService } from './project.service';
import type { ProjectWithRoles } from './project.mapper';
import type { ProjectRepository } from './project.repository';
import type { RoleRepository } from './role.repository';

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

function makeRoleRepo() {
  return {
    findByIdWithProject: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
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

function makeRoleRow(overrides: Partial<Role> = {}): Role {
  return {
    id: 'r1',
    projectId: 'pr1',
    titleAr: 'بطل أول',
    titleEn: null,
    headcount: 1,
    gender: 'MALE',
    ageMin: 25,
    ageMax: 35,
    category: 'ACTOR',
    requiredSkills: [],
    dialects: ['EGYPTIAN'],
    payStatus: 'PAID',
    payAmountEgp: 50000,
    descriptionAr: 'دور رئيسي محوري للقصة.',
    descriptionEn: null,
    closedAt: null,
    createdAt: new Date('2026-05-01T00:00:00Z'),
    ...overrides,
  } as Role;
}

function makeService(profile: Partial<ProducerProfile> | null = { id: 'p1', userId: 'u1' }) {
  const repo = makeRepo();
  const roleRepo = makeRoleRepo();
  const producers = makeProducerRepo(profile);
  const svc = new ProjectService(
    repo as unknown as ProjectRepository,
    roleRepo as unknown as RoleRepository,
    producers as unknown as ProducerRepository,
  );
  return { svc, repo, roleRepo, producers };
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
    repo.create.mockResolvedValue(withRoles(makeProjectRow()));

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
    repo.create.mockResolvedValue(withRoles(makeProjectRow()));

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

// =============================================================================
// Merged-state shoot-date validation (Sprint 2 hardening of Sprint 1 patch)
// =============================================================================

describe('ProjectService.update — merged shoot-date validation', () => {
  // The Zod refine on UpdateProjectInput only catches mismatches when BOTH
  // dates are in the same patch. A producer who first sets shootStart in
  // patch A, then shootEnd in patch B, can land an invalid pair unless we
  // re-validate against the merged DB state inside the service.
  it('rejects a patch whose shootEnd is before the existing shootStart in DB', async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ shootStart: new Date('2026-06-15T00:00:00Z') })),
    );

    await expect(
      svc.update('u1', 'pr1', { shootEnd: '2026-06-01T00:00:00Z' }),
    ).rejects.toBeInstanceOf(ProjectNotEditableError);
    expect(repo.update).not.toHaveBeenCalled();
  });

  it('rejects a patch whose shootStart is after the existing shootEnd in DB', async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ shootEnd: new Date('2026-06-15T00:00:00Z') })),
    );

    await expect(
      svc.update('u1', 'pr1', { shootStart: '2026-07-01T00:00:00Z' }),
    ).rejects.toBeInstanceOf(ProjectNotEditableError);
    expect(repo.update).not.toHaveBeenCalled();
  });

  it('allows a patch that clears shootStart even if existing shootEnd would be orphaned', async () => {
    // Clearing one end of the range is always safe — the constraint is
    // "end >= start when both present", not "both must be set".
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(
        makeProjectRow({
          shootStart: new Date('2026-06-15T00:00:00Z'),
          shootEnd: new Date('2026-06-20T00:00:00Z'),
        }),
      ),
    );
    repo.update.mockResolvedValue(withRoles(makeProjectRow()));

    await svc.update('u1', 'pr1', { shootStart: null });

    expect(repo.update).toHaveBeenCalledWith('pr1', { shootStart: null });
  });

  it('allows a patch that updates one end of the range to a still-valid value', async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(
        makeProjectRow({
          shootStart: new Date('2026-06-15T00:00:00Z'),
          shootEnd: new Date('2026-06-20T00:00:00Z'),
        }),
      ),
    );
    repo.update.mockResolvedValue(withRoles(makeProjectRow()));

    await svc.update('u1', 'pr1', { shootEnd: '2026-06-25T00:00:00Z' });

    expect(repo.update).toHaveBeenCalled();
  });
});

// =============================================================================
// Role mutations — Sprint 2
// -----------------------------------------------------------------------------
// addRole / updateRole / deleteRole all flow through the parent project for
// ownership + state-machine guards. Sprint 2 only allows mutations on DRAFT
// projects; PUBLISHED freezes everything; PENDING_REVIEW locks the producer
// out while admin acts; CLOSED + REJECTED are terminal-ish until Sprint 3
// wires the REJECTED → DRAFT auto-bump.
// =============================================================================

const validAddRoleInput: AddRoleInput = {
  titleAr: 'بطل أول',
  headcount: 1,
  category: 'ACTOR',
  requiredSkills: [],
  dialects: ['EGYPTIAN'],
  payStatus: 'PAID',
  payAmountEgp: 50000,
  descriptionAr: 'دور رئيسي محوري للقصة.',
};

describe('ProjectService.addRole', () => {
  it('attaches a role to a DRAFT project the actor owns', async () => {
    const { svc, repo, roleRepo, producers } = makeService();
    repo.findById.mockResolvedValue(withRoles(makeProjectRow()));
    roleRepo.create.mockResolvedValue(makeRoleRow());

    const view = await svc.addRole('u1', 'pr1', validAddRoleInput);

    expect(view.id).toBe('r1');
    expect(view.titleAr).toBe('بطل أول');
    expect(producers.findByUserId).toHaveBeenCalledWith('u1');
    expect(roleRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        project: { connect: { id: 'pr1' } },
        titleAr: validAddRoleInput.titleAr,
        category: 'ACTOR',
        payStatus: 'PAID',
        payAmountEgp: 50000,
      }),
    );
  });

  it('rejects ADD when project is PENDING_REVIEW', async () => {
    const { svc, repo, roleRepo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: 'PENDING_REVIEW' })),
    );

    await expect(svc.addRole('u1', 'pr1', validAddRoleInput)).rejects.toBeInstanceOf(
      ProjectNotEditableError,
    );
    expect(roleRepo.create).not.toHaveBeenCalled();
  });

  it('rejects ADD when project is PUBLISHED (frozen)', async () => {
    const { svc, repo, roleRepo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: 'PUBLISHED', rolesFrozen: true })),
    );

    await expect(svc.addRole('u1', 'pr1', validAddRoleInput)).rejects.toBeInstanceOf(
      ProjectNotEditableError,
    );
    expect(roleRepo.create).not.toHaveBeenCalled();
  });

  it('rejects ADD when DRAFT but rolesFrozen flag is set (defensive)', async () => {
    // The status guard and the rolesFrozen guard are independent — even if a
    // project somehow ends up in DRAFT with rolesFrozen=true, the OR-form
    // condition must still block. Anchors the defensive branch so a
    // refactor that drops the rolesFrozen check would fail this spec.
    const { svc, repo, roleRepo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: 'DRAFT', rolesFrozen: true })),
    );

    await expect(svc.addRole('u1', 'pr1', validAddRoleInput)).rejects.toBeInstanceOf(
      ProjectNotEditableError,
    );
    expect(roleRepo.create).not.toHaveBeenCalled();
  });

  it('rejects ADD when project is CLOSED', async () => {
    const { svc, repo, roleRepo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: 'CLOSED' })),
    );

    await expect(svc.addRole('u1', 'pr1', validAddRoleInput)).rejects.toBeInstanceOf(
      ProjectNotEditableError,
    );
    expect(roleRepo.create).not.toHaveBeenCalled();
  });

  it('rejects ADD when project is REJECTED — Sprint 3 will auto-bump to DRAFT', async () => {
    const { svc, repo, roleRepo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ status: 'REJECTED' })),
    );

    await expect(svc.addRole('u1', 'pr1', validAddRoleInput)).rejects.toBeInstanceOf(
      ProjectNotEditableError,
    );
    expect(roleRepo.create).not.toHaveBeenCalled();
  });

  it('throws NotFoundError when project belongs to a different producer (no leak)', async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(
      withRoles(makeProjectRow({ producerId: 'p-other' })),
    );

    await expect(svc.addRole('u1', 'pr1', validAddRoleInput)).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it('throws ForbiddenError when actor has no producer profile', async () => {
    const { svc } = makeService(null);
    await expect(svc.addRole('u1', 'pr1', validAddRoleInput)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });

  it('throws NotFoundError when project does not exist', async () => {
    const { svc, repo } = makeService();
    repo.findById.mockResolvedValue(null);
    await expect(svc.addRole('u1', 'pr1', validAddRoleInput)).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});

describe('ProjectService.updateRole', () => {
  it('patches a role on a DRAFT project the actor owns', async () => {
    const { svc, roleRepo } = makeService();
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow(),
      project: makeProjectRow(),
    });
    roleRepo.update.mockResolvedValue(
      makeRoleRow({ titleAr: 'بطل أول معدل' }),
    );

    const view = await svc.updateRole('u1', 'r1', { titleAr: 'بطل أول معدل' });

    expect(view.titleAr).toBe('بطل أول معدل');
    expect(roleRepo.update).toHaveBeenCalledWith('r1', { titleAr: 'بطل أول معدل' });
  });

  it('rejects PATCH on a role whose parent project is PUBLISHED', async () => {
    const { svc, roleRepo } = makeService();
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow(),
      project: makeProjectRow({ status: 'PUBLISHED', rolesFrozen: true }),
    });

    await expect(
      svc.updateRole('u1', 'r1', { titleAr: 'late edit' }),
    ).rejects.toBeInstanceOf(RoleNotEditableError);
    expect(roleRepo.update).not.toHaveBeenCalled();
  });

  it('rejects PATCH on a role whose parent project is PENDING_REVIEW', async () => {
    const { svc, roleRepo } = makeService();
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow(),
      project: makeProjectRow({ status: 'PENDING_REVIEW' }),
    });

    await expect(
      svc.updateRole('u1', 'r1', { titleAr: 'late edit' }),
    ).rejects.toBeInstanceOf(RoleNotEditableError);
  });

  it('rejects PATCH when rolesFrozen flag is set even if status is DRAFT (defensive)', async () => {
    // A DRAFT project with rolesFrozen=true shouldn't actually exist — but
    // if the flag is set, honor it. Cheap, surface-level invariant guard.
    const { svc, roleRepo } = makeService();
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow(),
      project: makeProjectRow({ status: 'DRAFT', rolesFrozen: true }),
    });

    await expect(
      svc.updateRole('u1', 'r1', { titleAr: 'x' }),
    ).rejects.toBeInstanceOf(RoleNotEditableError);
  });

  it('rejects when the new payStatus is non-PAID but DB still has payAmountEgp set and patch does not clear it', async () => {
    // The within-patch refine catches `{ payStatus: 'UNPAID', payAmountEgp: 100 }`.
    // The merged-state check here catches `{ payStatus: 'UNPAID' }` when DB
    // already has payAmountEgp=50000 — service must require an explicit null.
    const { svc, roleRepo } = makeService();
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow({ payStatus: 'PAID', payAmountEgp: 50000 }),
      project: makeProjectRow(),
    });

    await expect(
      svc.updateRole('u1', 'r1', { payStatus: 'UNPAID' }),
    ).rejects.toBeInstanceOf(RoleNotEditableError);
  });

  it('accepts payStatus flip when the patch also clears payAmountEgp', async () => {
    const { svc, roleRepo } = makeService();
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow({ payStatus: 'PAID', payAmountEgp: 50000 }),
      project: makeProjectRow(),
    });
    roleRepo.update.mockResolvedValue(
      makeRoleRow({ payStatus: 'UNPAID', payAmountEgp: null }),
    );

    await svc.updateRole('u1', 'r1', { payStatus: 'UNPAID', payAmountEgp: null });

    expect(roleRepo.update).toHaveBeenCalledWith('r1', {
      payStatus: 'UNPAID',
      payAmountEgp: null,
    });
  });

  it('throws NotFoundError when role belongs to a different producer (no leak)', async () => {
    const { svc, roleRepo } = makeService();
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow(),
      project: makeProjectRow({ producerId: 'p-other' }),
    });

    await expect(
      svc.updateRole('u1', 'r1', { titleAr: 'x' }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('throws ForbiddenError when actor has no producer profile', async () => {
    const { svc } = makeService(null);
    await expect(svc.updateRole('u1', 'r1', { titleAr: 'x' })).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });

  it('throws NotFoundError when role does not exist', async () => {
    const { svc, roleRepo } = makeService();
    roleRepo.findByIdWithProject.mockResolvedValue(null);
    await expect(svc.updateRole('u1', 'r1', { titleAr: 'x' })).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it('rejects merged ageMin/ageMax inversion (patch ageMax < DB ageMin)', async () => {
    const { svc, roleRepo } = makeService();
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow({ ageMin: 30, ageMax: 40 }),
      project: makeProjectRow(),
    });

    await expect(
      svc.updateRole('u1', 'r1', { ageMax: 25 }),
    ).rejects.toBeInstanceOf(RoleNotEditableError);
  });
});

describe('ProjectService.deleteRole', () => {
  it('hard-deletes a role on a DRAFT project the actor owns', async () => {
    const { svc, roleRepo } = makeService();
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow(),
      project: makeProjectRow(),
    });
    roleRepo.delete.mockResolvedValue(undefined);

    await svc.deleteRole('u1', 'r1');

    expect(roleRepo.delete).toHaveBeenCalledWith('r1');
  });

  it('rejects DELETE on PENDING_REVIEW (admin must act, role data is in flight)', async () => {
    const { svc, roleRepo } = makeService();
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow(),
      project: makeProjectRow({ status: 'PENDING_REVIEW' }),
    });

    await expect(svc.deleteRole('u1', 'r1')).rejects.toBeInstanceOf(
      RoleNotDeletableError,
    );
    expect(roleRepo.delete).not.toHaveBeenCalled();
  });

  it('rejects DELETE on PUBLISHED — must use close-role instead (Sprint 4)', async () => {
    const { svc, roleRepo } = makeService();
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow(),
      project: makeProjectRow({ status: 'PUBLISHED', rolesFrozen: true }),
    });

    await expect(svc.deleteRole('u1', 'r1')).rejects.toBeInstanceOf(
      RoleNotDeletableError,
    );
  });

  it('rejects DELETE on CLOSED', async () => {
    const { svc, roleRepo } = makeService();
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow(),
      project: makeProjectRow({ status: 'CLOSED' }),
    });

    await expect(svc.deleteRole('u1', 'r1')).rejects.toBeInstanceOf(
      RoleNotDeletableError,
    );
  });

  it('throws NotFoundError when role belongs to a different producer (no leak)', async () => {
    const { svc, roleRepo } = makeService();
    roleRepo.findByIdWithProject.mockResolvedValue({
      ...makeRoleRow(),
      project: makeProjectRow({ producerId: 'p-other' }),
    });

    await expect(svc.deleteRole('u1', 'r1')).rejects.toBeInstanceOf(NotFoundError);
  });

  it('throws ForbiddenError when actor has no producer profile', async () => {
    const { svc } = makeService(null);
    await expect(svc.deleteRole('u1', 'r1')).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('throws NotFoundError when role does not exist', async () => {
    const { svc, roleRepo } = makeService();
    roleRepo.findByIdWithProject.mockResolvedValue(null);
    await expect(svc.deleteRole('u1', 'r1')).rejects.toBeInstanceOf(NotFoundError);
  });
});
