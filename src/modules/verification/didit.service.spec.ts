import { createHmac } from "node:crypto";

import { IdentityConfigView } from "@shared";

import type { AppConfigService } from "../../config/config.service";
import {
  DiditService,
  diditSessionToken,
  mapDiditStatus,
  producerStatusFor,
  verifyDiditSignature,
} from "./didit.service";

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

describe("Didit native session credentials", () => {
  it.each(["session/Ab_c-123", "ar/session/Ab_c-123", "en/session/Ab_c-123"])(
    "resumes documented URL format %s",
    (path) => {
      expect(diditSessionToken(`https://verify.didit.me/${path}`)).toBe(
        "Ab_c-123",
      );
    },
  );
  it.each([
    null,
    "invalid",
    "http://verify.didit.me/session/secret",
    "https://verify.didit.me.evil.test/session/secret",
    "https://user:secret@verify.didit.me/session/secret",
    "https://verify.didit.me:444/session/secret",
    "https://verify.didit.me/session/",
    "https://verify.didit.me/secret",
    "https://verify.didit.me/session/secret/extra",
    "https://verify.didit.me/session/secret?token=secret",
    "https://verify.didit.me/session/secret#secret",
    "https://verify.didit.me/session/%2Fsecret",
  ])(
    "rejects malformed or untrusted session URLs without exposing them",
    (url) => {
      expect(() => diditSessionToken(url)).toThrow(
        "Identity session is unavailable.",
      );
    },
  );
});

describe("Didit status for an individual producer (round 4 set 2)", () => {
  it("leaves a pass for the reviewer and keeps every other outcome", () => {
    expect(producerStatusFor(mapDiditStatus("Approved"))).toBe("PENDING");
    expect(producerStatusFor(mapDiditStatus("Declined"))).toBe("REJECTED");
    expect(producerStatusFor(mapDiditStatus("Abandoned"))).toBe("EXPIRED");
    expect(producerStatusFor(mapDiditStatus("In Review"))).toBe("PENDING");
  });
});

describe("identity config (round 4 set 2)", () => {
  const settingsFor = (environment: "disabled" | "sandbox" | "live") =>
    new DiditService(
      {} as never,
      { didit: { environment } } as unknown as AppConfigService,
      {} as never,
      {} as never,
      {} as never,
    ).settings();

  it("sends an individual producer to Didit only while Didit is live", () => {
    expect(IdentityConfigView.parse(settingsFor("live"))).toEqual({
      enabled: true,
      environment: "live",
      producerIdMethod: "DIDIT",
    });
    // A sandbox check cannot verify a producer: upload the ID instead.
    expect(settingsFor("sandbox")).toEqual({
      enabled: true,
      environment: "sandbox",
      producerIdMethod: "UPLOAD",
    });
    expect(settingsFor("disabled")).toEqual({
      enabled: false,
      environment: "disabled",
      producerIdMethod: "UPLOAD",
    });
  });
});
