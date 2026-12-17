import { Inject, Injectable, Logger } from "@nestjs/common";
import { createLocalJWKSet } from "jose";

import { JWKS_FETCHER, type JwksFetcher } from "./jwks.port";
import {
  JWKS_MAX_AGE_MS,
  JWKS_UNKNOWN_KID_COOLDOWN_MS,
} from "./social.constants";

/** What jwtVerify takes as its key: picks the key by the token's header. */
export type JwksKeys = ReturnType<typeof createLocalJWKSet>;

interface Entry {
  readonly keys: JwksKeys;
  readonly fetchedAt: number;
}

// =============================================================================
// JwksCache — the providers' signing keys, per instance, in memory.
// -----------------------------------------------------------------------------
//   * A set is fetched on first use and again once it is JWKS_MAX_AGE_MS old,
//     so a rotated-in key is picked up within the hour even unprompted.
//   * A token naming a kid the cached set lacks (a key rotated in since the
//     last fetch) refetches the set once — unless it was fetched less than
//     JWKS_UNKNOWN_KID_COOLDOWN_MS ago, so made-up kids cannot turn every
//     request into a fetch.
//   * Parallel fetches of one URL share one request.
//   * When a refetch fails, the old set keeps serving (providers keep a
//     retired key published for a while); with no set at all the caller
//     answers 503 AUTH_PROVIDER_UNAVAILABLE.
// =============================================================================

@Injectable()
export class JwksCache {
  private readonly log = new Logger(JwksCache.name);
  private readonly entries = new Map<string, Entry>();
  private readonly inflight = new Map<string, Promise<Entry>>();

  constructor(@Inject(JWKS_FETCHER) private readonly fetcher: JwksFetcher) {}

  /** The keys for `url`: cached while fresh, fetched otherwise. */
  async keys(url: string): Promise<JwksKeys> {
    const entry = this.entries.get(url);
    if (entry && this.now() - entry.fetchedAt < JWKS_MAX_AGE_MS) {
      return entry.keys;
    }
    try {
      return (await this.load(url)).keys;
    } catch (err) {
      if (!entry) throw err;
      this.log.warn(
        `Refetching ${url} failed; keeping the cached keys: ${(err as Error).message}`,
      );
      return entry.keys;
    }
  }

  /**
   * A token named a key the cached set lacks: the refetched keys, or null
   * when the set was fetched within the cooldown (nothing was fetched).
   */
  async refreshForUnknownKey(url: string): Promise<JwksKeys | null> {
    const entry = this.entries.get(url);
    if (entry && this.now() - entry.fetchedAt < JWKS_UNKNOWN_KID_COOLDOWN_MS) {
      return null;
    }
    return (await this.load(url)).keys;
  }

  /** Seam for tests that need to move time. */
  protected now(): number {
    return Date.now();
  }

  private load(url: string): Promise<Entry> {
    const pending = this.inflight.get(url);
    if (pending) return pending;
    const loading = (async () => {
      const jwks = await this.fetcher.fetchJwks(url);
      const entry: Entry = {
        keys: createLocalJWKSet(jwks),
        fetchedAt: this.now(),
      };
      this.entries.set(url, entry);
      return entry;
    })().finally(() => this.inflight.delete(url));
    this.inflight.set(url, loading);
    return loading;
  }
}
