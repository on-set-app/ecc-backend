import { createHash } from "node:crypto";

import {
  exportJWK,
  generateKeyPair,
  SignJWT,
  type JSONWebKeySet,
  type JWK,
  type JWTPayload,
  type KeyLike,
} from "jose";

import type { JwksFetcher } from "../../src/modules/auth/social/jwks.port";
import {
  APPLE_ISSUER,
  APPLE_JWKS_URL,
  GOOGLE_JWKS_URL,
} from "../../src/modules/auth/social/social.constants";

// =============================================================================
// Apple / Google ID tokens for tests (round 4). Keys are generated locally
// and served by StubJwksFetcher in place of the providers' key sets, so no
// test ever calls Apple or Google.
// =============================================================================

export const TEST_APPLE_CLIENT_ID = "app.on-set";
export const TEST_APPLE_DEV_CLIENT_ID = "app.on-set.dev";
export const TEST_GOOGLE_CLIENT_ID = "test-web.apps.googleusercontent.com";
export const TEST_GOOGLE_ISSUER = "https://accounts.google.com";

export interface SigningKey {
  readonly kid: string;
  readonly privateKey: KeyLike;
  readonly publicJwk: JWK;
}

export async function makeSigningKey(kid: string): Promise<SigningKey> {
  const { privateKey, publicKey } = await generateKeyPair("RS256", {
    extractable: true,
  });
  const publicJwk = {
    ...(await exportJWK(publicKey)),
    kid,
    alg: "RS256",
    use: "sig",
  };
  return { kid, privateKey, publicJwk };
}

/** SHA-256, lowercase hex: what the app passes to the provider as nonce. */
export function hashedNonce(rawNonce: string): string {
  return createHash("sha256").update(rawNonce, "utf8").digest("hex");
}

export interface TokenOptions {
  readonly key: SigningKey;
  readonly issuer: string;
  readonly audience: string;
  readonly subject?: string | null;
  readonly claims?: JWTPayload;
  /** Seconds since the epoch; defaults to now. */
  readonly issuedAt?: number;
  /** Seconds since the epoch; defaults to issuedAt + 600. */
  readonly expiresAt?: number;
  /** Header kid; defaults to the key's. */
  readonly kid?: string;
}

export async function signIdToken(options: TokenOptions): Promise<string> {
  const iat = options.issuedAt ?? Math.floor(Date.now() / 1000);
  const jwt = new SignJWT({ ...options.claims })
    .setProtectedHeader({ alg: "RS256", kid: options.kid ?? options.key.kid })
    .setIssuer(options.issuer)
    .setAudience(options.audience)
    .setIssuedAt(iat)
    .setExpirationTime(options.expiresAt ?? iat + 600);
  if (options.subject !== null) jwt.setSubject(options.subject ?? "sub-1");
  return jwt.sign(options.key.privateKey);
}

/** An Apple identity token as Apple signs it, nonce hashed from rawNonce. */
export function appleToken(
  key: SigningKey,
  args: {
    subject: string;
    rawNonce: string;
    email?: string | null;
    emailVerified?: boolean | string;
    isPrivateEmail?: boolean | string;
    audience?: string;
    issuer?: string;
    claims?: JWTPayload;
    issuedAt?: number;
    expiresAt?: number;
    kid?: string;
  },
): Promise<string> {
  return signIdToken({
    key,
    issuer: args.issuer ?? APPLE_ISSUER,
    audience: args.audience ?? TEST_APPLE_CLIENT_ID,
    subject: args.subject,
    issuedAt: args.issuedAt,
    expiresAt: args.expiresAt,
    kid: args.kid,
    claims: {
      nonce: hashedNonce(args.rawNonce),
      ...(args.email === null ? {} : { email: args.email ?? undefined }),
      ...(args.emailVerified === undefined
        ? {}
        : { email_verified: args.emailVerified }),
      ...(args.isPrivateEmail === undefined
        ? {}
        : { is_private_email: args.isPrivateEmail }),
      ...args.claims,
    },
  });
}

/** A Google ID token; `rawNonce` (when given) is hashed into `nonce`. */
export function googleToken(
  key: SigningKey,
  args: {
    subject: string;
    email?: string | null;
    emailVerified?: boolean | string;
    rawNonce?: string;
    nonce?: string;
    /** Google Workspace hosted domain (`hd`). */
    hd?: string;
    audience?: string;
    issuer?: string;
    claims?: JWTPayload;
    issuedAt?: number;
    expiresAt?: number;
    kid?: string;
  },
): Promise<string> {
  const nonce =
    args.nonce ??
    (args.rawNonce === undefined ? undefined : hashedNonce(args.rawNonce));
  return signIdToken({
    key,
    issuer: args.issuer ?? TEST_GOOGLE_ISSUER,
    audience: args.audience ?? TEST_GOOGLE_CLIENT_ID,
    subject: args.subject,
    issuedAt: args.issuedAt,
    expiresAt: args.expiresAt,
    kid: args.kid,
    claims: {
      ...(nonce === undefined ? {} : { nonce }),
      ...(args.email === null || args.email === undefined
        ? {}
        : { email: args.email }),
      ...(args.emailVerified === undefined
        ? {}
        : { email_verified: args.emailVerified }),
      ...(args.hd === undefined ? {} : { hd: args.hd }),
      ...args.claims,
    },
  });
}

/**
 * Serves the given keys for Apple's and Google's key-set URLs and counts
 * fetches per URL. `fail` makes every fetch throw (a provider outage).
 */
export class StubJwksFetcher implements JwksFetcher {
  readonly fetches = new Map<string, number>();
  fail = false;
  private readonly sets = new Map<string, JWK[]>();

  constructor(keys: { apple?: SigningKey[]; google?: SigningKey[] } = {}) {
    this.setKeys(APPLE_JWKS_URL, keys.apple ?? []);
    this.setKeys(GOOGLE_JWKS_URL, keys.google ?? []);
  }

  setKeys(url: string, keys: SigningKey[]): void {
    this.sets.set(
      url,
      keys.map((key) => key.publicJwk),
    );
  }

  fetchCount(url: string): number {
    return this.fetches.get(url) ?? 0;
  }

  async fetchJwks(url: string): Promise<JSONWebKeySet> {
    this.fetches.set(url, this.fetchCount(url) + 1);
    if (this.fail) throw new Error("stub key set unavailable");
    const keys = this.sets.get(url);
    if (!keys) throw new Error(`no stub key set for ${url}`);
    return { keys: [...keys] };
  }
}
