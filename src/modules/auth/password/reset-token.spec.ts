import {
  deleteStalePasswordResetTokens,
  hashResetToken,
  newResetToken,
  resetLink,
} from "./reset-token";

describe("newResetToken", () => {
  it("is 32 random bytes as base64url without padding: 43 characters of [A-Za-z0-9_-]", () => {
    for (let i = 0; i < 200; i += 1) {
      const token = newResetToken();
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(token).not.toMatch(/[+/=]/);
      expect(Buffer.from(token, "base64url")).toHaveLength(32);
    }
  });

  it("passes the reset page's own filter ([A-Za-z0-9-_.~]{16,256})", () => {
    expect(newResetToken()).toMatch(/^[A-Za-z0-9\-_.~]{16,256}$/);
  });

  it("never repeats", () => {
    const tokens = new Set(Array.from({ length: 500 }, newResetToken));
    expect(tokens.size).toBe(500);
  });
});

describe("hashResetToken", () => {
  it("is SHA-256, lowercase hex, and differs from the token", () => {
    const token = newResetToken();
    const hash = hashResetToken(token);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).toBe(hashResetToken(token));
    expect(hash).not.toContain(token);
    expect(hashResetToken("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });
});

describe("resetLink", () => {
  it("is exactly `${base}?token=<token>`", () => {
    expect(resetLink("https://on-set.app/reset-password", "abc_-1")).toBe(
      "https://on-set.app/reset-password?token=abc_-1",
    );
    expect(resetLink("onset://auth/reset-password", "abc")).toBe(
      "onset://auth/reset-password?token=abc",
    );
  });
});

describe("deleteStalePasswordResetTokens", () => {
  it("deletes tokens that expired more than a day ago, used or not", async () => {
    const deleteMany = jest.fn().mockResolvedValue({ count: 3 });
    const now = new Date("2026-12-17T12:00:00Z");

    const count = await deleteStalePasswordResetTokens(
      { passwordResetToken: { deleteMany } } as never,
      now,
    );

    expect(count).toBe(3);
    expect(deleteMany).toHaveBeenCalledWith({
      where: { expiresAt: { lt: new Date("2026-12-16T12:00:00Z") } },
    });
  });
});
