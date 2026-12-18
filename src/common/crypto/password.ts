import {
  randomBytes,
  scrypt,
  timingSafeEqual,
  type ScryptOptions,
} from "node:crypto";

// Password hashing for every password door: the admin back-office
// (admin-auth.service.ts) and, since round 4, talent/producer password
// sign-in (modules/auth/password). Moved here unchanged from
// modules/admin/auth so both doors share one implementation.
//
// Node's built-in scrypt: no native dependency to build, OWASP-acceptable
// parameters. The stored string carries its own parameters
// (scrypt$N$r$p$salt$hash) so the cost can be raised later without
// invalidating existing hashes.
// N=2^16, r=8, p=2 sits above the OWASP floor for a high-value credential
// store; the lower-cost dev/test override goes through HashPasswordOptions.
const ALGORITHM = "scrypt";
const DEFAULT_COST = 2 ** 16;
const BLOCK_SIZE = 8;
const PARALLELIZATION = 2;
const SALT_BYTES = 16;
const KEY_BYTES = 32;
const FIELD_COUNT = 6;

export interface HashPasswordOptions {
  /** scrypt N. Must be a power of two. Tests lower it; production uses the default. */
  cost?: number;
}

export async function hashPassword(
  plain: string,
  options: HashPasswordOptions = {},
): Promise<string> {
  const cost = options.cost ?? DEFAULT_COST;
  const salt = randomBytes(SALT_BYTES);
  const key = await derive(plain, salt, cost);
  return [
    ALGORITHM,
    cost,
    BLOCK_SIZE,
    PARALLELIZATION,
    salt.toString("base64url"),
    key.toString("base64url"),
  ].join("$");
}

export async function verifyPassword(
  plain: string,
  stored: string,
): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== FIELD_COUNT || parts[0] !== ALGORITHM) return false;
  const cost = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  if (!Number.isInteger(cost) || r !== BLOCK_SIZE || p !== PARALLELIZATION)
    return false;
  try {
    const salt = Buffer.from(parts[4], "base64url");
    const expected = Buffer.from(parts[5], "base64url");
    if (expected.length !== KEY_BYTES) return false;
    const actual = await derive(plain, salt, cost);
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function derive(plain: string, salt: Buffer, cost: number): Promise<Buffer> {
  const options: ScryptOptions = {
    N: cost,
    r: BLOCK_SIZE,
    p: PARALLELIZATION,
    maxmem: 128 * cost * BLOCK_SIZE * 2,
  };
  return new Promise((resolve, reject) => {
    scrypt(plain, salt, KEY_BYTES, options, (err, key) =>
      err ? reject(err) : resolve(key),
    );
  });
}
