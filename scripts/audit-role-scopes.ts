// Run through ts-node (`pnpm audit:role-scopes`), not tsx: booting AppModule
// needs emitDecoratorMetadata for constructor injection, which esbuild (tsx)
// does not emit, so every injected dependency arrived undefined.
import "reflect-metadata";

import { NestFactory } from "@nestjs/core";

import { AppModule } from "../src/app.module";
import { auditRoleScopes } from "../src/common/bootstrap/role-scope-audit";

async function main(): Promise<void> {
  const app = await NestFactory.create(AppModule, {
    logger: ["error", "warn"],
  });
  const result = auditRoleScopes(app);
  await app.close();

  if (result.missing.length > 0) {
    console.error(
      `FAIL: ${result.missing.length}/${result.total} endpoints missing @RoleScope`,
    );
    process.exit(1);
  }
  console.log(`OK: all ${result.total} endpoints have @RoleScope`);
  process.exit(0);
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
