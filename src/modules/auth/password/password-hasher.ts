import { Injectable } from "@nestjs/common";

import { normalizePassword } from "@shared";

import { hashPassword, verifyPassword } from "../../../common/crypto/password";

import { PASSWORD_HASH_CONCURRENCY } from "./password.constants";

// =============================================================================
// PasswordHasher — talent/producer passwords on the shared scrypt hashing
// (common/crypto/password.ts, the admin back-office's, unchanged).
// -----------------------------------------------------------------------------
//   * Every password is NFKC-normalised first (normalizePassword), on hash
//     and on verify alike.
//   * verifyOrDummy() compares against a real dummy hash when there is no
//     stored hash, so an unknown email costs what a wrong password costs.
//   * At most PASSWORD_HASH_CONCURRENCY scrypt runs at once per instance
//     (64 MiB each); the rest wait their turn.
// =============================================================================

@Injectable()
export class PasswordHasher {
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
    );
    return this.dummy;
  }

  private async limited<T>(work: () => Promise<T>): Promise<T> {
    if (this.running >= PASSWORD_HASH_CONCURRENCY) {
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    } else {
      this.running += 1;
    }
    try {
      return await work();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.running -= 1;
    }
  }
}
