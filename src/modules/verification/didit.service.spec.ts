import { createHmac } from "node:crypto";
import { mapDiditStatus, verifyDiditSignature } from "./didit.service";

describe("Didit webhook authentication", () => {
  const secret = "test-webhook-secret";
  const timestamp = Math.floor(Date.now() / 1000);
  const raw = Buffer.from(
    JSON.stringify({
      timestamp,
      status: "Approved",
      decision: { name: "أحمد" },
    }),
  );
  const signature = createHmac("sha256", secret).update(raw).digest("hex");
  it("authenticates the entire raw payload, including Arabic", () => {
    expect(() =>
      verifyDiditSignature(raw, signature, String(timestamp), secret),
    ).not.toThrow();
  });
  it("rejects a changed decision", () => {
    expect(() =>
      verifyDiditSignature(
        Buffer.from(raw.toString().replace("أحمد", "علي")),
        signature,
        String(timestamp),
        secret,
      ),
    ).toThrow();
  });
  it("rejects expired deliveries and forged timestamp headers", () => {
    expect(() =>
      verifyDiditSignature(
        raw,
        signature,
        String(timestamp),
        secret,
        (timestamp + 301) * 1000,
      ),
    ).toThrow();
    expect(() =>
      verifyDiditSignature(raw, signature, String(timestamp + 1), secret),
    ).toThrow();
  });
  it.each([undefined, "", "abc", "0".repeat(64)])(
    "rejects missing or invalid signatures: %s",
    (sig) => {
      expect(() =>
        verifyDiditSignature(raw, sig, String(timestamp), secret),
      ).toThrow();
    },
  );
  it.each([
    ["Approved", "APPROVED"],
    ["Declined", "REJECTED"],
    ["Kyc Expired", "EXPIRED"],
    ["In Review", "PENDING"],
    ["Resubmitted", "PENDING"],
  ] as const)("maps %s to %s", (input, expected) => {
    expect(mapDiditStatus(input)).toBe(expected);
  });
});
