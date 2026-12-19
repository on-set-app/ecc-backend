import { Injectable } from "@nestjs/common";
import type { JSONWebKeySet } from "jose";

import { isJwks, type JwksFetcher } from "./jwks.port";
import { JWKS_FETCH_TIMEOUT_MS } from "./social.constants";

/** The production JwksFetcher: one GET to the provider's published URL. */
@Injectable()
export class HttpJwksFetcher implements JwksFetcher {
  async fetchJwks(url: string): Promise<JSONWebKeySet> {
    const response = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(JWKS_FETCH_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`Key set ${url} answered ${response.status}`);
    }
    const body: unknown = await response.json();
    if (!isJwks(body)) {
      throw new Error(`Key set ${url} is not a JWKS`);
    }
    return body;
  }
}
