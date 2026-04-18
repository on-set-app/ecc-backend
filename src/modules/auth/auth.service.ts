import { Injectable } from '@nestjs/common';
import type { User } from '@prisma/client';

import type { OtpRequestInput, OtpVerifyInput, RefreshInput, TokenPair } from '@shared';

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
      user: { id: user.id, role: user.role, locale: user.locale },
    };
  }

  async refresh(input: RefreshInput, ctx: AuthContext = {}): Promise<TokenPair> {
    const rotated = await this.tokens.rotate(input.refreshToken, ctx);
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: rotated.userId } });

    return {
      accessToken: rotated.accessToken,
      refreshToken: rotated.refreshToken,
      expiresIn: rotated.expiresIn,
      user: { id: user.id, role: user.role, locale: user.locale },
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
