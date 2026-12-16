import { Controller, Get, Query } from "@nestjs/common";

import {
  AdminTalentBlockListQuery as AdminTalentBlockListQuerySchema,
  type AdminTalentBlockList,
  type AdminTalentBlockListQuery,
} from "@shared";

import { RoleScope } from "../../../common/decorators/role-scope.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { ZodValidationPipe } from "../../../common/pipes/zod-validation.pipe";

import { TalentBlockAdminService } from "./talent-block-admin.service";

// =============================================================================
// Round 4 set 3: block reasons for moderation (admin only).
//
//   GET /v1/admin/talent-blocks[?producerId=&talentId=&reason=&page=&pageSize=]
//
// Lives with the block feature, as the report queue lives in the report
// module. Read only: a block is the talent's to make and undo.
// =============================================================================
@RoleScope("ADMIN")
@Controller({ path: "admin/talent-blocks", version: "1" })
@Roles("ADMIN")
export class TalentBlockAdminController {
  constructor(private readonly blocks: TalentBlockAdminService) {}

  @Get()
  list(
    @Query(new ZodValidationPipe(AdminTalentBlockListQuerySchema))
    query: AdminTalentBlockListQuery,
  ): Promise<AdminTalentBlockList> {
    return this.blocks.list(query);
  }
}
