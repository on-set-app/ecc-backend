import type { JSONWebKeySet } from "jose";

export const JWKS_FETCHER = Symbol("JwksFetcher");

/**
 * Fetches a provider's published signing keys (a JWKS). The production
 * adapter is HttpJwksFetcher; tests bind a stub that serves keys they
 * generated, so no test ever calls Apple or Google.
 */
export interface JwksFetcher {
  /** Throws when the set cannot be fetched or is not a key set. */
  fetchJwks(url: string): Promise<JSONWebKeySet>;
}

/** A body is a JWKS: an object with a `keys` array of objects. */
export function isJwks(body: unknown): body is JSONWebKeySet {
  if (typeof body !== "object" || body === null) return false;
  const keys = (body as { keys?: unknown }).keys;
  return (
    Array.isArray(keys) &&
    keys.every((key) => typeof key === "object" && key !== null)
  );
}
