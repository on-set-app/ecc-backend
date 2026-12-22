// =============================================================================
// Sign in with Apple disconnect, end to end against a real Postgres, with
// Apple's token endpoints faked (nothing leaves the machine):
//   POST /v1/auth/apple + authorizationCode  the code's refresh token is kept
//   DELETE /v1/me                            the kept token is revoked, cleared
// A failing Apple never fails the sign-in or the deletion.
// =============================================================================
import { generateKeyPairSync } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

import request from "supertest";

import { LEGAL_DOC_VERSIONS } from "@shared";

import {
  CLIENT_IP_HEADER,
  PROXY_SECRET_HEADER,
} from "../../src/common/middleware/client-ip.middleware";
import { AppConfigService } from "../../src/config/config.service";
import { PrismaService } from "../../src/infra/prisma/prisma.service";
import {
  APPLE_REVOKE_URL,
  APPLE_TOKEN_URL,
  AppleTokenClient,
  type AppleFetch,
} from "../../src/modules/auth/apple/apple-token-client";
import { JWKS_FETCHER } from "../../src/modules/auth/social/jwks.port";
import {
  appleToken,
  makeSigningKey,
  StubJwksFetcher,
  TEST_APPLE_CLIENT_ID,
  type SigningKey,
} from "../helpers/social-tokens";
import { createTestApp, type TestApp } from "../helpers/test-app";

const PREFIX = `apple-disc-${process.pid}-`;
const PROXY_SECRET = "apple-disconnect-proxy-secret-0123456789abc";
const IP = "198.51.100.231";
const CONSENT = {
  termsVersion: LEGAL_DOC_VERSIONS.TERMS,
  privacyVersion: LEGAL_DOC_VERSIONS.PRIVACY,
  locale: "en" as const,
};

/** Apple's token endpoints, as the API would reach them. */
class FakeApple {
  readonly calls: Array<{ url: string; form: Record<string, string> }> = [];
  revokeStatus = 200;
  readonly http: AppleFetch = async (url, init) => {
    const form = Object.fromEntries(new URLSearchParams(String(init.body)));
    this.calls.push({ url, form });
    if (url === APPLE_TOKEN_URL) {
      return reply(200, { refresh_token: `rt-${form.code}` });
    }
    return reply(
      this.revokeStatus,
      this.revokeStatus === 200
        ? ""
        : {
            error: "invalid_client",
          },
    );
  };
  to(url: string) {
    return this.calls.filter((c) => c.url === url);
  }
}

function reply(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (body === "" ? "" : JSON.stringify(body)),
  };
}

describe("integration — Sign in with Apple disconnect on account deletion", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let baseUrl: string;
  let appleKey: SigningKey;
  const apple = new FakeApple();
  let seq = 0;

  beforeAll(async () => {
    appleKey = await makeSigningKey(`apple-disc-${process.pid}`);
    const p8 = generateKeyPairSync("ec", { namedCurve: "P-256" })
      .privateKey.export({ type: "pkcs8", format: "pem" })
      .toString();
    const config = AppConfigService.fromProcessEnv({
      ...process.env,
      PROXY_SHARED_SECRET: PROXY_SECRET,
      APPLE_CLIENT_IDS: TEST_APPLE_CLIENT_ID,
      APPLE_TEAM_ID: "TEAM123456",
      APPLE_KEY_ID: "KEY1234567",
      APPLE_PRIVATE_KEY: p8,
    });
    ctx = await createTestApp((b) =>
      b
        .overrideProvider(AppConfigService)
        .useValue(config)
        .overrideProvider(JWKS_FETCHER)
        .useValue(new StubJwksFetcher({ apple: [appleKey] }))
        .overrideProvider(AppleTokenClient)
        .useValue(new AppleTokenClient(config, apple.http)),
    );
    const server = ctx.app.getHttpServer() as Server;
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    prisma = ctx.app.get(PrismaService);
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { email: { startsWith: PREFIX } } });
    await prisma.authRateLimit.deleteMany({
      where: { key: { contains: IP } },
    });
    await ctx.close();
  });

  beforeEach(() => {
    apple.calls.length = 0;
    apple.revokeStatus = 200;
  });

  async function signUp(authorizationCode?: string) {
    seq += 1;
    const subject = `${PREFIX}sub-${seq}`;
    const rawNonce = `nonce-${seq}`;
    const res = await request(baseUrl)
      .post("/v1/auth/apple")
      .set(CLIENT_IP_HEADER, IP)
      .set(PROXY_SECRET_HEADER, PROXY_SECRET)
      .send({
        identityToken: await appleToken(appleKey, {
          subject,
          rawNonce,
          email: `${PREFIX}${seq}@example.com`,
          emailVerified: true,
        }),
        rawNonce,
        intent: "signup",
        role: "TALENT",
        consent: CONSENT,
        ...(authorizationCode && { authorizationCode }),
      });
    expect(res.status).toBe(200);
    const identity = await prisma.authIdentity.findUniqueOrThrow({
      where: { provider_subject: { provider: "APPLE", subject } },
    });
    return { token: res.body.accessToken as string, identity };
  }

  const deleteAccount = (token: string) =>
    request(baseUrl)
      .delete("/v1/me")
      .set(CLIENT_IP_HEADER, IP)
      .set(PROXY_SECRET_HEADER, PROXY_SECRET)
      .set("Authorization", `Bearer ${token}`);

  it("keeps the code's token at sign-up, then revokes and clears it when the account is deleted", async () => {
    const { token, identity } = await signUp("code-1");
    expect(apple.to(APPLE_TOKEN_URL)).toHaveLength(1);
    expect(apple.to(APPLE_TOKEN_URL)[0].form).toMatchObject({
      client_id: TEST_APPLE_CLIENT_ID,
      grant_type: "authorization_code",
      code: "code-1",
    });
    expect(identity).toMatchObject({
      appleRefreshToken: "rt-code-1",
      appleClientId: TEST_APPLE_CLIENT_ID,
    });

    await deleteAccount(token).expect(204);
    expect(apple.to(APPLE_REVOKE_URL).map((c) => c.form)).toEqual([
      expect.objectContaining({
        client_id: TEST_APPLE_CLIENT_ID,
        token: "rt-code-1",
        token_type_hint: "refresh_token",
      }),
    ]);
    const after = await prisma.authIdentity.findUniqueOrThrow({
      where: { id: identity.id },
    });
    expect([after.appleRefreshToken, after.appleClientId]).toEqual([
      null,
      null,
    ]);
    const user = await prisma.user.findUniqueOrThrow({
      where: { id: identity.userId },
    });
    expect(user.deletedAt).not.toBeNull();
  });

  it("still deletes the account when Apple refuses the revoke, keeping the token", async () => {
    const { token, identity } = await signUp("code-2");
    apple.revokeStatus = 500;
    await deleteAccount(token).expect(204);
    expect(apple.to(APPLE_REVOKE_URL)).toHaveLength(1);
    const after = await prisma.authIdentity.findUniqueOrThrow({
      where: { id: identity.id },
    });
    expect(after.appleRefreshToken).toBe("rt-code-2");
    const user = await prisma.user.findUniqueOrThrow({
      where: { id: identity.userId },
    });
    expect(user.deletedAt).not.toBeNull();
  });

  it("without a code (an older app build) nothing is kept and the deletion calls nobody", async () => {
    const { token, identity } = await signUp();
    expect(apple.calls).toHaveLength(0);
    expect(identity.appleRefreshToken).toBeNull();
    await deleteAccount(token).expect(204);
    expect(apple.calls).toHaveLength(0);
  });
});
