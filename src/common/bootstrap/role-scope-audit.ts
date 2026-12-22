import { Logger, RequestMethod } from "@nestjs/common";
import { DiscoveryService, MetadataScanner, Reflector } from "@nestjs/core";
import type { INestApplication } from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";

import { IS_PUBLIC_KEY } from "../decorators/public.decorator";
import {
  ROLE_SCOPE_KEY,
  type RoleScope,
} from "../decorators/role-scope.decorator";
import { ROLES_KEY } from "../decorators/roles.decorator";

// =============================================================================
// Route table introspection.
// -----------------------------------------------------------------------------
// `collectRoutes` walks every registered controller and returns one row per
// HTTP handler with its effective scope. Two consumers:
//   - `auditRoleScopes` at boot: refuses to start if any route has no scope
//     (the runtime guard would 403 it anyway; failing at boot is louder).
//   - test/integration/role-boundaries.spec.ts: fires a token of the wrong
//     role at every route and asserts a 403, so a new controller can never
//     quietly reopen the admin-on-mobile hole from the 2026-09-11 QA pass.
// =============================================================================

export interface RouteInfo {
  readonly controller: string;
  readonly handler: string;
  readonly method: keyof typeof RequestMethod;
  /** Versioned, leading slash, no trailing slash — e.g. `/v1/talents/me`. */
  readonly path: string;
  readonly scope: RoleScope | undefined;
  /** UX phase B1: the effective @Roles (handler, else class), as RolesGuard reads it. */
  readonly roles: readonly string[] | undefined;
  readonly isPublic: boolean;
}

const API_VERSION_PREFIX = "/v1";

function joinPath(...segments: ReadonlyArray<string | undefined>): string {
  const joined = segments
    .filter(
      (s): s is string => typeof s === "string" && s.length > 0 && s !== "/",
    )
    .map((s) => s.replace(/^\/+|\/+$/g, ""))
    .filter((s) => s.length > 0)
    .join("/");
  return `${API_VERSION_PREFIX}/${joined}`.replace(/\/$/, "");
}

export function collectRoutes(app: INestApplication): RouteInfo[] {
  const discovery = app.get(DiscoveryService);
  const reflector = app.get(Reflector);
  const scanner = app.get(MetadataScanner);
  const routes: RouteInfo[] = [];

  for (const wrapper of discovery.getControllers()) {
    const cls = wrapper.metatype;
    if (!cls) continue;
    const classScope = reflector.get<RoleScope | undefined>(
      ROLE_SCOPE_KEY,
      cls,
    );
    const classRoles = reflector.get<string[] | undefined>(ROLES_KEY, cls);
    const classPublic =
      reflector.get<boolean | undefined>(IS_PUBLIC_KEY, cls) ?? false;
    const classPath = Reflect.getMetadata(PATH_METADATA, cls) as
      | string
      | undefined;
    const prototype = Object.getPrototypeOf(wrapper.instance ?? {}) as Record<
      string,
      unknown
    >;

    for (const handlerName of scanner.getAllMethodNames(prototype)) {
      const handler = prototype[handlerName];
      if (typeof handler !== "function") continue;
      const methodCode = Reflect.getMetadata(METHOD_METADATA, handler) as
        | RequestMethod
        | undefined;
      if (methodCode === undefined) continue; // not an HTTP handler
      const handlerPath = Reflect.getMetadata(PATH_METADATA, handler) as
        | string
        | undefined;
      routes.push({
        controller: cls.name,
        handler: handlerName,
        method: RequestMethod[methodCode] as keyof typeof RequestMethod,
        path: joinPath(classPath, handlerPath),
        scope:
          reflector.get<RoleScope | undefined>(ROLE_SCOPE_KEY, handler) ??
          classScope,
        roles:
          reflector.get<string[] | undefined>(ROLES_KEY, handler) ?? classRoles,
        isPublic:
          (reflector.get<boolean | undefined>(IS_PUBLIC_KEY, handler) ??
            false) ||
          classPublic,
      });
    }
  }
  return routes;
}

export function auditRoleScopes(app: INestApplication): {
  total: number;
  missing: string[];
} {
  const logger = new Logger("RoleScopeAudit");
  const routes = collectRoutes(app);
  const missing = routes
    .filter((r) => !r.scope)
    .map((r) => `${r.controller}.${r.handler} (${r.method} ${r.path})`);

  if (missing.length > 0) {
    logger.error(
      `${missing.length}/${routes.length} endpoints missing @RoleScope:\n  - ` +
        missing.join("\n  - "),
    );
  } else {
    logger.log(`All ${routes.length} endpoints annotated with @RoleScope`);
  }
  return { total: routes.length, missing };
}
