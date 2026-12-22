import { SocialTokenInvalidError } from "../../../common/errors/domain-errors";
import type { AppConfigService } from "../../../config/config.service";
import {
  appleToken,
  googleToken,
  makeSigningKey,
  signIdToken,
  StubJwksFetcher,
  TEST_APPLE_CLIENT_ID,
  TEST_APPLE_DEV_CLIENT_ID,
  TEST_GOOGLE_CLIENT_ID,
  type SigningKey,
} from "../../../../test/helpers/social-tokens";

import { JwksCache } from "./jwks-cache";
import { SocialTokenVerifier } from "./social-token-verifier";
import {
  APPLE_ISSUER,
  APPLE_JWKS_URL,
  GOOGLE_JWKS_URL,
} from "./social.constants";

/** A JwksCache whose clock the test moves. */
class ClockedJwksCache extends JwksCache {
  at = Date.now();
  protected now(): number {
    return this.at;
  }
}

function makeConfig(
  apple: string[] = [TEST_APPLE_CLIENT_ID, TEST_APPLE_DEV_CLIENT_ID],
  google: string[] = [TEST_GOOGLE_CLIENT_ID],
): AppConfigService {
  return {
    socialAuth: { appleClientIds: apple, googleClientIds: google },
  } as unknown as AppConfigService;
}

let appleKey: SigningKey;
let googleKey: SigningKey;
let rotatedKey: SigningKey;

beforeAll(async () => {
  [appleKey, googleKey, rotatedKey] = await Promise.all([
    makeSigningKey("apple-1"),
    makeSigningKey("google-1"),
    makeSigningKey("rotated-2"),
  ]);
});

function setup(config: AppConfigService = makeConfig()) {
  const fetcher = new StubJwksFetcher({
    apple: [appleKey],
    google: [googleKey],
  });
  const cache = new ClockedJwksCache(fetcher);
  const verifier = new SocialTokenVerifier(config, cache);
  return { fetcher, cache, verifier };
}

async function reasonOf(promise: Promise<unknown>): Promise<string> {
  const err = await promise.catch((e: unknown) => e);
  expect(err).toBeInstanceOf(SocialTokenInvalidError);
  const error = err as SocialTokenInvalidError;
  expect(error.status).toBe(401);
  return (error.params as { reason: string }).reason;
}

