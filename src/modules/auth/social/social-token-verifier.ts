import { createHash, timingSafeEqual } from "node:crypto";

import { Injectable, Logger } from "@nestjs/common";
import type { AuthProvider } from "@prisma/client";
import {
  decodeProtectedHeader,
  errors,
  jwtVerify,
  type JWTPayload,
  type JWTVerifyOptions,
} from "jose";

import { LoginEmail } from "@shared";

import {
  AuthProviderNotConfiguredError,
  AuthProviderUnavailableError,
  SocialTokenInvalidError,
} from "../../../common/errors/domain-errors";
import { AppConfigService } from "../../../config/config.service";

import { JwksCache, type JwksKeys } from "./jwks-cache";
import {
  APPLE_ISSUER,
  APPLE_JWKS_URL,
  APPLE_PRIVATE_RELAY_DOMAIN,
  GOOGLE_CONSUMER_DOMAIN,
  GOOGLE_ISSUERS,
  GOOGLE_JWKS_URL,
  SOCIAL_TOKEN_ALGORITHMS,
  SOCIAL_TOKEN_CLOCK_TOLERANCE_SECONDS,
  SOCIAL_TOKEN_MAX_AGE_SECONDS,
} from "./social.constants";

/** What a verified Apple or Google token says about its user. */
export interface VerifiedIdentity {
  readonly provider: AuthProvider;
  /** The provider's stable user id (`sub`). */
  readonly subject: string;
  /** Trimmed and lower-cased; null when absent or not an address. */
  readonly email: string | null;
  /** The provider vouches for `email` (false when there is none). */
  readonly emailVerified: boolean;
  /** An Apple "Hide My Email" relay address. */
  readonly isPrivateRelay: boolean;
  /** Apple: the client id (bundle id) the token was issued to (`aud`). */
  readonly audience?: string | null;
}

export type SocialTokenProblem = "EXPIRED" | "NONCE_MISMATCH" | "INVALID";

// =============================================================================
// SocialTokenVerifier — Apple identity tokens and Google ID tokens, checked
// on the server against the provider's published keys (round 4).
// -----------------------------------------------------------------------------
// Signature (RS256 only) with the key the token's kid names (JwksCache:
// cached, refetched on rotation and once on an unknown kid), `iss`, `aud` ∈
// the configured client ids, `exp` and `iat` with 60 s of clock skew, a
// non-empty `sub`, then the nonce:
//   * Apple — required: the token's `nonce` must be the SHA-256 (lowercase
//     hex) of the `rawNonce` the app sends.
//   * Google — checked when the app sends `rawNonce`: the token must then
//     carry a `nonce` that is the SHA-256 (lowercase hex) of rawNonce. Google
//     copies whatever the app passed as the nonce into the token verbatim, so
//     the app passes the hash, as for Apple. Only the hash proves anything:
//     the token is readable, so a server that also accepted
//     `nonce === rawNonce` would let anyone holding a token replay it.
//     Without `rawNonce`, a `nonce` in the token is not checked: Google
//     Sign-In for iOS puts a random nonce of its own in every token when the
//     app gives none (GoogleSignIn 10 via AppAuth), and the app never sees
//     it, so refusing it refused every iPhone sign-in (2026-12-22).
// With a provider's client ids unset, nothing is verified and the endpoint
// answers 503 AUTH_PROVIDER_NOT_CONFIGURED. Tokens are never logged.
// =============================================================================

@Injectable()
export class SocialTokenVerifier {
  private readonly log = new Logger(SocialTokenVerifier.name);

  constructor(
    private readonly config: AppConfigService,
    private readonly jwks: JwksCache,
  ) {}

  async verifyApple(
    identityToken: string,
    rawNonce: string,
  ): Promise<VerifiedIdentity> {
    const audience = this.config.socialAuth.appleClientIds;
    if (audience.length === 0) throw notConfigured("Apple");

    const payload = await this.verify(identityToken, APPLE_JWKS_URL, {
      issuer: APPLE_ISSUER,
      audience: [...audience],
    });
    if (
      typeof payload.nonce !== "string" ||
      !sameText(payload.nonce, sha256Hex(rawNonce))
    ) {
      throw invalidToken("NONCE_MISMATCH");
    }

    const email = normaliseEmail(payload.email);
    return {
      provider: "APPLE",
      subject: payload.sub,
      email,
      // Apple sends these as booleans or as the strings "true"/"false".
      emailVerified: email !== null && isTrue(payload.email_verified),
      isPrivateRelay:
        isTrue(payload.is_private_email) ||
        (email?.endsWith(`@${APPLE_PRIVATE_RELAY_DOMAIN}`) ?? false),
      audience: typeof payload.aud === "string" ? payload.aud : null,
    };
  }

