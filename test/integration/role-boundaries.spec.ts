import request from "supertest";

import {
  auditRoleScopes,
  collectRoutes,
  type RouteInfo,
} from "../../src/common/bootstrap/role-scope-audit";
import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

// =============================================================================
// Role boundaries — regression for F-01/F-02 of the 2026-09-11 QA pass.
// -----------------------------------------------------------------------------
// An ADMIN access token was accepted on every mobile route; the contract sweep
// used it on DELETE /v1/me and soft-deleted the only admin. This spec walks the
// live route table (not a hand-kept list) and fires the wrong role at every
// route, so a new controller can never reopen the hole without failing here.
// Guards run before pipes and handlers, so `:id` placeholders never reach a
// 404 — the expected status is exactly 403.
// =============================================================================

const ADMIN_PHONE = "+201077700001";
const TALENT_PHONE = "+201077700002";
const PRODUCER_PHONE = "+201077700003";
const TYPELESS_PHONE = "+201077700004";
const PHONES = [ADMIN_PHONE, TALENT_PHONE, PRODUCER_PHONE, TYPELESS_PHONE];

type HttpVerb =
  | "get"
  | "post"
  | "put"
  | "patch"
  | "delete"
  | "head"
  | "options";

function concretePath(route: RouteInfo): string {
  return route.path.replace(/:[A-Za-z0-9_]+/g, "x");
}

function describeRoute(route: RouteInfo): string {
  return `${route.method} ${route.path} (${route.controller}.${route.handler})`;
}

describe("integration — role boundaries (wrong-role token → 403 on every route)", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let tokens: TokenService;
  let routes: RouteInfo[];
  let adminToken: string;
  let talentToken: string;
  let producerToken: string;
  let typelessToken: string;

  async function mint(
    phone: string,
    role: "ADMIN" | "TALENT" | "PRODUCER",
  ): Promise<string> {
    const user = await prisma.user.create({
      data: { phone, role, roleConfirmedAt: new Date(), locale: "en" },
    });
    const pair = await tokens.issuePair({ userId: user.id, role });
    return pair.accessToken;
  }

  async function expectAllForbidden(
    token: string,
    targets: readonly RouteInfo[],
  ): Promise<string[]> {
    const failures: string[] = [];
    for (const route of targets) {
      const verb = route.method.toLowerCase() as HttpVerb;
      const res = await request(ctx.app.getHttpServer())
        [verb](concretePath(route))
        .set("Authorization", `Bearer ${token}`)
        .send({});
      if (res.status !== 403) {
        failures.push(`${describeRoute(route)} → ${res.status}`);
      }
    }
    return failures;
  }

  /** Routes that answer `token` with anything but 403 `code`. */
  async function expectAllRefusedWith(
    token: string,
    code: string,
    targets: readonly RouteInfo[],
  ): Promise<string[]> {
    const failures: string[] = [];
    for (const route of targets) {
      const verb = route.method.toLowerCase() as HttpVerb;
      const res = await request(ctx.app.getHttpServer())
        [verb](concretePath(route))
        .set("Authorization", `Bearer ${token}`)
        .send({});
      if (res.status !== 403 || res.body.code !== code) {
        failures.push(
          `${describeRoute(route)} → ${res.status} ${res.body.code ?? ""}`,
        );
      }
    }
    return failures;
  }

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
    tokens = ctx.app.get(TokenService);
    routes = collectRoutes(ctx.app);

    await prisma.refreshToken.deleteMany({
      where: { user: { phone: { in: PHONES } } },
    });
    await prisma.user.deleteMany({ where: { phone: { in: PHONES } } });
    adminToken = await mint(ADMIN_PHONE, "ADMIN");
    talentToken = await mint(TALENT_PHONE, "TALENT");
    producerToken = await mint(PRODUCER_PHONE, "PRODUCER");
    // UX phase B1: an account with no type yet (no confirmation, no profile).
    const typeless = await prisma.user.create({
      data: { phone: TYPELESS_PHONE, role: "TALENT", locale: "en" },
    });
    typelessToken = (
      await tokens.issuePair({ userId: typeless.id, role: "TALENT" })
    ).accessToken;
  });

  afterAll(async () => {
    await prisma.refreshToken.deleteMany({
      where: { user: { phone: { in: PHONES } } },
    });
    await prisma.user.deleteMany({ where: { phone: { in: PHONES } } });
    await ctx.close();
  });

  it("every route declares a role scope", () => {
    expect(auditRoleScopes(ctx.app).missing).toEqual([]);
    expect(routes.length).toBeGreaterThan(100);
  });

  it("an ADMIN token is refused on every mobile route", async () => {
    const mobile = routes.filter(
      (r) => !r.isPublic && r.scope !== "PUBLIC" && r.scope !== "ADMIN",
    );
    expect(mobile.length).toBeGreaterThan(80);
    expect(await expectAllForbidden(adminToken, mobile)).toEqual([]);
  });

  it("TALENT and PRODUCER tokens are refused on every admin route", async () => {
    const admin = routes.filter((r) => !r.isPublic && r.scope === "ADMIN");
    expect(admin.length).toBeGreaterThan(10);
    expect(await expectAllForbidden(talentToken, admin)).toEqual([]);
    expect(await expectAllForbidden(producerToken, admin)).toEqual([]);
  });

  it("a TALENT token is refused on every PRODUCER-scoped route, and vice versa", async () => {
    const producerOnly = routes.filter(
      (r) => !r.isPublic && r.scope === "PRODUCER",
    );
    const talentOnly = routes.filter(
      (r) => !r.isPublic && r.scope === "TALENT",
    );
    expect(producerOnly.length).toBeGreaterThan(10);
    expect(talentOnly.length).toBeGreaterThan(10);
    expect(await expectAllForbidden(talentToken, producerOnly)).toEqual([]);
    expect(await expectAllForbidden(producerToken, talentOnly)).toEqual([]);
  });

  it("UX phase B1: an account with no type yet is asked for it on every talent or producer route", async () => {
    const typed = new Set(["TALENT", "PRODUCER"]);
    const targets = routes.filter(
      (r) =>
        !r.isPublic &&
        ((r.scope !== undefined && typed.has(r.scope)) ||
          (r.roles ?? []).some((role) => typed.has(role))),
    );
    expect(targets.length).toBeGreaterThan(80);
    expect(
      await expectAllRefusedWith(
        typelessToken,
        "ACCOUNT_TYPE_REQUIRED",
        targets,
      ),
    ).toEqual([]);
  });

  it("DELETE /v1/me with an admin token leaves the admin account intact (F-01)", async () => {
    await request(ctx.app.getHttpServer())
      .delete("/v1/me")
      .set("Authorization", `Bearer ${adminToken}`)
      .expect(403);
    const admin = await prisma.user.findUnique({
      where: { phone: ADMIN_PHONE },
    });
    expect(admin?.deletedAt).toBeNull();
  });
});
