import { Module } from "@nestjs/common";

import { CreditsModule } from "../credits/credits.module";
import { ProducerModule } from "../producer/producer.module";
import { TalentModule } from "../talent/talent.module";

import { PublicController } from "./public.controller";

@Module({
  imports: [TalentModule, ProducerModule, CreditsModule],
  controllers: [PublicController],
})
export class PublicModule {}
