/**
 * Deterministic PRNG for the dev seed.
 *
 * `Math.random()` would make every reseed produce a different database, so a
 * bug you saw yesterday is gone today and screenshots never match. mulberry32
 * from a fixed integer seed keeps the dataset byte-identical across runs while
 * still looking unstructured.
 */
export class Rng {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0;
  }

  /** Uniform in [0, 1). */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Uniform integer in [min, max] inclusive. */
  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }

  bool(trueProbability = 0.5): boolean {
    return this.next() < trueProbability;
  }

  pick<T>(items: readonly T[]): T {
    if (items.length === 0)
      throw new Error("Rng.pick called with an empty list");
    return items[Math.floor(this.next() * items.length)]!;
  }

  /** `count` distinct items, or the whole list when it is shorter. */
  sample<T>(items: readonly T[], count: number): T[] {
    const pool = [...items];
    const take = Math.min(count, pool.length);
    const out: T[] = [];
    for (let i = 0; i < take; i++) {
      out.push(pool.splice(Math.floor(this.next() * pool.length), 1)[0]!);
    }
    return out;
  }

  /** A date `minDaysAgo`–`maxDaysAgo` before `reference`, truncated to the minute. */
  pastDate(reference: Date, minDaysAgo: number, maxDaysAgo: number): Date {
    const days = this.int(minDaysAgo, maxDaysAgo);
    const d = new Date(
      reference.getTime() - days * 86_400_000 - this.int(0, 1439) * 60_000,
    );
    d.setSeconds(0, 0);
    return d;
  }

  /** A date `minDaysAhead`–`maxDaysAhead` after `reference`, truncated to the minute. */
  futureDate(
    reference: Date,
    minDaysAhead: number,
    maxDaysAhead: number,
  ): Date {
    const days = this.int(minDaysAhead, maxDaysAhead);
    const d = new Date(
      reference.getTime() + days * 86_400_000 + this.int(0, 1439) * 60_000,
    );
    d.setSeconds(0, 0);
    return d;
  }
}
