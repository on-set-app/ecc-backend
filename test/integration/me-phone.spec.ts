import request from "supertest";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

// =============================================================================
// PUT /v1/me/phone — the onboarding phone field (2026-11-02). Login moved to
// email; the phone is still collected, normalised to E.164, and never marked
// verified (no SMS check exists any more).
// =============================================================================

const PREFIX = "me-phone-";
const OWN = "+201077700601";
const OTHER = "+201077700602";

describe("integration — PUT /v1/me/phone", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let tokens: TokenService;
  const server = () => ctx.app.getHttpServer();

  async function cleanup() {
    await prisma.refreshToken.deleteMany({
      where: { user: { email: { startsWith: PREFIX } } },
    });
    await prisma.user.deleteMany({ where: { email: { startsWith: PREFIX } } });
  }

  async function signedIn(
    suffix: string,
    data: { phone?: string; role?: "TALENT" | "PRODUCER" } = {},
  ) {
    const user = await prisma.user.create({
      data: {
        email: `${PREFIX}${suffix}@example.test`,
        role: data.role ?? "TALENT",
        roleConfirmedAt: new Date(),
        phone: data.phone,
      },
    });
    const pair = await tokens.issuePair({ userId: user.id, role: user.role });
    return { user, bearer: `Bearer ${pair.accessToken}` };
  }

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
    tokens = ctx.app.get(TokenService);
  });

  beforeEach(cleanup);

  afterAll(async () => {
    await cleanup();
    await ctx.close();
  });

  it("stores the number as E.164 and leaves it unverified", async () => {
    const { user, bearer } = await signedIn("talent");

    const res = await request(server())
      .put("/v1/me/phone")
      .set("Authorization", bearer)
      .send({ phone: "٠١٠ ٧٧٧٠ ٠٦٠١" })
      .expect(200);

    expect(res.body).toEqual({ phone: OWN, phoneVerified: false });
    const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(row.phone).toBe(OWN);
    expect(row.phoneVerifiedAt).toBeNull();
  });

  it("works for producers too", async () => {
    const { bearer } = await signedIn("producer", { role: "PRODUCER" });
    await request(server())
      .put("/v1/me/phone")
      .set("Authorization", bearer)
      .send({ phone: "01077700601" })
      .expect(200);
  });

  it("clears a stale verification stamp when the number changes", async () => {
    const { user, bearer } = await signedIn("legacy", { phone: OTHER });
    await prisma.user.update({
      where: { id: user.id },
      data: { phoneVerifiedAt: new Date() },
    });

    await request(server())
      .put("/v1/me/phone")
      .set("Authorization", bearer)
      .send({ phone: OWN })
      .expect(200);

    const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(row.phoneVerifiedAt).toBeNull();
  });

  it("answers 409 PHONE_IN_USE when another account has the number", async () => {
    await signedIn("owner", { phone: OWN });
    const { bearer } = await signedIn("taker");

    const res = await request(server())
      .put("/v1/me/phone")
      .set("Authorization", bearer)
      .send({ phone: OWN })
      .expect(409);
    expect(res.body.code).toBe("PHONE_IN_USE");
  });

  it("is idempotent for the number the account already has", async () => {
    const { bearer } = await signedIn("same", { phone: OWN });
    await request(server())
      .put("/v1/me/phone")
      .set("Authorization", bearer)
      .send({ phone: OWN })
      .expect(200);
  });

  it("refuses a number that is not an Egyptian mobile", async () => {
    const { bearer } = await signedIn("bad");
    await request(server())
      .put("/v1/me/phone")
      .set("Authorization", bearer)
      .send({ phone: "+441012345678" })
      .expect(400);
  });

  it("requires a session", async () => {
    await request(server())
      .put("/v1/me/phone")
      .send({ phone: OWN })
      .expect(401);
  });
});
