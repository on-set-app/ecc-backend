import type { Verification } from '@prisma/client';

import { NotFoundError } from '../../common/errors/app-error';
import {
  VerificationNotPendingError,
  VerificationPendingExistsError,
} from '../../common/errors/domain-errors';
import type { PrismaService } from '../../infra/prisma/prisma.service';

import { VerificationService } from './verification.service';
import type { VerificationRepository } from './verification.repository';

function makeRepo() {
  return {
    create: jest.fn(),
    findById: jest.fn(),
    listForUser: jest.fn(),
    findPendingForUser: jest.fn(),
    list: jest.fn(),
    update: jest.fn(),
  };
}

function makePrisma() {
  // Minimal $transaction mock — runs the callback with a tx that delegates
  // back to top-level mock functions. Lets the service drive an atomic
  // approve flow without booting a real DB.
  const verification = {
    update: jest.fn(),
  };
  const producerProfile = {
    updateMany: jest.fn().mockResolvedValue({ count: 0 }),
  };
  const $transaction = jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
    return fn({ verification, producerProfile });
  });
  return { verification, producerProfile, $transaction };
}

function makeRow(overrides: Partial<Verification> = {}): Verification {
  return {
    id: 'v1',
    userId: 'u1',
    kind: 'PORTFOLIO_URL',
    documentUrl: 'https://imdb.com/name/nm0000001',
    note: null,
    status: 'PENDING',
    rejectionReason: null,
    reviewedAt: null,
    reviewedBy: null,
    expiresAt: null,
    createdAt: new Date('2026-05-01T00:00:00Z'),
    ...overrides,
  };
}

describe('VerificationService', () => {
  function make() {
    const repo = makeRepo();
    const prisma = makePrisma();
    const svc = new VerificationService(
      repo as unknown as VerificationRepository,
      prisma as unknown as PrismaService,
    );
    return { svc, repo, prisma };
  }

  describe('create', () => {
    it('creates a PENDING verification and returns the view', async () => {
      const { svc, repo } = make();
      repo.findPendingForUser.mockResolvedValue(null);
      const row = makeRow();
      repo.create.mockResolvedValue(row);

      const view = await svc.create('u1', {
        kind: 'PORTFOLIO_URL',
        documentUrl: 'https://imdb.com/name/nm0000001',
      });

      expect(view.id).toBe('v1');
      expect(view.status).toBe('PENDING');
      expect(view.kind).toBe('PORTFOLIO_URL');
      expect(repo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          user: { connect: { id: 'u1' } },
          kind: 'PORTFOLIO_URL',
          documentUrl: 'https://imdb.com/name/nm0000001',
          note: null,
        }),
      );
    });

    it('rejects when a pending request already exists for the user', async () => {
      const { svc, repo } = make();
      repo.findPendingForUser.mockResolvedValue(makeRow());

      await expect(
        svc.create('u1', { kind: 'PORTFOLIO_URL', documentUrl: 'https://imdb.com/x' }),
      ).rejects.toBeInstanceOf(VerificationPendingExistsError);
      expect(repo.create).not.toHaveBeenCalled();
    });
  });

  describe('approve', () => {
    it('flips status APPROVED, stamps reviewer + reviewedAt, and verifies the producer', async () => {
      const { svc, repo, prisma } = make();
      const pending = makeRow();
      repo.findById.mockResolvedValue(pending);
      const approved = { ...pending, status: 'APPROVED' as const, reviewedBy: 'admin1', reviewedAt: new Date() };
      prisma.verification.update.mockResolvedValue(approved);

      const view = await svc.approve('v1', 'admin1');

      expect(view.status).toBe('APPROVED');
      expect(view.reviewedBy).toBe('admin1');
      expect(prisma.verification.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'v1' },
          data: expect.objectContaining({
            status: 'APPROVED',
            reviewedBy: 'admin1',
            rejectionReason: null,
          }),
        }),
      );
      expect(prisma.producerProfile.updateMany).toHaveBeenCalledWith({
        where: { userId: 'u1', deletedAt: null },
        data: { verified: true },
      });
    });

    it('refuses to approve a non-pending verification', async () => {
      const { svc, repo } = make();
      repo.findById.mockResolvedValue(makeRow({ status: 'APPROVED' }));

      await expect(svc.approve('v1', 'admin1')).rejects.toBeInstanceOf(VerificationNotPendingError);
    });

    it('throws NotFoundError when the verification does not exist', async () => {
      const { svc, repo } = make();
      repo.findById.mockResolvedValue(null);

      await expect(svc.approve('vX', 'admin1')).rejects.toBeInstanceOf(NotFoundError);
    });
  });

  describe('reject', () => {
    it('flips status REJECTED with reviewer + reason', async () => {
      const { svc, repo } = make();
      repo.findById.mockResolvedValue(makeRow());
      const rejected = makeRow({
        status: 'REJECTED',
        reviewedBy: 'admin1',
        reviewedAt: new Date(),
        rejectionReason: 'Document is illegible',
      });
      repo.update.mockResolvedValue(rejected);

      const view = await svc.reject('v1', 'admin1', { reason: 'Document is illegible' });

      expect(view.status).toBe('REJECTED');
      expect(view.rejectionReason).toBe('Document is illegible');
      expect(repo.update).toHaveBeenCalledWith(
        'v1',
        expect.objectContaining({
          status: 'REJECTED',
          reviewedBy: 'admin1',
          rejectionReason: 'Document is illegible',
        }),
      );
    });

    it('refuses to reject a non-pending verification', async () => {
      const { svc, repo } = make();
      repo.findById.mockResolvedValue(makeRow({ status: 'APPROVED' }));

      await expect(
        svc.reject('v1', 'admin1', { reason: 'Should have been pending' }),
      ).rejects.toBeInstanceOf(VerificationNotPendingError);
    });
  });

  describe('listForUser / listForAdmin', () => {
    it('returns the user list, latest-first', async () => {
      const { svc, repo } = make();
      repo.listForUser.mockResolvedValue([makeRow()]);
      const list = await svc.listForUser('u1');
      expect(list).toHaveLength(1);
      expect(list[0]?.id).toBe('v1');
    });

    it('passes the status filter through to the repo', async () => {
      const { svc, repo } = make();
      repo.list.mockResolvedValue([]);
      await svc.listForAdmin({ status: 'PENDING' });
      expect(repo.list).toHaveBeenCalledWith({ status: 'PENDING' });
    });
  });
});
