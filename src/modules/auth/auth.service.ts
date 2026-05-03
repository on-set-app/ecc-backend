import { Injectable } from '@nestjs/common';
import type { User } from '@prisma/client';

import type {
  OtpRequestInput,
  OtpVerifyInput,
  RefreshInput,
  SetRoleInput,
  TokenPair,
  UserRole,
} from '@shared';

import { ProfileLockedRoleSwitchError } from '../../common/errors/domain-errors';
import { PrismaService } from '../../infra/prisma/prisma.service';

import { OtpService } from './otp/otp.service';
import { TokenService } from './tokens/token.service';
import { normalizeEgyptPhone } from './otp/phone';

export interface AuthContext {
  readonly userAgent?: string;
  readonly ip?: string;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly otp: OtpService,
    private readonly tokens: TokenService,
  ) {}

  async requestOtp(input: OtpRequestInput): Promise<void> {
    const phone = normalizeEgyptPhone(input.phone);
    await this.otp.request(phone);
  }

  async verifyOtp(input: OtpVerifyInput, ctx: AuthContext = {}): Promise<TokenPair> {
    const phone = normalizeEgyptPhone(input.phone);
    await this.otp.verify(phone, input.code);

    const user = await this.findOrCreateUserByPhone(phone);

    const pair = await this.tokens.issuePair({
      userId: user.id,
      role: user.role,
      userAgent: ctx.userAgent,
      ip: ctx.ip,
    });

    return {
      accessToken: pair.accessToken,
      refreshToken: pair.refreshToken,
      expiresIn: pair.expiresIn,
      user: toTokenUser(user),
    };
  }

  async setRole(
    userId: string,
    input: SetRoleInput,
    ctx: AuthContext = {},
  ): Promise<TokenPair> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      include: { talentProfile: true, producerProfile: true },
    });

    if (user.role === 'ADMIN') {
      throw new ProfileLockedRoleSwitchError('Admin accounts cannot change role via this endpoint.');
    }

    if (user.role === input.role && user.roleConfirmedAt !== null) {
      return this.reissueFor(user, ctx);
    }

    const hasTalent = user.talentProfile !== null && user.talentProfile.deletedAt === null;
    const hasProducer = user.producerProfile !== null && user.producerProfile.deletedAt === null;

    if (input.role === 'TALENT' && hasProducer) {
      throw new ProfileLockedRoleSwitchError(
        'Cannot switch to TALENT while an active producer profile exists.',
      );
    }
    if (input.role === 'PRODUCER' && hasTalent) {
      throw new ProfileLockedRoleSwitchError(
        'Cannot switch to PRODUCER while an active talent profile exists.',
      );
    }

    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: {
        role: input.role as UserRole,
        roleConfirmedAt: user.roleConfirmedAt ?? new Date(),
      },
    });

    return this.reissueFor(updated, ctx);
  }

  async refresh(input: RefreshInput, ctx: AuthContext = {}): Promise<TokenPair> {
    const rotated = await this.tokens.rotate(input.refreshToken, ctx);
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: rotated.userId } });

    return {
      accessToken: rotated.accessToken,
      refreshToken: rotated.refreshToken,
      expiresIn: rotated.expiresIn,
      user: toTokenUser(user),
    };
  }

  private async reissueFor(user: User, ctx: AuthContext): Promise<TokenPair> {
    await this.tokens.revokeAllForUser(user.id);
    const pair = await this.tokens.issuePair({
      userId: user.id,
      role: user.role,
      userAgent: ctx.userAgent,
      ip: ctx.ip,
    });
    return {
      accessToken: pair.accessToken,
      refreshToken: pair.refreshToken,
      expiresIn: pair.expiresIn,
      user: toTokenUser(user),
    };
  }

  private findOrCreateUserByPhone(phone: string): Promise<User> {
    return this.prisma.user.upsert({
      where: { phone },
      update: {},
      create: { phone, role: 'TALENT', locale: 'ar' },
    });
  }
}

function toTokenUser(user: User): TokenPair['user'] {
  return {
    id: user.id,
    role: user.role,
    roleConfirmed: user.roleConfirmedAt !== null,
    locale: user.locale,
  };
}
