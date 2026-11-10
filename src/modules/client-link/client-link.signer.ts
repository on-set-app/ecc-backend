import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";

import { Injectable } from "@nestjs/common";

import { AppConfigService } from "../../config/config.service";

import {
  CLIENT_LINK_HKDF_INFO,
  CLIENT_LINK_KEY_BYTES,
  CLIENT_LINK_PIN_COOKIE_CONTEXT,
  CLIENT_LINK_SIG_BYTES,
  CLIENT_LINK_SIG_CONTEXT,
} from "./client-link.constants";

// =============================================================================
// Client-link signing (ON-SET 2, Decision 1).
// -----------------------------------------------------------------------------
//   token = `${linkId}.${sig}`
//   sig   = base64url(HMAC-SHA256(key, "client-link:" + linkId)[0..16])
//   key   = HKDF-SHA256(ikm = JWT_ACCESS_SECRET, salt = none,
//                       info = "onset/client-link/v1", 32 bytes)
//
// The key is derived once, at boot. Nothing secret is stored in the database:
// the producer can re-copy a link at any time because the URL is a pure
// function of the id. ROTATING JWT_ACCESS_SECRET INVALIDATES EVERY CLIENT LINK
// AND EVERY PIN COOKIE (both are keyed from it); that is the kill switch, and
// it is also why a secret rotation must be announced to producers.
//
// Every comparison is constant time, and a token is checked against its
// signature BEFORE any database read, so a guessed id costs nothing and
// tells nothing.
// =============================================================================

/** cuid ids are lowercase alphanumerics; anything else is not a link. */
const LINK_ID_RE = /^[a-z0-9]{20,40}$/;
/** 16 bytes in unpadded base64url. */
const SIG_RE = /^[A-Za-z0-9_-]{22}$/;

export function deriveClientLinkKey(secret: string): Buffer {
  return Buffer.from(
    hkdfSync(
      "sha256",
      Buffer.from(secret, "utf8"),
      Buffer.alloc(0),
      Buffer.from(CLIENT_LINK_HKDF_INFO, "utf8"),
      CLIENT_LINK_KEY_BYTES,
    ),
  );
}

function hmac(key: Buffer, message: string): Buffer {
  return createHmac("sha256", key).update(message, "utf8").digest();
}

/** Equal-length buffers compared in constant time; unequal lengths fail. */
function safeEqual(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

export function signLinkId(key: Buffer, linkId: string): string {
  return hmac(key, `${CLIENT_LINK_SIG_CONTEXT}:${linkId}`)
    .subarray(0, CLIENT_LINK_SIG_BYTES)
    .toString("base64url");
}

/** The link id when the token is well formed and correctly signed, else null. */
export function verifyLinkToken(key: Buffer, token: string): string | null {
  if (typeof token !== "string") return null;
  const dot = token.indexOf(".");
  if (dot <= 0) return null;
  const linkId = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!LINK_ID_RE.test(linkId) || !SIG_RE.test(sig)) return null;
  const expected = Buffer.from(signLinkId(key, linkId), "base64url");
  const given = Buffer.from(sig, "base64url");
  // 22 base64url chars carry 132 bits for 128: the spare low bits make
  // several strings decode to the same bytes. Only the canonical spelling
  // is a link, so one link has exactly one URL.
  if (given.toString("base64url") !== sig) return null;
  return safeEqual(expected, given) ? linkId : null;
}

/**
 * The PIN cookie value: HMAC(key, "client-link-pin:<id>:<pin>"). Changing the
 * PIN changes the value, so every cookie for the old PIN stops matching.
 */
export function pinCookieValue(
  key: Buffer,
  linkId: string,
  pin: string,
): string {
  return hmac(
    key,
    `${CLIENT_LINK_PIN_COOKIE_CONTEXT}:${linkId}:${pin}`,
  ).toString("base64url");
}

export function verifyPinCookie(
  key: Buffer,
  linkId: string,
  pin: string,
  cookie: string | undefined,
): boolean {
  if (!cookie || cookie.length > 64) return false;
  const expected = Buffer.from(pinCookieValue(key, linkId, pin), "utf8");
  return safeEqual(expected, Buffer.from(cookie, "utf8"));
}

/** Constant-time comparison of a typed PIN with the stored one. */
export function pinMatches(stored: string, typed: string): boolean {
  return safeEqual(Buffer.from(stored, "utf8"), Buffer.from(typed, "utf8"));
}

@Injectable()
export class ClientLinkSigner {
  private readonly key: Buffer;
  private readonly baseUrl: string;

  constructor(config: AppConfigService) {
    this.key = deriveClientLinkKey(config.auth.accessSecret);
    this.baseUrl = config.clientLinks.baseUrl;
  }

  tokenFor(linkId: string): string {
    return `${linkId}.${signLinkId(this.key, linkId)}`;
  }

  urlFor(linkId: string): string {
    return `${this.baseUrl}/p/${this.tokenFor(linkId)}`;
  }

  verify(token: string): string | null {
    return verifyLinkToken(this.key, token);
  }

  pinCookie(linkId: string, pin: string): string {
    return pinCookieValue(this.key, linkId, pin);
  }

  verifyPinCookie(
    linkId: string,
    pin: string,
    cookie: string | undefined,
  ): boolean {
    return verifyPinCookie(this.key, linkId, pin, cookie);
  }

  /** Secure cookies everywhere except a plain-HTTP local base URL. */
  get secureCookies(): boolean {
    return this.baseUrl.startsWith("https://");
  }
}