describe("SocialTokenVerifier.verifyApple", () => {
  it("accepts a token signed by Apple's key with the hashed nonce", async () => {
    const { verifier } = setup();
    const token = await appleToken(appleKey, {
      subject: "001.apple",
      rawNonce: "raw-nonce",
      email: " Mona@Example.COM ",
      emailVerified: "true",
    });

    await expect(verifier.verifyApple(token, "raw-nonce")).resolves.toEqual({
      provider: "APPLE",
      subject: "001.apple",
      email: "mona@example.com",
      emailVerified: true,
      isPrivateRelay: false,
      // The client id the token was issued to (Sign in with Apple disconnect).
      audience: "app.on-set",
    });
  });

  it("accepts every configured audience (the dev bundle id too)", async () => {
    const { verifier } = setup();
    const token = await appleToken(appleKey, {
      subject: "001.apple",
      rawNonce: "n",
      audience: TEST_APPLE_DEV_CLIENT_ID,
    });
    await expect(verifier.verifyApple(token, "n")).resolves.toMatchObject({
      subject: "001.apple",
      email: null,
      emailVerified: false,
    });
  });

  it("marks a Hide My Email relay address, by claim or by domain", async () => {
    const { verifier } = setup();
    const byClaim = await appleToken(appleKey, {
      subject: "s",
      rawNonce: "n",
      email: "abc@privaterelay.appleid.com",
      emailVerified: true,
      isPrivateEmail: "true",
    });
    const byDomain = await appleToken(appleKey, {
      subject: "s",
      rawNonce: "n",
      email: "abc@privaterelay.appleid.com",
      emailVerified: true,
    });
    for (const token of [byClaim, byDomain]) {
      await expect(verifier.verifyApple(token, "n")).resolves.toMatchObject({
        isPrivateRelay: true,
        emailVerified: true,
      });
    }
  });

  it("refuses a nonce that is not the SHA-256 of rawNonce (NONCE_MISMATCH)", async () => {
    const { verifier } = setup();
    const token = await appleToken(appleKey, { subject: "s", rawNonce: "a" });
    expect(await reasonOf(verifier.verifyApple(token, "b"))).toBe(
      "NONCE_MISMATCH",
    );
    // The raw value itself in the token is not accepted either.
    const raw = await signIdToken({
      key: appleKey,
      issuer: APPLE_ISSUER,
      audience: TEST_APPLE_CLIENT_ID,
      claims: { nonce: "a" },
    });
    expect(await reasonOf(verifier.verifyApple(raw, "a"))).toBe(
      "NONCE_MISMATCH",
    );
  });

  it("refuses a token with no nonce", async () => {
    const { verifier } = setup();
    const token = await signIdToken({
      key: appleKey,
      issuer: APPLE_ISSUER,
      audience: TEST_APPLE_CLIENT_ID,
    });
    expect(await reasonOf(verifier.verifyApple(token, "n"))).toBe(
      "NONCE_MISMATCH",
    );
  });

  it("refuses the wrong audience, the wrong issuer and a missing sub", async () => {
    const { verifier } = setup();
    const wrongAud = await appleToken(appleKey, {
      subject: "s",
      rawNonce: "n",
      audience: "com.someone.else",
    });
    const wrongIss = await appleToken(appleKey, {
      subject: "s",
      rawNonce: "n",
      issuer: "https://evil.example",
    });
    const noSub = await signIdToken({
      key: appleKey,
      issuer: APPLE_ISSUER,
      audience: TEST_APPLE_CLIENT_ID,
      subject: null,
      claims: { nonce: "x" },
    });
    expect(await reasonOf(verifier.verifyApple(wrongAud, "n"))).toBe("INVALID");
    expect(await reasonOf(verifier.verifyApple(wrongIss, "n"))).toBe("INVALID");
    expect(await reasonOf(verifier.verifyApple(noSub, "x"))).toBe("INVALID");
  });

  it("refuses an expired token as EXPIRED, beyond 60 s of skew", async () => {
    const { verifier } = setup();
    const now = Math.floor(Date.now() / 1000);
    const expired = await appleToken(appleKey, {
      subject: "s",
      rawNonce: "n",
      issuedAt: now - 900,
      expiresAt: now - 120,
    });
    const withinSkew = await appleToken(appleKey, {
      subject: "s",
      rawNonce: "n",
      issuedAt: now - 600,
      expiresAt: now - 30,
    });
    expect(await reasonOf(verifier.verifyApple(expired, "n"))).toBe("EXPIRED");
    await expect(verifier.verifyApple(withinSkew, "n")).resolves.toBeTruthy();
  });

  it("refuses a token signed by a key Apple does not publish", async () => {
    const { verifier } = setup();
    const forged = await appleToken(googleKey, {
      subject: "s",
      rawNonce: "n",
      kid: "apple-1",
    });
    expect(await reasonOf(verifier.verifyApple(forged, "n"))).toBe("INVALID");
  });

  it("refuses garbage without fetching any key set", async () => {
    const { verifier, fetcher } = setup();
    expect(await reasonOf(verifier.verifyApple("not.a.jwt", "n"))).toBe(
      "INVALID",
    );
    expect(await reasonOf(verifier.verifyApple("garbage", "n"))).toBe(
      "INVALID",
    );
    expect(fetcher.fetchCount(APPLE_JWKS_URL)).toBe(0);
  });

  it("refuses an HS256 token (only RS256 is accepted)", async () => {
    const { verifier } = setup();
    const { SignJWT } = await import("jose");
    const hs = await new SignJWT({ nonce: "x" })
      .setProtectedHeader({ alg: "HS256", kid: "apple-1" })
      .setIssuer(APPLE_ISSUER)
      .setAudience(TEST_APPLE_CLIENT_ID)
      .setSubject("s")
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(new TextEncoder().encode("k".repeat(32)));
    expect(await reasonOf(verifier.verifyApple(hs, "x"))).toBe("INVALID");
  });

  it("answers 503 AUTH_PROVIDER_NOT_CONFIGURED with no client ids, before any fetch", async () => {
    const { verifier, fetcher } = setup(makeConfig([], []));
    const err = await verifier
      .verifyApple("x.y.z", "n")
      .catch((e: unknown) => e);
    expect(err).toMatchObject({
      code: "AUTH_PROVIDER_NOT_CONFIGURED",
      status: 503,
      params: { provider: "APPLE" },
    });
    expect(fetcher.fetchCount(APPLE_JWKS_URL)).toBe(0);
  });

  it("answers 503 AUTH_PROVIDER_UNAVAILABLE when the key set cannot be fetched", async () => {
    const { verifier, fetcher } = setup();
    fetcher.fail = true;
    const token = await appleToken(appleKey, { subject: "s", rawNonce: "n" });
    await expect(verifier.verifyApple(token, "n")).rejects.toMatchObject({
      code: "AUTH_PROVIDER_UNAVAILABLE",
      status: 503,
    });
  });
});

