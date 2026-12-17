import { randomInt } from "node:crypto";

import { REFERRAL_CODE_ALPHABET } from "../constants/referral";
import { isDisposableEmail } from "../constants/disposable-email-domains";

import {
  displayReferralCode,
  generateReferralCode,
  isWellFormedReferralCode,
  normaliseReferralCode,
  referralLink,
} from "./code";

describe("normaliseReferralCode (contract §1)", () => {
  it.each([
    ["onset-7kq4 m2xa", "7KQ4M2XA"],
    ["ONSET-7KQ4M2XA", "7KQ4M2XA"],
    ["  7kq4_m2xa \n", "7KQ4M2XA"],
    ["AUC-THEATRE", "AUCTHEATRE"],
    ["auc theatre", "AUCTHEATRE"],
    ["", ""],
  ])("%j → %j", (raw, expected) => {
    expect(normaliseReferralCode(raw)).toBe(expected);
  });

  it("drops only a LEADING ONSET prefix", () => {
    expect(normaliseReferralCode("ABONSET")).toBe("ABONSET");
  });
});

describe("isWellFormedReferralCode", () => {
  it("accepts A–Z/0–9 only, non-empty", () => {
    expect(isWellFormedReferralCode("7KQ4M2XA")).toBe(true);
    expect(isWellFormedReferralCode("")).toBe(false);
    expect(isWellFormedReferralCode("ÄBC")).toBe(false);
    expect(isWellFormedReferralCode("A/B")).toBe(false);
  });
});

describe("display and link", () => {
  it("shows ONSET- in front and links the bare code", () => {
    expect(displayReferralCode("7KQ4M2XA")).toBe("ONSET-7KQ4M2XA");
    expect(referralLink("7KQ4M2XA")).toBe("https://on-set.app/i/7KQ4M2XA");
  });
});

describe("generateReferralCode", () => {
  it("makes 8 symbols from the 31-symbol alphabet", () => {
    expect(REFERRAL_CODE_ALPHABET).toHaveLength(31);
    expect(REFERRAL_CODE_ALPHABET).not.toMatch(/[01OIL]/);
    for (let i = 0; i < 200; i += 1) {
      const code = generateReferralCode(randomInt);
      expect(code).toMatch(/^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$/);
      // A generated code survives normalisation unchanged.
      expect(normaliseReferralCode(code)).toBe(code);
    }
  });
});

describe("isDisposableEmail", () => {
  it("matches listed domains and their subdomains, any case", () => {
    expect(isDisposableEmail("a@mailinator.com")).toBe(true);
    expect(isDisposableEmail("a@MAILINATOR.COM")).toBe(true);
    expect(isDisposableEmail("a@x.yopmail.com")).toBe(true);
  });
  it("lets real providers through", () => {
    expect(isDisposableEmail("a@gmail.com")).toBe(false);
    expect(isDisposableEmail("a@notmailinator.com")).toBe(false);
    expect(isDisposableEmail("broken")).toBe(false);
  });
});
