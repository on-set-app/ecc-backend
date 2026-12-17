import * as crypto from "../../../common/crypto/password";

import { PasswordHasher } from "./password-hasher";

jest.mock("../../../common/crypto/password", () => {
  const actual = jest.requireActual("../../../common/crypto/password");
  return {
    ...actual,
    hashPassword: jest.fn(actual.hashPassword),
    verifyPassword: jest.fn(actual.verifyPassword),
  };
});

const hashPassword = crypto.hashPassword as jest.MockedFunction<
  typeof crypto.hashPassword
>;
const verifyPassword = crypto.verifyPassword as jest.MockedFunction<
  typeof crypto.verifyPassword
>;
const actual = jest.requireActual<typeof crypto>(
  "../../../common/crypto/password",
);

beforeEach(() => {
  hashPassword.mockImplementation(actual.hashPassword);
  verifyPassword.mockImplementation(actual.verifyPassword);
});

describe("PasswordHasher", () => {
  it("hashes with the shared scrypt helper and verifies the same password", async () => {
    const hasher = new PasswordHasher();
    const stored = await hasher.hash("correct horse battery");

    expect(stored).toMatch(/^scrypt\$65536\$8\$2\$/);
    await expect(
      hasher.verifyOrDummy("correct horse battery", stored),
    ).resolves.toBe(true);
    await expect(hasher.verifyOrDummy("wrong horse", stored)).resolves.toBe(
      false,
    );
  });

  it("normalises (NFKC) on hash and verify alike", async () => {
    const hasher = new PasswordHasher();
    const stored = await hasher.hash("caf\u00e9-latte-1");
    await expect(
      hasher.verifyOrDummy("cafe\u0301-latte-1", stored),
    ).resolves.toBe(true);
  });

  it("has no 72-byte limit: passwords differing after byte 72 differ", async () => {
    const hasher = new PasswordHasher();
    const prefix = "x".repeat(100);
    const stored = await hasher.hash(`${prefix}A`);
    await expect(hasher.verifyOrDummy(`${prefix}B`, stored)).resolves.toBe(
      false,
    );
  });

  it("runs a real scrypt against a dummy hash when there is no stored hash", async () => {
    const hasher = new PasswordHasher();

    await expect(hasher.verifyOrDummy("anything", null)).resolves.toBe(false);
    await expect(hasher.verifyOrDummy("anything", null)).resolves.toBe(false);

    // One dummy hash per instance, then a verify against it every time.
    expect(hashPassword).toHaveBeenCalledTimes(1);
    expect(verifyPassword).toHaveBeenCalledTimes(2);
    const against = verifyPassword.mock.calls[0][1];
    expect(against).toMatch(/^scrypt\$65536\$/);
  });

  it("never lets the dummy hash's own password through", async () => {
    const hasher = new PasswordHasher();
    await expect(
      hasher.verifyOrDummy("onset-mobile-dummy-password", null),
    ).resolves.toBe(false);
  });

  it("runs at most two scrypt computations at once", async () => {
    let running = 0;
    let peak = 0;
    const releases: Array<() => void> = [];
    hashPassword.mockImplementation(async () => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise<void>((resolve) => releases.push(resolve));
      running -= 1;
      return "scrypt$stub";
    });
    const hasher = new PasswordHasher();

    const all = Promise.all(
      Array.from({ length: 5 }, (_, i) => hasher.hash(`password-${i}`)),
    );
    for (let done = 0; done < 5; ) {
      await new Promise((resolve) => setImmediate(resolve));
      const release = releases.shift();
      if (release) {
        release();
        done += 1;
      }
    }
    await expect(all).resolves.toHaveLength(5);
    expect(peak).toBe(2);
  });
});
