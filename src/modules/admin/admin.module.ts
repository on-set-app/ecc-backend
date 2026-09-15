import { Module } from '@nestjs/common';

import { PrismaModule } from '../../infra/prisma/prisma.module';
import { RedisModule } from '../../infra/redis/redis.module';
import { AuthModule } from '../auth/auth.module';

import { AdminAuthController } from './auth/admin-auth.controller';
import { AdminAuthService } from './auth/admin-auth.service';
import { AdminUsersController } from './users/admin-users.controller';
import { AdminUsersService } from './users/admin-users.service';

/**
 * Back-office surface: everything the admin web app calls lives under
 * /v1/admin/**. The three moderation queues (projects, verifications,
 * reports) predate this module and stay in their feature modules; new admin
 * capabilities land here.
 */
@Module({
  imports: [PrismaModule, RedisModule, AuthModule],
  controllers: [AdminAuthController, AdminUsersController],
  providers: [AdminAuthService, AdminUsersService],
})
export class AdminModule {}
