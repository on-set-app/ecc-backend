import { hashPassword, verifyPassword } from "./password";

// Low cost keeps the suite fast; production uses the default cost.
const TEST_COST = 2 ** 10;

describe("password hashing (scrypt)", () => {
  it("verifies the password it hashed", async () => {
    const hash = await hashPassword("correct horse battery staple", {
      cost: TEST_COST,
    });

    await expect(
      verifyPassword("correct horse battery staple", hash),
    ).resolves.toBe(true);
  });

  it("rejects a different password", async () => {
    const hash = await hashPassword("correct horse battery staple", {
      cost: TEST_COST,
    });

    await expect(verifyPassword("wrong", hash)).resolves.toBe(false);
  });

  it("salts: the same password hashes differently each time", async () => {
    const a = await hashPassword("same", { cost: TEST_COST });
    const b = await hashPassword("same", { cost: TEST_COST });

    expect(a).not.toBe(b);
  });

  it("encodes its own parameters so the cost can be raised later without breaking old hashes", async () => {
    const hash = await hashPassword("pw", { cost: TEST_COST });

    expect(hash.startsWith("scrypt$")).toBe(true);
    expect(hash.split("$")).toHaveLength(6);
  });

  it("returns false (never throws) for a malformed stored hash", async () => {
    await expect(verifyPassword("pw", "not-a-hash")).resolves.toBe(false);
    await expect(verifyPassword("pw", "")).resolves.toBe(false);
  });
});
