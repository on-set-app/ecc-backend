import { Module } from "@nestjs/common";

import { R2Module } from "../../infra/media/r2.module";
import { PrismaModule } from "../../infra/prisma/prisma.module";
import { TalentModule } from "../talent/talent.module";

import { MediaController } from "./media.controller";
import { MediaDevStubController } from "./media-dev-stub.controller";
import { MediaRepository } from "./media.repository";
import { MediaService } from "./media.service";

// MediaDevStubController is always registered. The controller checks at
// runtime whether R2 is in placeholder/dev mode (via the injected R2Service)
// and returns 404 otherwise — so the route is harmless in production while
// staying available without conditional module wiring (which is fragile
// when .env loading order varies between environments).
@Module({
  imports: [PrismaModule, R2Module, TalentModule],
  controllers: [MediaController, MediaDevStubController],
  providers: [MediaService, MediaRepository],
  exports: [MediaService, MediaRepository],
})
export class MediaModule {}
