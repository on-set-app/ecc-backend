import {
  deleteStalePasswordResetTokens,
  hashResetToken,
} from "./reset-token";

describe("hashResetToken", () => {
  it("is SHA-256, lowercase hex, and differs from the token", () => {
    const token = "AbC_-123AbC_-123AbC_-123";
    const hash = hashResetToken(token);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).toBe(hashResetToken(token));
    expect(hash).not.toContain(token);
    expect(hashResetToken("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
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
