import { createHmac, hkdfSync } from "node:crypto";

import {
  deriveClientLinkKey,
  pinCookieValue,
  pinMatches,
  signLinkId,
  verifyLinkToken,
  verifyPinCookie,
} from "./client-link.signer";

// =============================================================================
// Client-link signing (Decision 1): the exact derivation, round trips, and
// that every malformed or tampered token is refused before any lookup.
// =============================================================================

const SECRET = "integration_test_access_secret_value_min_32_chars";
const LINK_ID = "clxlinkid000000000000000001";

describe("deriveClientLinkKey", () => {
  it("is HKDF-SHA256(secret, no salt, onset/client-link/v1, 32 bytes)", () => {
    const expected = Buffer.from(
      hkdfSync("sha256", SECRET, Buffer.alloc(0), "onset/client-link/v1", 32),
    );
    expect(deriveClientLinkKey(SECRET).equals(expected)).toBe(true);
    expect(deriveClientLinkKey(SECRET)).toHaveLength(32);
  });

  it("changes with the secret (rotation invalidates every link)", () => {
    const a = deriveClientLinkKey(SECRET);
    const b = deriveClientLinkKey(`${SECRET}-rotated`);
    expect(a.equals(b)).toBe(false);
    expect(
      verifyLinkToken(b, `${LINK_ID}.${signLinkId(a, LINK_ID)}`),
    ).toBeNull();
  });
});

describe("signLinkId / verifyLinkToken", () => {
  const key = deriveClientLinkKey(SECRET);

  it("signs with the first 16 bytes of HMAC(key, client-link:<id>), base64url", () => {
    const full = createHmac("sha256", key)
      .update(`client-link:${LINK_ID}`)
      .digest();
    const sig = signLinkId(key, LINK_ID);
    expect(sig).toBe(full.subarray(0, 16).toString("base64url"));
    expect(sig).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  it("round-trips a token to its id", () => {
    expect(verifyLinkToken(key, `${LINK_ID}.${signLinkId(key, LINK_ID)}`)).toBe(
      LINK_ID,
    );
  });

  it("refuses a tampered signature, a swapped id and malformed tokens", () => {
    const sig = signLinkId(key, LINK_ID);
    const flipped = (sig[0] === "A" ? "B" : "A") + sig.slice(1);
    const other = "clxlinkid000000000000000002";
    for (const token of [
      `${LINK_ID}.${flipped}`,
      `${other}.${sig}`,
      LINK_ID,
      `.${sig}`,
      `${LINK_ID}.`,
      `${LINK_ID}.${sig}x`,
      `${LINK_ID.toUpperCase()}.${sig}`,
      `${LINK_ID}.${sig}.${sig}`,
      "<script>.aaaaaaaaaaaaaaaaaaaaaa",
      "",
    ]) {
      expect(verifyLinkToken(key, token)).toBeNull();
    }
  });
});

describe("canonical signatures only", () => {
  const key = deriveClientLinkKey(SECRET);

  it("refuses another spelling of the same 16 bytes", () => {
    const sig = signLinkId(key, LINK_ID);
    // The last of 22 chars carries 2 spare bits: flip them and the bytes
    // decode the same, but the string is not the one we issued.
    const alphabet =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    const last = alphabet.indexOf(sig[21]);
    const variants = [1, 2, 3].map(
      (spare) =>
        sig.slice(0, 21) + alphabet[(last & ~3) | ((last + spare) & 3)],
    );
    for (const variant of variants) {
      expect(
        Buffer.from(variant, "base64url").equals(Buffer.from(sig, "base64url")),
      ).toBe(true);
      expect(verifyLinkToken(key, `${LINK_ID}.${variant}`)).toBeNull();
    }
    expect(verifyLinkToken(key, `${LINK_ID}.${sig}`)).toBe(LINK_ID);
  });
});

describe("PIN cookie and PIN comparison", () => {
  const key = deriveClientLinkKey(SECRET);

  it("is HMAC(key, client-link-pin:<id>:<pin>) and stops matching when the PIN changes", () => {
    const value = pinCookieValue(key, LINK_ID, "4821");
    expect(value).toBe(
      createHmac("sha256", key)
        .update(`client-link-pin:${LINK_ID}:4821`)
        .digest("base64url"),
    );
    expect(verifyPinCookie(key, LINK_ID, "4821", value)).toBe(true);
    expect(verifyPinCookie(key, LINK_ID, "4822", value)).toBe(false);
    expect(
      verifyPinCookie(key, "clxother0000000000000000", "4821", value),
    ).toBe(false);
    expect(verifyPinCookie(key, LINK_ID, "4821", undefined)).toBe(false);
    expect(verifyPinCookie(key, LINK_ID, "4821", "x".repeat(500))).toBe(false);
  });

  it("compares PINs exactly", () => {
    expect(pinMatches("0042", "0042")).toBe(true);
    expect(pinMatches("0042", "042")).toBe(false);
    expect(pinMatches("0042", "0043")).toBe(false);
  });
});
