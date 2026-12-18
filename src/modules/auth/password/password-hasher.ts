import { Injectable } from "@nestjs/common";

import { normalizePassword } from "@shared";

import { hashPassword, verifyPassword } from "../../../common/crypto/password";
import { AuthBusyError } from "../../../common/errors/domain-errors";

import {
  PASSWORD_HASH_CONCURRENCY,
  PASSWORD_HASH_MAX_WAITING,
  PASSWORD_HASH_WAIT_TIMEOUT_MS,
} from "./password.constants";

// =============================================================================
// PasswordHasher — talent/producer passwords on the shared scrypt hashing
// (common/crypto/password.ts, the admin back-office's, unchanged).
// -----------------------------------------------------------------------------
//   * Every password is NFKC-normalised first (normalizePassword), on hash
//     and on verify alike.
//   * verifyOrDummy() compares against a real dummy hash when there is no
//     stored hash, so an unknown email costs what a wrong password costs.
//   * At most PASSWORD_HASH_CONCURRENCY scrypt runs at once per instance
//     (64 MiB each); the rest wait their turn — at most
//     PASSWORD_HASH_MAX_WAITING of them, each for at most
//     PASSWORD_HASH_WAIT_TIMEOUT_MS. Past either, 503 AUTH_BUSY: a burst of
//     logins cannot pile up requests (and memory) without bound.
// =============================================================================

@Injectable()
export class PasswordHasher {
  /** Seams for tests: the queue's bounds. */
  protected readonly maxWaiting: number = PASSWORD_HASH_MAX_WAITING;
  protected readonly waitTimeoutMs: number = PASSWORD_HASH_WAIT_TIMEOUT_MS;

  private running = 0;
  private readonly waiting: Array<() => void> = [];
  private dummy: Promise<string> | null = null;

  hash(raw: string): Promise<string> {
    return this.limited(() => hashPassword(normalizePassword(raw)));
  }

  /** True when `raw` matches `stored`; with no stored hash, always false. */
  async verifyOrDummy(raw: string, stored: string | null): Promise<boolean> {
    const against = stored ?? (await this.dummyHash());
    const matches = await this.limited(() =>
      verifyPassword(normalizePassword(raw), against),
    );
    return stored !== null && matches;
  }

  private dummyHash(): Promise<string> {
    this.dummy ??= this.limited(() =>
      hashPassword("onset-mobile-dummy-password"),
    ).catch((err: unknown) => {
      // A busy queue must not leave a rejected dummy behind for good.
      this.dummy = null;
      throw err;
    });
    return this.dummy;
  }

  private async limited<T>(work: () => Promise<T>): Promise<T> {
    if (this.running >= PASSWORD_HASH_CONCURRENCY) {
      await this.slot();
    } else {
      this.running += 1;
    }
    try {
      return await work();
    } finally {
      // The slot passes straight to the next waiter, if any.
      const next = this.waiting.shift();
      if (next) next();
      else this.running -= 1;
    }
  }

  /** Wait for a running computation to hand over its slot, within bounds. */
  private slot(): Promise<void> {
    if (this.waiting.length >= this.maxWaiting) {
      return Promise.reject(authBusy());
    }
    return new Promise<void>((resolve, reject) => {
      const waiter = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        const at = this.waiting.indexOf(waiter);
        if (at !== -1) this.waiting.splice(at, 1);
        reject(authBusy());
      }, this.waitTimeoutMs);
      this.waiting.push(waiter);
    });
  }
}

function authBusy(): AuthBusyError {
  return new AuthBusyError(
    "Server busy",
    "Too many sign-ins are being checked right now. Try again in a moment.",
  );
}