  async verifyGoogle(
    idToken: string,
    rawNonce: string | undefined,
  ): Promise<VerifiedIdentity> {
    const audience = this.config.socialAuth.googleClientIds;
    if (audience.length === 0) throw notConfigured("Google");

    const payload = await this.verify(idToken, GOOGLE_JWKS_URL, {
      issuer: [...GOOGLE_ISSUERS],
      audience: [...audience],
    });
    // Only a nonce the app vouches for is checked; see the header.
    if (rawNonce !== undefined) {
      const nonce = typeof payload.nonce === "string" ? payload.nonce : null;
      if (nonce === null || !sameText(nonce, sha256Hex(rawNonce))) {
        throw invalidToken("NONCE_MISMATCH");
      }
    }

    const email = normaliseEmail(payload.email);
    return {
      provider: "GOOGLE",
      subject: payload.sub,
      email,
      emailVerified: googleVouchesFor(email, payload),
      isPrivateRelay: false,
    };
  }

  private async verify(
    token: string,
    jwksUrl: string,
    claims: Pick<JWTVerifyOptions, "issuer" | "audience">,
  ): Promise<JWTPayload & { sub: string }> {
    // A token that is not even a JWS never costs a key-set fetch.
    try {
      decodeProtectedHeader(token);
    } catch {
      throw invalidToken("INVALID");
    }
    const options: JWTVerifyOptions = {
      ...claims,
      algorithms: [...SOCIAL_TOKEN_ALGORITHMS],
      clockTolerance: SOCIAL_TOKEN_CLOCK_TOLERANCE_SECONDS,
      maxTokenAge: SOCIAL_TOKEN_MAX_AGE_SECONDS,
      requiredClaims: ["sub", "iat", "exp"],
    };

    const keys = await this.providerCall(() => this.jwks.keys(jwksUrl));
    try {
      return withSubject((await jwtVerify(token, keys, options)).payload);
    } catch (err) {
      if (!(err instanceof errors.JWKSNoMatchingKey)) throw toTokenError(err);
    }
    // The kid is not in the cached set: a key may have been rotated in.
    const fresh: JwksKeys | null = await this.providerCall(() =>
      this.jwks.refreshForUnknownKey(jwksUrl),
    );
    if (!fresh) throw invalidToken("INVALID");
    try {
      return withSubject((await jwtVerify(token, fresh, options)).payload);
    } catch (err) {
      throw toTokenError(err);
    }
  }

  /** A key-set fetch that failed is the provider's problem: 503, not 401. */
  private async providerCall<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (err) {
      this.log.warn(`Provider key set unavailable: ${(err as Error).message}`);
      throw new AuthProviderUnavailableError(
        "Sign-in provider unavailable",
        "The sign-in provider could not be reached. Try again shortly.",
      );
    }
  }
}

function notConfigured(provider: string): AuthProviderNotConfiguredError {
  return new AuthProviderNotConfiguredError(
    "Sign-in provider not configured",
    `${provider} sign-in is not available on this server.`,
    { provider: provider.toUpperCase() },
  );
}

export function invalidToken(
  reason: SocialTokenProblem,
): SocialTokenInvalidError {
  return new SocialTokenInvalidError(
    "Sign-in token rejected",
    reason === "EXPIRED"
      ? "The sign-in token has expired. Sign in again."
      : "The sign-in token could not be verified.",
    { reason },
  );
}

function toTokenError(err: unknown): Error {
  if (err instanceof errors.JWTExpired) return invalidToken("EXPIRED");
  if (err instanceof errors.JOSEError) return invalidToken("INVALID");
  if (err instanceof SocialTokenInvalidError) return err;
  return err instanceof Error ? err : new Error(String(err));
}

function withSubject(payload: JWTPayload): JWTPayload & { sub: string } {
  if (typeof payload.sub !== "string" || payload.sub.length === 0) {
    throw invalidToken("INVALID");
  }
  return payload as JWTPayload & { sub: string };
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

function isTrue(value: unknown): boolean {
  return value === true || value === "true";
}

function normaliseEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const parsed = LoginEmail.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * Google's `email_verified` is authoritative only where Google owns the
 * mailbox (an @gmail.com address) or the token's Workspace domain (`hd`) is
 * the address's own domain (Google's guidance). A consumer Google account
 * registered on any other address only proves that address was verified
 * once, not that this person holds it now: it counts as unverified, so it
 * links nothing and creates nothing (AUTH-CONTRACT.md §3.6). Anything but
 * a real `true` is not a verification.
 */
export function googleVouchesFor(
  email: string | null,
  payload: JWTPayload,
): boolean {
  if (email === null || payload.email_verified !== true) return false;
  const domain = email.slice(email.lastIndexOf("@") + 1);
  if (domain === GOOGLE_CONSUMER_DOMAIN) return true;
  return typeof payload.hd === "string" && payload.hd.toLowerCase() === domain;
}
