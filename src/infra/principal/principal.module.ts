import { Global, Module } from "@nestjs/common";

import { PrincipalStatusService } from "./principal-status.service";

@Global()
@Module({
  providers: [PrincipalStatusService],
  exports: [PrincipalStatusService],
})
export class PrincipalModule {}
