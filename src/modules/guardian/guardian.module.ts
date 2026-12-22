import { Global, Module } from "@nestjs/common";

import { FeaturesController } from "./features.controller";
import { GuardianMinors } from "./guardian-minors";
import { GuardianMinorsGuard } from "./guardian-minors.guard";

// UX phase B7: the GUARDIAN_MINORS switch, read by the services that apply the
// minor rules (global so none of their modules has to import this one), and
// the public features read that tells the app whether to offer it.
@Global()
@Module({
  controllers: [FeaturesController],
  providers: [GuardianMinors, GuardianMinorsGuard],
  exports: [GuardianMinors, GuardianMinorsGuard],
})
export class GuardianModule {}