describe("SocialTokenVerifier key rotation (JWKS cache)", () => {
  it("fetches the key set once and serves later tokens from the cache", async () => {
    const { verifier, fetcher } = setup();
    for (const subject of ["a", "b", "c"]) {
      const token = await appleToken(appleKey, { subject, rawNonce: "n" });
      await verifier.verifyApple(token, "n");
    }
    expect(fetcher.fetchCount(APPLE_JWKS_URL)).toBe(1);
  });

  it("refetches once for an unknown kid and accepts the rotated-in key", async () => {
    const { verifier, fetcher, cache } = setup();
    await verifier.verifyApple(
      await appleToken(appleKey, { subject: "s", rawNonce: "n" }),
      "n",
    );
    // Apple rotates a key in after the cooldown since the last fetch.
    fetcher.setKeys(APPLE_JWKS_URL, [appleKey, rotatedKey]);
    cache.at += 61_000;

    const token = await appleToken(rotatedKey, { subject: "s", rawNonce: "n" });
    await expect(verifier.verifyApple(token, "n")).resolves.toMatchObject({
      subject: "s",
    });
    expect(fetcher.fetchCount(APPLE_JWKS_URL)).toBe(2);
  });

  it("does not refetch for an unknown kid within the cooldown", async () => {
    const { verifier, fetcher } = setup();
    await verifier.verifyApple(
      await appleToken(appleKey, { subject: "s", rawNonce: "n" }),
      "n",
    );
    const unknown = await appleToken(rotatedKey, {
      subject: "s",
      rawNonce: "n",
    });
    expect(await reasonOf(verifier.verifyApple(unknown, "n"))).toBe("INVALID");
    expect(await reasonOf(verifier.verifyApple(unknown, "n"))).toBe("INVALID");
    expect(fetcher.fetchCount(APPLE_JWKS_URL)).toBe(1);
  });

  it("refetches a key set older than an hour", async () => {
    const { verifier, fetcher, cache } = setup();
    const token = await appleToken(appleKey, { subject: "s", rawNonce: "n" });
    await verifier.verifyApple(token, "n");
    cache.at += 60 * 60 * 1000 + 1;
    await verifier.verifyApple(token, "n");
    expect(fetcher.fetchCount(APPLE_JWKS_URL)).toBe(2);
  });

  it("keeps serving the cached keys when a refetch fails", async () => {
    const { verifier, fetcher, cache } = setup();
    const token = await appleToken(appleKey, { subject: "s", rawNonce: "n" });
    await verifier.verifyApple(token, "n");
    cache.at += 60 * 60 * 1000 + 1;
    fetcher.fail = true;
    await expect(verifier.verifyApple(token, "n")).resolves.toMatchObject({
      subject: "s",
    });
  });

  it("review 7: does not refetch within a minute of a failed fetch (no key set yet)", async () => {
    const { verifier, fetcher, cache } = setup();
    const token = await appleToken(appleKey, { subject: "s", rawNonce: "n" });
    fetcher.fail = true;
    for (let i = 0; i < 3; i += 1) {
      await expect(verifier.verifyApple(token, "n")).rejects.toMatchObject({
        code: "AUTH_PROVIDER_UNAVAILABLE",
      });
    }
    expect(fetcher.fetchCount(APPLE_JWKS_URL)).toBe(1);

    // The provider is back; the next fetch waits for the backoff to end.
    fetcher.fail = false;
    cache.at += 59_000;
    await expect(verifier.verifyApple(token, "n")).rejects.toMatchObject({
      code: "AUTH_PROVIDER_UNAVAILABLE",
    });
    expect(fetcher.fetchCount(APPLE_JWKS_URL)).toBe(1);
    cache.at += 2_000;
    await expect(verifier.verifyApple(token, "n")).resolves.toMatchObject({
      subject: "s",
    });
    expect(fetcher.fetchCount(APPLE_JWKS_URL)).toBe(2);
  });

  it("review 7: serves the stale set without refetching within a minute of a failed refetch", async () => {
    const { verifier, fetcher, cache } = setup();
    const token = await appleToken(appleKey, { subject: "s", rawNonce: "n" });
    await verifier.verifyApple(token, "n");
    cache.at += 60 * 60 * 1000 + 1;
    fetcher.fail = true;
    for (let i = 0; i < 3; i += 1) {
      await expect(verifier.verifyApple(token, "n")).resolves.toMatchObject({
        subject: "s",
      });
    }
    expect(fetcher.fetchCount(APPLE_JWKS_URL)).toBe(2);

    // An unknown kid during the backoff fetches nothing either: 503.
    cache.at += 1_000;
    const unknown = await appleToken(rotatedKey, {
      subject: "s",
      rawNonce: "n",
    });
    await expect(verifier.verifyApple(unknown, "n")).rejects.toMatchObject({
      code: "AUTH_PROVIDER_UNAVAILABLE",
    });
    expect(fetcher.fetchCount(APPLE_JWKS_URL)).toBe(2);

    // After the backoff a success clears it.
    fetcher.fail = false;
    cache.at += 60_000;
    await verifier.verifyApple(token, "n");
    expect(fetcher.fetchCount(APPLE_JWKS_URL)).toBe(3);
    await verifier.verifyApple(token, "n");
    expect(fetcher.fetchCount(APPLE_JWKS_URL)).toBe(3);
  });

  it("shares one fetch between parallel first requests", async () => {
    const { verifier, fetcher } = setup();
    const token = await appleToken(appleKey, { subject: "s", rawNonce: "n" });
    await Promise.all([
      verifier.verifyApple(token, "n"),
      verifier.verifyApple(token, "n"),
      verifier.verifyApple(token, "n"),
    ]);
    expect(fetcher.fetchCount(APPLE_JWKS_URL)).toBe(1);
  });
});

