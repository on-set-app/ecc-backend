import { SetMetadata } from "@nestjs/common";

export const ROLE_SCOPE_KEY = "role_scope";

export const RoleScopeValues = [
  "TALENT",
  "PRODUCER",
  "ADMIN",
  "PUBLIC",
  "AUTH",
] as const;
export type RoleScope = (typeof RoleScopeValues)[number];

export const RoleScope = (scope: RoleScope): ReturnType<typeof SetMetadata> =>
  SetMetadata(ROLE_SCOPE_KEY, scope);
