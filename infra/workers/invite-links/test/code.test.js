import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  displayCode,
  looksLikeCode,
  normaliseCode,
  parseCode,
} from "../lib/code.js";

describe("normaliseCode (CONTRACT §1)", () => {
  it("handles the contract's examples", () => {
    assert.equal(normaliseCode("onset-7kq4 m2xa"), "7KQ4M2XA");
    assert.equal(normaliseCode("AUC-THEATRE"), "AUCTHEATRE");
  });

  it("trims, upper-cases and drops spaces, dashes and underscores", () => {
    assert.equal(normaliseCode("  7kq4_m2-xa \t"), "7KQ4M2XA");
    assert.equal(normaliseCode("ONSET-7KQ4M2XA"), "7KQ4M2XA");
    assert.equal(normaliseCode("on set_7KQ4M2XA"), "7KQ4M2XA");
  });

  it("drops only a leading ONSET", () => {
    assert.equal(normaliseCode("7KQ4ONSET"), "7KQ4ONSET");
    assert.equal(normaliseCode("ONSETONSETAB"), "ONSETAB");
  });

  it("copes with empty input", () => {
    assert.equal(normaliseCode(""), "");
    assert.equal(normaliseCode(undefined), "");
  });
});

describe("parseCode", () => {
  it("returns the normalised code", () => {
    assert.equal(parseCode("onset-7kq4 m2xa"), "7KQ4M2XA");
  });

  it("rejects what can never be a code", () => {
    assert.equal(parseCode(""), null);
    assert.equal(parseCode("ONSET-"), null);
    assert.equal(parseCode("7KQ4/../x"), null);
    assert.equal(parseCode("<script>"), null);
    assert.equal(parseCode("A".repeat(41)), null);
    assert.equal(parseCode("كود"), null);
  });
});

describe("displayCode", () => {
  it("adds the ONSET- prefix", () => {
    assert.equal(displayCode("7KQ4M2XA"), "ONSET-7KQ4M2XA");
  });
});

describe("looksLikeCode (a format the backend can have stored)", () => {
  it("accepts 4 to 24 letters and digits", () => {
    assert.equal(looksLikeCode("7KQ4M2XA"), true);
    assert.equal(looksLikeCode("FEST"), true);
    assert.equal(looksLikeCode("A".repeat(24)), true);
  });

  it("refuses anything else", () => {
    assert.equal(looksLikeCode("ABC"), false);
    assert.equal(looksLikeCode("A".repeat(25)), false);
    assert.equal(looksLikeCode("7kq4m2xa"), false);
    assert.equal(looksLikeCode(null), false);
  });
});
