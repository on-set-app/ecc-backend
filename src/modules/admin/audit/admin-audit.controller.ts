import { Controller, Get, Query } from "@nestjs/common";

import {
  AdminAuditListQuery as AdminAuditListQuerySchema,
  type AdminAuditFacets,
  type AdminAuditList,
  type AdminAuditListQuery,
} from "@shared";

import { RoleScope } from "../../../common/decorators/role-scope.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { ZodValidationPipe } from "../../../common/pipes/zod-validation.pipe";

import { AdminAuditService } from "./admin-audit.service";

// GET /v1/admin/audit[?actorId=&action=&subjectType=&subjectId=&page=&pageSize=]
// GET /v1/admin/audit/facets — filter options for the viewer.
@RoleScope("ADMIN")
@Controller({ path: "admin/audit", version: "1" })
@Roles("ADMIN")
export class AdminAuditController {
  constructor(private readonly audit: AdminAuditService) {}

  @Get()
  list(
    @Query(new ZodValidationPipe(AdminAuditListQuerySchema))
    query: AdminAuditListQuery,
  ): Promise<AdminAuditList> {
    return this.audit.list(query);
  }

  @Get("facets")
  facets(): Promise<AdminAuditFacets> {
    return this.audit.facets();
  }
}
