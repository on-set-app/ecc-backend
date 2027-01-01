import { Module } from "@nestjs/common";

import { PrismaModule } from "../../infra/prisma/prisma.module";
import { AppleModule } from "../auth/apple/apple.module";

import { AccountErasureService } from "./account-erasure.service";
import { AccountReleaseService } from "./account-release.service";
import { AccountRestoreService } from "./account-restore.service";
import { UserPhoneController } from "./user-phone.controller";
import { UserPhoneService } from "./user-phone.service";
import { UsersController } from "./users.controller";
import { UsersService } from "./users.service";

@Module({
  imports: [PrismaModule, AppleModule],
  controllers: [UsersController, UserPhoneController],
  providers: [
    UsersService,
    UserPhoneService,
    AccountRestoreService,
    AccountErasureService,
    AccountReleaseService,
  ],
  exports: [
    UsersService,
    AccountRestoreService,
    AccountErasureService,
    AccountReleaseService,
  ],
})
export class UsersModule {}
