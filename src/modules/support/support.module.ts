import { Module } from "@nestjs/common";

import { PrismaModule } from "../../infra/prisma/prisma.module";

import { SupportAdminController } from "./support-admin.controller";
import { SupportController } from "./support.controller";
import { SupportRepository } from "./support.repository";
import { SupportService } from "./support.service";

// UX phase B8 (docs/ux-phase/B8-settings.md): "Contact support" from the
// app's settings, and the back office's list of those requests.
@Module({
  imports: [PrismaModule],
  controllers: [SupportController, SupportAdminController],
  providers: [SupportService, SupportRepository],
})
export class SupportModule {}
