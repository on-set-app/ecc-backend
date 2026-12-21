import { Module } from "@nestjs/common";

import { PrismaModule } from "../../infra/prisma/prisma.module";

import { ConsentController } from "./consent.controller";
import { ConsentRepository } from "./consent.repository";
import { ConsentService } from "./consent.service";

// UX phase B5: the owner's read of their stored ticks. The writes need no
// provider: the action repositories call recordActionConsents (consent-write.ts)
// with their own transaction.
@Module({
  imports: [PrismaModule],
  controllers: [ConsentController],
  providers: [ConsentService, ConsentRepository],
})
export class ConsentModule {}
