import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { importPKCS8, SignJWT, type KeyLike } from "jose";

import { AppConfigService } from "../../../config/config.service";
import type { AppleSignInKey } from "../../../config/env.schema";
import { APPLE_ISSUER } from "../social/social.constants";

// =============================================================================
// Apple's token endpoints, for "Sign in with Apple" disconnect on account
// deletion (Apple requires apps that offer account deletion to revoke the
// user's Apple tokens).
//
//   POST https://appleid.apple.com/auth/token   code → refresh token
//   POST https://appleid.apple.com/auth/revoke  refresh token → revoked
//
// Both authenticate with a client secret: a short-lived ES256 JWT signed with
// the "Sign in with Apple" private key (.p8), issued by the Team ID, with the
// key's Key ID in its header and the app's client id (the bundle id the
// identity token was issued for) as its subject.
//
// Without the key (APPLE_TEAM_ID, APPLE_KEY_ID, APPLE_PRIVATE_KEY unset)
// `configured` is false and nothing here calls Apple. Every call is
// best-effort: failures are logged (never a token or a code) and answered
// with null / false, never thrown.
// =============================================================================

export const APPLE_TOKEN_URL = `${APPLE_ISSUER}/auth/token`;
export const APPLE_REVOKE_URL = `${APPLE_ISSUER}/auth/revoke`;
/** Each call to Apple waits at most this long. */
export const APPLE_TOKEN_TIMEOUT_MS = 5_000;
/** The client secret's lifetime (Apple allows up to six months). */
const CLIENT_SECRET_TTL_S = 60 * 60;

/** Tests bind a fake in place of the global fetch. */
export const APPLE_FETCH = Symbol("APPLE_FETCH");
export type AppleFetch = (
  url: string,
  init: RequestInit,
) => Promise<Pick<Response, "ok" | "status" | "text">>;

@Injectable()
export class AppleTokenClient {
  private readonly logger = new Logger(AppleTokenClient.name);
  private key: Promise<KeyLike> | null = null;
  private readonly secrets = new Map<
    string,
    { value: string; expiresAt: number }
  >();
  private readonly http: AppleFetch;

  constructor(
    private readonly config: AppConfigService,
    @Optional() @Inject(APPLE_FETCH) http?: AppleFetch,
  ) {
    this.http = http ?? ((url, init) => fetch(url, init));
  }

  /** The Sign in with Apple key is set. */
  get configured(): boolean {
    return this.config.socialAuth.appleSignInKey !== null;
  }

  /** Exchange a one-time authorization code: the refresh token, or null. */
  async exchangeCode(code: string, clientId: string): Promise<string | null> {
    const answer = await this.post(APPLE_TOKEN_URL, clientId, {
      grant_type: "authorization_code",
      code,
    });
    const token = (answer as { refresh_token?: unknown } | null)?.refresh_token;
    return typeof token === "string" && token.length > 0 ? token : null;
  }

  /** Revoke a refresh token: true once Apple accepted it. */
  async revokeRefreshToken(token: string, clientId: string): Promise<boolean> {
    const answer = await this.post(APPLE_REVOKE_URL, clientId, {
      token,
      token_type_hint: "refresh_token",
    });
    return answer !== null;
  }

  /** The parsed body (`{}` when empty) on a 2xx, null otherwise. */
  private async post(
    url: string,
    clientId: string,
    fields: Record<string, string>,
  ): Promise<unknown> {
    const key = this.config.socialAuth.appleSignInKey;
    if (!key) return null;
    const what = url === APPLE_REVOKE_URL ? "revoke" : "token";
    try {
      const response = await this.http(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
        },
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: await this.clientSecret(key, clientId),
          ...fields,
        }).toString(),
        signal: AbortSignal.timeout(APPLE_TOKEN_TIMEOUT_MS),
      });
      const text = await response.text();
      let body: unknown = {};
      try {
        body = text ? JSON.parse(text) : {};
      } catch {
        body = {};
      }
      if (!response.ok) {
        // Apple's error is a short code such as invalid_grant; safe to log.
        const error = (body as { error?: unknown }).error;
        this.logger.warn(
          `Apple ${what} answered ${response.status}${typeof error === "string" ? ` (${error.slice(0, 40)})` : ""}`,
        );
        return null;
      }
      return body;
    } catch (err) {
      this.logger.warn(
        `Apple ${what} failed: ${err instanceof Error ? err.name : "error"}`,
      );
      return null;
    }
  }

  private async clientSecret(
    key: AppleSignInKey,
    clientId: string,
  ): Promise<string> {
    const cached = this.secrets.get(clientId);
    if (cached && cached.expiresAt > Date.now() + 60_000) return cached.value;
    this.key ??= importPKCS8(key.privateKey, "ES256");
    let signingKey: KeyLike;
    try {
      signingKey = await this.key;
    } catch (err) {
      // A bad key: try again next time (it may have been fixed meanwhile).
      this.key = null;
      throw err;
    }
    const now = Math.floor(Date.now() / 1000);
    const value = await new SignJWT({})
      .setProtectedHeader({ alg: "ES256", kid: key.keyId })
      .setIssuer(key.teamId)
      .setIssuedAt(now)
      .setExpirationTime(now + CLIENT_SECRET_TTL_S)
      .setAudience(APPLE_ISSUER)
      .setSubject(clientId)
      .sign(signingKey);
    this.secrets.set(clientId, {
      value,
      expiresAt: (now + CLIENT_SECRET_TTL_S) * 1000,
    });
    return value;
  }
}
