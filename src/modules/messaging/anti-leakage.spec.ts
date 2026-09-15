import { sanitizeMessageBody } from "./anti-leakage";

// =============================================================================
// Anti-leakage filter — unit tests covering:
//   - clean messages pass through untouched
//   - phone formats: E.164, local, with separators, Arabic-Indic digits
//   - emails: simple, dotted, plus-tagged
//   - URLs: explicit, bare domains, redirectors (wa.me, t.me)
//   - mixed content with multiple leakage kinds
//   - no false positives on common chat phrases
// =============================================================================

describe("sanitizeMessageBody — clean messages", () => {
  it("passes through a normal message unchanged", () => {
    const r = sanitizeMessageBody("Hi! Are you available 12-15 May?");
    expect(r.body).toBe("Hi! Are you available 12-15 May?");
    expect(r.detected).toEqual([]);
    expect(r.blocked).toBe(false);
  });

  it("does not flag year numbers like 1985", () => {
    const r = sanitizeMessageBody("I have been acting since 1985.");
    expect(r.detected).toEqual([]);
  });

  it("does not flag short digit sequences", () => {
    const r = sanitizeMessageBody("My fee is 50000 EGP per day.");
    expect(r.detected).toEqual([]);
  });

  it("does not flag dates like 5/12 or 2026-05-05", () => {
    const r = sanitizeMessageBody("Shoot dates: 5/12 to 2026-05-05.");
    expect(r.detected).toEqual([]);
  });

  it("does not flag file extensions like .mov or .pdf", () => {
    const r = sanitizeMessageBody("I sent the showreel.mov earlier.");
    expect(r.detected).toEqual([]);
  });
});

describe("sanitizeMessageBody — phone detection", () => {
  it("catches E.164 Egyptian number", () => {
    const r = sanitizeMessageBody("Call me at +201012345678");
    expect(r.detected).toContain("PHONE");
    expect(r.body).not.toContain("201012345678");
    expect(r.body).toContain("[hidden]");
  });

  it("catches local form with leading 0", () => {
    const r = sanitizeMessageBody("My number is 01012345678.");
    expect(r.detected).toContain("PHONE");
    expect(r.body).not.toMatch(/01012345678/);
  });

  it("catches Vodafone, Etisalat, Orange, WE prefixes", () => {
    expect(sanitizeMessageBody("01012345678").detected).toContain("PHONE");
    expect(sanitizeMessageBody("01112345678").detected).toContain("PHONE");
    expect(sanitizeMessageBody("01212345678").detected).toContain("PHONE");
    expect(sanitizeMessageBody("01512345678").detected).toContain("PHONE");
  });

  it("catches numbers with dashes or spaces", () => {
    expect(sanitizeMessageBody("010-123-45678").detected).toContain("PHONE");
    expect(sanitizeMessageBody("010 123 45678").detected).toContain("PHONE");
  });

  it("catches numbers with the 0020 international prefix", () => {
    const r = sanitizeMessageBody("Call 0020 1012345678 today");
    expect(r.detected).toContain("PHONE");
  });

  it("catches Arabic-Indic digit phones", () => {
    const r = sanitizeMessageBody("رقمي ٠١٠١٢٣٤٥٦٧٨");
    expect(r.detected).toContain("PHONE");
    expect(r.body).not.toContain("٠١٠١٢٣٤٥٦٧٨");
  });

  it("does NOT catch random 11-digit non-carrier sequences", () => {
    // Starts with 02 or 03 — not a valid Egyptian mobile carrier prefix.
    const r = sanitizeMessageBody("Order id 02012345678 was confirmed");
    expect(r.detected).not.toContain("PHONE");
  });
});

describe("sanitizeMessageBody — email detection", () => {
  it("catches a simple email", () => {
    const r = sanitizeMessageBody("Reach me at sara@example.com");
    expect(r.detected).toContain("EMAIL");
    expect(r.body).not.toContain("sara@example.com");
  });

  it("catches plus-tagged emails", () => {
    const r = sanitizeMessageBody("test+casting@gmail.com");
    expect(r.detected).toContain("EMAIL");
  });

  it("catches multi-dot domains", () => {
    const r = sanitizeMessageBody("hr@studio.co.uk");
    expect(r.detected).toContain("EMAIL");
  });
});

describe("sanitizeMessageBody — URL detection", () => {
  it("catches explicit https URLs", () => {
    const r = sanitizeMessageBody("Portfolio: https://my-portfolio.com");
    expect(r.detected).toContain("URL");
  });

  it("catches www. prefixed domains", () => {
    const r = sanitizeMessageBody("See www.example.com for more.");
    expect(r.detected).toContain("URL");
  });

  it("catches whatsapp redirector links", () => {
    const r = sanitizeMessageBody("DM me on wa.me/201012345678");
    expect(r.detected).toContain("URL");
  });

  it("catches telegram redirector links", () => {
    const r = sanitizeMessageBody("Join t.me/casting_egypt");
    expect(r.detected).toContain("URL");
  });

  it("catches bare domains with known TLDs", () => {
    const r = sanitizeMessageBody("check imdb.com");
    expect(r.detected).toContain("URL");
  });

  it("does NOT catch file extensions or version numbers", () => {
    const r = sanitizeMessageBody("Send me showreel.mov v1.5");
    expect(r.detected).toEqual([]);
  });
});

describe("sanitizeMessageBody — mixed content", () => {
  it("detects multiple kinds in one message", () => {
    const r = sanitizeMessageBody(
      "Email me at sara@example.com or call +201012345678. See www.studio.com",
    );
    expect(r.detected).toEqual(
      expect.arrayContaining(["PHONE", "EMAIL", "URL"]),
    );
    expect(r.body).toContain("[hidden]");
    expect(r.body).not.toContain("sara@example.com");
    expect(r.body).not.toContain("+201012345678");
    expect(r.body).not.toContain("www.studio.com");
  });

  it("preserves clean fragments around redacted content", () => {
    const r = sanitizeMessageBody("Hi! Call 01012345678 anytime.");
    expect(r.body.startsWith("Hi! Call ")).toBe(true);
    expect(r.body.endsWith(" anytime.")).toBe(true);
  });

  it("returns deterministic detected order: PHONE, EMAIL, URL", () => {
    const r = sanitizeMessageBody(
      "visit https://x.com or sara@gmail.com or 01012345678",
    );
    // Order is the canonical (PHONE, EMAIL, URL), not detection order.
    expect(r.detected).toEqual(["PHONE", "EMAIL", "URL"]);
  });
});

describe("sanitizeMessageBody — non-blocking policy", () => {
  it("always returns blocked: false (Sprint 6 sanitize-only policy)", () => {
    const dirty = sanitizeMessageBody(
      "Phone: 01012345678 email: x@y.com link: https://x.com",
    );
    const clean = sanitizeMessageBody("Hi there");
    expect(dirty.blocked).toBe(false);
    expect(clean.blocked).toBe(false);
  });
});
