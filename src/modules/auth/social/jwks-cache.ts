import { Inject, Injectable, Logger } from "@nestjs/common";
import { createLocalJWKSet } from "jose";

import { JWKS_FETCHER, type JwksFetcher } from "./jwks.port";
import {
  JWKS_FAILURE_BACKOFF_MS,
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
//   * After a failed fetch the URL is not fetched again for
//     JWKS_FAILURE_BACKOFF_MS: during an outage each sign-in answers at once
//     (cached set, or 503) instead of waiting out the fetch timeout.
// =============================================================================

@Injectable()
export class JwksCache {
  private readonly log = new Logger(JwksCache.name);
  private readonly entries = new Map<string, Entry>();
  private readonly inflight = new Map<string, Promise<Entry>>();
  /** When the last fetch of a URL failed; cleared by a successful fetch. */
  private readonly failedAt = new Map<string, number>();

  constructor(@Inject(JWKS_FETCHER) private readonly fetcher: JwksFetcher) {}

  /** The keys for `url`: cached while fresh, fetched otherwise. */
  async keys(url: string): Promise<JwksKeys> {
    const entry = this.entries.get(url);
    if (entry && this.now() - entry.fetchedAt < JWKS_MAX_AGE_MS) {
      return entry.keys;
    }
    if (this.backingOff(url)) {
      if (entry) return entry.keys;
      throw backingOffError(url);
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
   * Throws, fetching nothing, while the URL backs off after a failure.
   */
  async refreshForUnknownKey(url: string): Promise<JwksKeys | null> {
    const entry = this.entries.get(url);
    if (entry && this.now() - entry.fetchedAt < JWKS_UNKNOWN_KID_COOLDOWN_MS) {
      return null;
    }
    if (this.backingOff(url)) throw backingOffError(url);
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
      let entry: Entry;
      try {
        const jwks = await this.fetcher.fetchJwks(url);
        entry = { keys: createLocalJWKSet(jwks), fetchedAt: this.now() };
      } catch (err) {
        this.failedAt.set(url, this.now());
        throw err;
      }
      this.failedAt.delete(url);
      this.entries.set(url, entry);
      return entry;
    })().finally(() => this.inflight.delete(url));
    this.inflight.set(url, loading);
    return loading;
  }

  private backingOff(url: string): boolean {
    const failed = this.failedAt.get(url);
    return (
      failed !== undefined && this.now() - failed < JWKS_FAILURE_BACKOFF_MS
    );
  }
}

function backingOffError(url: string): Error {
  return new Error(
    `${url} failed less than ${JWKS_FAILURE_BACKOFF_MS / 1000} s ago; not refetched yet`,
  );
}
