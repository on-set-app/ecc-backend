import {
  type MiddlewareConsumer,
  Module,
  type NestModule,
} from "@nestjs/common";

import { PrismaModule } from "../../infra/prisma/prisma.module";
import { NotificationModule } from "../notification/notification.module";
import { ProjectAccessModule } from "../project-team/project-access.module";

import { ClientLinkPublicController } from "./client-link-public.controller";
import { ClientLinkPublicService } from "./client-link-public.service";
import { ClientLinkController } from "./client-link.controller";
import { ClientLinkHttpMiddleware } from "./client-link.middleware";
import { ClientLinkRepository } from "./client-link.repository";
import { ClientLinkService } from "./client-link.service";
import { ClientLinkSigner } from "./client-link.signer";

// =============================================================================
// ClientLinkModule — ON-SET 2, R-18 (producer API) and R-19 (public page).
// -----------------------------------------------------------------------------
// Two controllers on purpose: the producer's /v1 routes behind the usual
// guards, and the version-neutral, unauthenticated /p page. The /p routes get
// the security-header + body-size middleware, so every response there (pages,
// redirects, 404s, 429s, crashes) carries noindex, no-referrer, no-store,
// nosniff and a CSP. R2Service comes from the global R2Module;
// NotificationModule provides NotificationSender for the picks notification.
// =============================================================================
@Module({
  imports: [
    PrismaModule,
    NotificationModule,
    // UX phase B6: the team permission check.
    ProjectAccessModule,
  ],
  controllers: [ClientLinkController, ClientLinkPublicController],
  providers: [
    ClientLinkSigner,
    ClientLinkRepository,
    ClientLinkService,
    ClientLinkPublicService,
  ],
})
export class ClientLinkModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply(ClientLinkHttpMiddleware)
      .forRoutes(ClientLinkPublicController);
  }
}
