import { NotFoundError } from '../../common/errors/app-error';
import type { PrismaService } from '../../infra/prisma/prisma.service';

import { UsersService } from './users.service';

type PrismaMock = {
  user: { findUnique: jest.Mock; update: jest.Mock };
  talentProfile: { updateMany: jest.Mock };
  producerProfile: { updateMany: jest.Mock };
  refreshToken: { updateMany: jest.Mock };
  $transaction: jest.Mock;
};

function makePrisma(): PrismaMock {
  return {
    user: { findUnique: jest.fn(), update: jest.fn() },
    talentProfile: { updateMany: jest.fn() },
    producerProfile: { updateMany: jest.fn() },
    refreshToken: { updateMany: jest.fn() },
    $transaction: jest.fn().mockResolvedValue([]),
  };
}

describe('UsersService.softDeleteAccount', () => {
  it('soft-deletes user, profiles, and revokes refresh tokens in a single transaction', async () => {
    const prisma = makePrisma();
    prisma.user.findUnique.mockResolvedValue({ id: 'u1', deletedAt: null });

    const svc = new UsersService(prisma as unknown as PrismaService);
    await svc.softDeleteAccount('u1');

    expect(prisma.user.update).toHaveBeenCalledTimes(1);
    expect(prisma.talentProfile.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.producerProfile.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);

    const talentCall = prisma.talentProfile.updateMany.mock.calls[0][0];
    expect(talentCall.data).toMatchObject({ visibility: 'HIDDEN' });
    expect(talentCall.where).toMatchObject({ userId: 'u1', deletedAt: null });
  });

  it('throws NotFound when user does not exist', async () => {
    const prisma = makePrisma();
    prisma.user.findUnique.mockResolvedValue(null);
    const svc = new UsersService(prisma as unknown as PrismaService);
    await expect(svc.softDeleteAccount('u1')).rejects.toBeInstanceOf(NotFoundError);
  });

  it('throws NotFound when user already deleted', async () => {
    const prisma = makePrisma();
    prisma.user.findUnique.mockResolvedValue({ id: 'u1', deletedAt: new Date() });
    const svc = new UsersService(prisma as unknown as PrismaService);
    await expect(svc.softDeleteAccount('u1')).rejects.toBeInstanceOf(NotFoundError);
  });
});
