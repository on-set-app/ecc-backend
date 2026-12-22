import { Module } from "@nestjs/common";

import { PrismaModule } from "../../infra/prisma/prisma.module";
import { AppleModule } from "../auth/apple/apple.module";

import { UserPhoneController } from "./user-phone.controller";
import { UserPhoneService } from "./user-phone.service";
import { UsersController } from "./users.controller";
import { UsersService } from "./users.service";

@Module({
  imports: [PrismaModule, AppleModule],
  controllers: [UsersController, UserPhoneController],
  providers: [UsersService, UserPhoneService],
  exports: [UsersService],
})
export class UsersModule {}