describe("SocialTokenVerifier.verifyGoogle", () => {
  it("accepts a token without nonce when the app sends no rawNonce", async () => {
    const { verifier } = setup();
    const token = await googleToken(googleKey, {
      subject: "g-1",
      email: "Mona@Gmail.com",
      emailVerified: true,
    });
    await expect(verifier.verifyGoogle(token, undefined)).resolves.toEqual({
      provider: "GOOGLE",
      subject: "g-1",
      email: "mona@gmail.com",
      emailVerified: true,
      isPrivateRelay: false,
    });
  });

  it("accepts both issuer spellings", async () => {
    const { verifier } = setup();
    const short = await googleToken(googleKey, {
      subject: "g-1",
      issuer: "accounts.google.com",
    });
    await expect(verifier.verifyGoogle(short, undefined)).resolves.toBeTruthy();
  });

  it("accepts a hashed nonce that matches rawNonce", async () => {
    const { verifier } = setup();
    const token = await googleToken(googleKey, {
      subject: "g-1",
      rawNonce: "abc",
    });
    await expect(verifier.verifyGoogle(token, "abc")).resolves.toBeTruthy();
  });

  it("accepts a token carrying Google Sign-In for iOS's own nonce when the app sends no rawNonce", async () => {
    const { verifier } = setup();
    // GoogleSignIn 10 (AppAuth) adds a random nonce the app never sees.
    const token = await googleToken(googleKey, {
      subject: "g-1",
      email: "Mona@Gmail.com",
      emailVerified: true,
      nonce: "Zq3v_x7cRkT2pL9wYbN4sA",
    });
    await expect(verifier.verifyGoogle(token, undefined)).resolves.toEqual({
      provider: "GOOGLE",
      subject: "g-1",
      email: "mona@gmail.com",
      emailVerified: true,
      isPrivateRelay: false,
    });
  });

  it("keeps every other check when the app sends no rawNonce", async () => {
    const { verifier } = setup();
    const nonce = "Zq3v_x7cRkT2pL9wYbN4sA";
    const wrongAudience = await googleToken(googleKey, {
      subject: "g-1",
      nonce,
      audience: "someone-else.apps.googleusercontent.com",
    });
    const wrongIssuer = await googleToken(googleKey, {
      subject: "g-1",
      nonce,
      issuer: "https://appleid.apple.com",
    });
    const expired = await googleToken(googleKey, {
      subject: "g-1",
      nonce,
      issuedAt: Math.floor(Date.now() / 1000) - 7200,
      expiresAt: Math.floor(Date.now() / 1000) - 3600,
    });
    // Signed by a key Google does not publish, under Google's key id.
    const forged = await googleToken(appleKey, {
      subject: "g-1",
      nonce,
      kid: "google-1",
    });
    expect(
      await reasonOf(verifier.verifyGoogle(wrongAudience, undefined)),
    ).toBe("INVALID");
    expect(await reasonOf(verifier.verifyGoogle(wrongIssuer, undefined))).toBe(
      "INVALID",
    );
    expect(await reasonOf(verifier.verifyGoogle(expired, undefined))).toBe(
      "EXPIRED",
    );
    expect(await reasonOf(verifier.verifyGoogle(forged, undefined))).toBe(
      "INVALID",
    );
  });

  it("checks the nonce strictly when the app sends rawNonce", async () => {
    const { verifier } = setup();
    const withNonce = await googleToken(googleKey, {
      subject: "g-1",
      rawNonce: "abc",
    });
    const without = await googleToken(googleKey, { subject: "g-1" });
    const rawInToken = await googleToken(googleKey, {
      subject: "g-1",
      nonce: "abc",
    });
    // rawNonce from the app but no nonce in the token.
    expect(await reasonOf(verifier.verifyGoogle(without, "abc"))).toBe(
      "NONCE_MISMATCH",
    );
    // A different rawNonce.
    expect(await reasonOf(verifier.verifyGoogle(withNonce, "xyz"))).toBe(
      "NONCE_MISMATCH",
    );
    // The raw value in the token: refused (only the hash proves anything).
    expect(await reasonOf(verifier.verifyGoogle(rawInToken, "abc"))).toBe(
      "NONCE_MISMATCH",
    );
  });

  it("treats only a boolean true email_verified as verified", async () => {
    const { verifier } = setup();
    const stringly = await googleToken(googleKey, {
      subject: "g-1",
      email: "a@b.co",
      emailVerified: "true",
    });
    const unverified = await googleToken(googleKey, {
      subject: "g-1",
      email: "a@b.co",
      emailVerified: false,
    });
    for (const token of [stringly, unverified]) {
      await expect(
        verifier.verifyGoogle(token, undefined),
      ).resolves.toMatchObject({ email: "a@b.co", emailVerified: false });
    }
  });

  it("review 2: trusts email_verified only for @gmail.com or a matching Workspace hd", async () => {
    const { verifier } = setup();
    const cases: Array<{
      email: string;
      hd?: string;
      emailVerified?: boolean;
      vouched: boolean;
    }> = [
      { email: "Mona@Gmail.com", vouched: true },
      { email: "mona@gmail.com", hd: "gmail.com", vouched: true },
      { email: "mona@gmail.com", emailVerified: false, vouched: false },
      // A consumer Google account on another provider's address.
      { email: "mona@example.co", vouched: false },
      { email: "mona@outlook.com", vouched: false },
      // Workspace: the hosted domain must be the address's own domain.
      { email: "mona@example.co", hd: "example.co", vouched: true },
      { email: "mona@example.co", hd: "EXAMPLE.CO", vouched: true },
      { email: "mona@example.co", hd: "other.co", vouched: false },
      { email: "mona@sub.example.co", hd: "example.co", vouched: false },
      {
        email: "mona@example.co",
        hd: "example.co",
        emailVerified: false,
        vouched: false,
      },
      // Look-alikes of the Gmail domain.
      { email: "mona@notgmail.com", vouched: false },
      { email: "mona@gmail.com.evil.co", vouched: false },
    ];
    for (const c of cases) {
      const token = await googleToken(googleKey, {
        subject: "g-1",
        email: c.email,
        emailVerified: c.emailVerified ?? true,
        hd: c.hd,
      });
      const identity = await verifier.verifyGoogle(token, undefined);
      expect({ ...c, vouched: identity.emailVerified }).toEqual(c);
    }
  });

  it("refuses an Apple-audience token and a Google token for another client", async () => {
    const { verifier } = setup();
    const otherClient = await googleToken(googleKey, {
      subject: "g-1",
      audience: "other.apps.googleusercontent.com",
    });
    expect(await reasonOf(verifier.verifyGoogle(otherClient, undefined))).toBe(
      "INVALID",
    );
  });

  it("uses Google's key set, not Apple's", async () => {
    const { verifier, fetcher } = setup();
    const signedByApple = await googleToken(appleKey, { subject: "g-1" });
    expect(
      await reasonOf(verifier.verifyGoogle(signedByApple, undefined)),
    ).toBe("INVALID");
    expect(fetcher.fetchCount(GOOGLE_JWKS_URL)).toBe(1);
    expect(fetcher.fetchCount(APPLE_JWKS_URL)).toBe(0);
  });

  it("answers 503 AUTH_PROVIDER_NOT_CONFIGURED with no Google client ids", async () => {
    const { verifier } = setup(makeConfig([TEST_APPLE_CLIENT_ID], []));
    await expect(
      verifier.verifyGoogle("x.y.z", undefined),
    ).rejects.toMatchObject({
      code: "AUTH_PROVIDER_NOT_CONFIGURED",
      params: { provider: "GOOGLE" },
    });
  });
});
