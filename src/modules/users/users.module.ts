import { Module } from "@nestjs/common";

import { PrismaModule } from "../../infra/prisma/prisma.module";

import { UserPhoneController } from "./user-phone.controller";
import { UserPhoneService } from "./user-phone.service";
import { UsersController } from "./users.controller";
import { UsersService } from "./users.service";

@Module({
  imports: [PrismaModule],
  controllers: [UsersController, UserPhoneController],
  providers: [UsersService, UserPhoneService],
  exports: [UsersService],
})
export class UsersModule {}
