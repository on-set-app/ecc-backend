import { generateKeyPairSync } from "node:crypto";

import { decodeProtectedHeader, importSPKI, jwtVerify } from "jose";

import type { AppConfigService } from "../../../config/config.service";
import type { AppleSignInKey } from "../../../config/env.schema";

import {
  APPLE_REVOKE_URL,
  APPLE_TOKEN_URL,
  AppleTokenClient,
  type AppleFetch,
} from "./apple-token-client";

// A throwaway P-256 key standing in for the Sign in with Apple .p8 file.
const { privateKey, publicKey } = generateKeyPairSync("ec", {
  namedCurve: "P-256",
});
const PRIVATE_PEM = privateKey
  .export({ type: "pkcs8", format: "pem" })
  .toString();
const PUBLIC_PEM = publicKey.export({ type: "spki", format: "pem" }).toString();
const KEY: AppleSignInKey = {
  teamId: "ABCDE12345",
  keyId: "KEY1234567",
  privateKey: PRIVATE_PEM,
};

function configWith(key: AppleSignInKey | null): AppConfigService {
  return {
    socialAuth: {
      appleClientIds: [],
      googleClientIds: [],
      appleSignInKey: key,
    },
  } as unknown as AppConfigService;
}

function answer(status: number, body: unknown = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (body === "" ? "" : JSON.stringify(body)),
  };
}

function fakeFetch(...answers: Array<ReturnType<typeof answer> | Error>) {
  const calls: Array<{
    url: string;
    form: URLSearchParams;
    init: RequestInit;
  }> = [];
  const http: AppleFetch = async (url, init) => {
    calls.push({ url, form: new URLSearchParams(String(init.body)), init });
    const next = answers.shift() ?? answer(200);
    if (next instanceof Error) throw next;
    return next;
  };
  return { http, calls };
}

describe("AppleTokenClient", () => {
  it("does nothing without the key", async () => {
    const { http, calls } = fakeFetch();
    const client = new AppleTokenClient(configWith(null), http);
    expect(client.configured).toBe(false);
    expect(await client.exchangeCode("code", "app.on-set")).toBeNull();
    expect(await client.revokeRefreshToken("rt", "app.on-set")).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it("exchanges a code with a client secret Apple can verify", async () => {
    const { http, calls } = fakeFetch(
      answer(200, { access_token: "at", refresh_token: "rt-1" }),
    );
    const client = new AppleTokenClient(configWith(KEY), http);
    expect(client.configured).toBe(true);
    expect(await client.exchangeCode("code-1", "app.on-set")).toBe("rt-1");

    const [call] = calls;
    expect(call.url).toBe(APPLE_TOKEN_URL);
    expect(call.init.method).toBe("POST");
    expect(call.init.signal).toBeInstanceOf(AbortSignal);
    expect(Object.fromEntries(call.form)).toMatchObject({
      client_id: "app.on-set",
      grant_type: "authorization_code",
      code: "code-1",
    });
    const secret = call.form.get("client_secret") as string;
    expect(decodeProtectedHeader(secret)).toEqual({
      alg: "ES256",
      kid: "KEY1234567",
    });
    const { payload } = await jwtVerify(
      secret,
      await importSPKI(PUBLIC_PEM, "ES256"),
      { issuer: "ABCDE12345", audience: "https://appleid.apple.com" },
    );
    expect(payload.sub).toBe("app.on-set");
    expect((payload.exp as number) - (payload.iat as number)).toBe(3600);
  });

  it("revokes a refresh token, and reuses the client secret per client id", async () => {
    const { http, calls } = fakeFetch(answer(200, ""), answer(200, ""));
    const client = new AppleTokenClient(configWith(KEY), http);
    expect(await client.revokeRefreshToken("rt-1", "app.on-set")).toBe(true);
    expect(await client.revokeRefreshToken("rt-2", "app.on-set")).toBe(true);
    expect(calls.map((c) => c.url)).toEqual([
      APPLE_REVOKE_URL,
      APPLE_REVOKE_URL,
    ]);
    expect(Object.fromEntries(calls[0].form)).toMatchObject({
      client_id: "app.on-set",
      token: "rt-1",
      token_type_hint: "refresh_token",
    });
    expect(calls[0].form.get("client_secret")).toBe(
      calls[1].form.get("client_secret"),
    );
  });

  it("answers null / false, never throws, on Apple's errors, a network failure or a bad key", async () => {
    const { http } = fakeFetch(
      answer(400, { error: "invalid_grant" }),
      answer(200, { access_token: "only" }),
      new Error("socket hang up"),
      answer(500, "not json"),
    );
    const client = new AppleTokenClient(configWith(KEY), http);
    expect(await client.exchangeCode("used", "app.on-set")).toBeNull();
    expect(await client.exchangeCode("code", "app.on-set")).toBeNull();
    expect(await client.revokeRefreshToken("rt", "app.on-set")).toBe(false);
    expect(await client.revokeRefreshToken("rt", "app.on-set")).toBe(false);

    const bad = fakeFetch();
    const broken = new AppleTokenClient(
      configWith({
        ...KEY,
        privateKey:
          "-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----",
      }),
      bad.http,
    );
    expect(await broken.exchangeCode("code", "app.on-set")).toBeNull();
    expect(bad.calls).toHaveLength(0);
  });
});
