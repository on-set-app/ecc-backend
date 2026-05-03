import { Logger } from '@nestjs/common';
import { DiscoveryService, MetadataScanner, Reflector } from '@nestjs/core';
import type { INestApplication } from '@nestjs/common';
import { PATH_METADATA } from '@nestjs/common/constants';

import { ROLE_SCOPE_KEY } from '../decorators/role-scope.decorator';

export function auditRoleScopes(app: INestApplication): {
  total: number;
  missing: string[];
} {
  const logger = new Logger('RoleScopeAudit');
  const discovery = app.get(DiscoveryService);
  const reflector = app.get(Reflector);
  const scanner = app.get(MetadataScanner);

  const controllers = discovery.getControllers();
  const missing: string[] = [];
  let total = 0;

  for (const wrapper of controllers) {
    if (!wrapper.metatype) continue;
    const controllerScope = reflector.get<string | undefined>(
      ROLE_SCOPE_KEY,
      wrapper.metatype,
    );
    const controllerPath = Reflect.getMetadata(PATH_METADATA, wrapper.metatype) as
      | string
      | undefined;

    const prototype = Object.getPrototypeOf(wrapper.instance ?? {}) as object;
    if (!prototype) continue;

    scanner.getAllMethodNames(prototype).forEach((methodName) => {
      const handler = (prototype as Record<string, unknown>)[methodName];
      if (typeof handler !== 'function') return;
      total += 1;
      const handlerScope = reflector.get<string | undefined>(ROLE_SCOPE_KEY, handler);
      if (!controllerScope && !handlerScope) {
        missing.push(
          `${wrapper.metatype?.name}.${methodName} (path=${controllerPath ?? '?'})`,
        );
      }
    });
  }

  if (missing.length > 0) {
    logger.warn(
      `${missing.length}/${total} endpoints missing @RoleScope annotation:\n  - ` +
        missing.join('\n  - '),
    );
  } else {
    logger.log(`All ${total} endpoints annotated with @RoleScope`);
  }

  return { total, missing };
}
