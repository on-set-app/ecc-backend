import {
  linkRevealsPhone,
  redactContactDetails,
  sanitizeMessageBody,
} from "./anti-leakage";

// =============================================================================
// Anti-leakage filter — unit tests covering:
//   - clean messages pass through untouched
//   - phone formats: E.164, local, with separators, Arabic-Indic digits
//   - emails: simple, dotted, plus-tagged
//   - URLs: explicit, bare domains, redirectors (wa.me, t.me)
//   - mixed content with multiple leakage kinds
//   - no false positives on common chat phrases
//   - UX phase B3b: links that give out a phone number (linkRevealsPhone)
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

// =============================================================================
// Q1.3 (QA F-10) — social handles + spelled-out emails, and the field helper
// =============================================================================

describe("sanitizeMessageBody — social handles", () => {
  it("redacts an Instagram-style handle and reports it as URL", () => {
    const r = sanitizeMessageBody("insta @nadia.qa");
    expect(r.body).toBe("insta [hidden]");
    expect(r.detected).toEqual(["URL"]);
  });

  it("redacts underscore handles mid-sentence", () => {
    const r = sanitizeMessageBody("find me @salma_t on tiktok please");
    expect(r.body).toBe("find me [hidden] on tiktok please");
  });

  it("does not double-count the domain half of an email as a handle", () => {
    const r = sanitizeMessageBody("mail salma@example.com now");
    expect(r.body).toBe("mail [hidden] now");
    expect(r.detected).toEqual(["EMAIL"]);
  });

  it('does not flag a bare @ or "@ 5pm" style text', () => {
    expect(sanitizeMessageBody("meet @ 5pm").detected).toEqual([]);
    expect(sanitizeMessageBody("a @ b").detected).toEqual([]);
  });
});

describe("sanitizeMessageBody — spelled-out emails", () => {
  it('redacts "name at gmail dot com"', () => {
    const r = sanitizeMessageBody("write to nadia at gmail dot com tonight");
    expect(r.body).toBe("write to [hidden] tonight");
    expect(r.detected).toEqual(["EMAIL"]);
  });

  it('redacts bracketed variants like "nadia [at] gmail [dot] com"', () => {
    const r = sanitizeMessageBody("nadia [at] gmail [dot] com");
    expect(r.body).toBe("[hidden]");
  });

  it("redacts the two halves even when they are split (the QA repro)", () => {
    const r = sanitizeMessageBody("gmail dot com nadia at gmail");
    expect(r.body).toBe("[hidden] [hidden]");
    expect(r.detected).toEqual(["EMAIL"]);
  });

  it('does not flag ordinary "at" / "dot" prose', () => {
    expect(sanitizeMessageBody("meet at the studio at noon").detected).toEqual(
      [],
    );
    expect(sanitizeMessageBody("a dot on the map").detected).toEqual([]);
    expect(sanitizeMessageBody("look at Gmail later").detected).toEqual([]);
  });

  it("still redacts the full QA message end to end", () => {
    const r = sanitizeMessageBody(
      "واتس ٠١٠١٢٣٤٥٦٧٨ / insta @nadia.qa / wa.me/201012345678 / gmail dot com nadia at gmail",
    );
    expect(r.body).toBe(
      "واتس [hidden] / insta [hidden] / [hidden] / [hidden] [hidden]",
    );
    expect(r.detected).toEqual(["PHONE", "EMAIL", "URL"]);
  });
});

describe("redactContactDetails — field helper", () => {
  it("returns the redacted text for a string", () => {
    expect(redactContactDetails("Call me on 01011122233")).toBe(
      "Call me on [hidden]",
    );
  });

  it("leaves clean text untouched", () => {
    expect(redactContactDetails("Available all October")).toBe(
      "Available all October",
    );
  });

  it("preserves null and undefined so optional fields stay optional", () => {
    expect(redactContactDetails(null)).toBeNull();
    expect(redactContactDetails(undefined)).toBeUndefined();
  });
});

// QA 2026-11-02: separators, foreign numbers, spelled-out digits and
// social-handle prefixes all slipped through.
describe("sanitizeMessageBody — QA 2026-11-02 evasions", () => {
  it.each([
    ["call 010/1234/5678 now", "call [hidden] now"],
    ["010_1234_5678", "[hidden]"],
    ["010  1234  5678", "[hidden]"],
    ["010 - 1234 - 5678", "[hidden]"],
    ["(010) 1234 5678", "([hidden]"],
    ["٠١٠/١٢٣٤/٥٦٧٨", "[hidden]"],
  ])("redacts an Egyptian number written as %j", (input, expected) => {
    const r = sanitizeMessageBody(input);
    expect(r.body).toBe(expected);
    expect(r.detected).toEqual(["PHONE"]);
  });

  it.each([
    "+44 7911 123456",
    "+1 (415) 555-2671",
    "+971501234567",
    "00971 50 123 4567",
  ])("redacts the foreign number %j", (input) => {
    const r = sanitizeMessageBody(`reach me ${input} please`);
    expect(r.body).toBe("reach me [hidden] please");
    expect(r.detected).toEqual(["PHONE"]);
  });

  it.each([
    "zero one zero one two three four five six seven eight",
    "zero one zero, 1234, five six seven eight",
    "صفر واحد صفر واحد اتنين تلاتة اربعة خمسة ستة سبعة تمانية",
  ])("redacts spelled-out digits %j", (input) => {
    const r = sanitizeMessageBody(`number: ${input}`);
    expect(r.body).toBe("number: [hidden]");
    expect(r.detected).toEqual(["PHONE"]);
  });

  it.each([
    ["insta: nadia_q", "insta: [hidden]"],
    ["instagram nadia.q", "instagram [hidden]"],
    ["snap: nadia", "snap: [hidden]"],
    ["snapchat nadia22", "snapchat [hidden]"],
    ["IG: nadia.q", "IG: [hidden]"],
    ["tiktok - nadia", "tiktok - [hidden]"],
    ["انستا nadia_q", "انستا [hidden]"],
    ["سناب: nadia", "سناب: [hidden]"],
  ])("redacts the handle in %j", (input, expected) => {
    const r = sanitizeMessageBody(input);
    expect(r.body).toBe(expected);
    expect(r.detected).toEqual(["URL"]);
  });

  it.each(["linktr.ee/nadia", "beacons.ai/nadia", "nadia.bio", "bit.ly/x1"])(
    "redacts the link %j",
    (input) => {
      const r = sanitizeMessageBody(`see ${input}`);
      expect(r.body).toBe("see [hidden]");
      expect(r.detected).toEqual(["URL"]);
    },
  );

  it.each([
    "Shoot 15/10/2026 12:30 at the studio",
    "Snap a photo of the set at 5/12",
    "Need someone who can count one two three on cue",
    "Budget 1500000 EGP, 10 years experience, since 1985",
    "Shoot dates: 2026-11-02 and 2026-11-05",
    "I have one or two scenes",
  ])("leaves %j alone", (input) => {
    const r = sanitizeMessageBody(input);
    expect(r.body).toBe(input);
    expect(r.detected).toEqual([]);
  });
});

// QA 2026-11-02 (N-2): one space between every digit got through, because
// the carrier group `01X` had to be typed without separators.
describe("sanitizeMessageBody — digit-by-digit separators", () => {
  it.each([
    "0 1 0 1 2 3 4 5 6 7 8",
    "0-1-0-1-2-3-4-5-6-7-8",
    "0.1.0.1.2.3.4.5.6.7.8",
    "0/1/0/1/2/3/4/5/6/7/8",
    "0 1 0-1 2.3 4 5-6 7 8",
    "01 0 1234 5678",
    "0 10 1234 5678",
    "+2 0 1 0 1 2 3 4 5 6 7 8",
    "٠ ١ ٠ ١ ٢ ٣ ٤ ٥ ٦ ٧ ٨",
    "۰ ۱ ۰ ۱ ۲ ۳ ۴ ۵ ۶ ۷ ۸",
  ])("redacts %j", (phone) => {
    const r = sanitizeMessageBody(`كلمني على ${phone} please`);
    expect(r.detected).toEqual(["PHONE"]);
    expect(r.body).toBe("كلمني على [hidden] please");
  });

  it.each([
    "Fee 5 000 EGP per shooting day",
    "الأجر ٥ ٠٠٠ جنيه في اليوم",
    "Budget 10 000 000 EGP total",
    "Shoot on 12 10 2026, call time 7 30",
    "Ages 18 to 25, 2 or 3 days",
    "Scenes 1 2 3 4 5 6 7 8 9 10 are outdoors",
    "عمري ٢٥ سنة وطولي ١٧٠ سم",
    "Shoot 01 10 2026 to 15 10 2026",
  ])("leaves %j alone", (input) => {
    const r = sanitizeMessageBody(input);
    expect(r.detected).toEqual([]);
    expect(r.body).toBe(input);
  });
});

// UX phase B3b: producer portfolio links and website.
describe("linkRevealsPhone", () => {
  it.each([
    ["a WhatsApp chat link", "https://wa.me/201012345678"],
    ["a WhatsApp link with no number", "https://wa.me/message/ABCDEF"],
    [
      "a WhatsApp subdomain",
      "https://api.whatsapp.com/send?phone=201012345678",
    ],
    ["a WhatsApp group link", "https://chat.whatsapp.com/AbCdEf123"],
    ["whatsapp.com itself", "https://whatsapp.com/channel/abc"],
    ["a Telegram number link", "https://t.me/+201012345678"],
    ["a telegram.me number link", "https://telegram.me/+201012345678"],
    ["a Viber invite", "https://invite.viber.com/?g2=AQBxyz"],
    ["a Viber number link", "https://viber.click/201012345678"],
    ["a local number in the path", "https://example.com/call/01012345678"],
    [
      "an international number in the query",
      "https://example.com/?phone=+201012345678",
    ],
    [
      "a percent-encoded number in the query",
      "https://example.com/?phone=%2B201012345678",
    ],
    ["a foreign number", "https://example.com/?tel=%2B447911123456"],
    ["a spaced number", "https://example.com/010-1234-5678"],
    [
      "an Arabic-Indic number",
      "https://example.com/\u0660\u0661\u0660\u0661\u0662\u0663\u0664\u0665\u0666\u0667\u0668",
    ],
  ])("is true for %s", (_, link) => {
    expect(linkRevealsPhone(link)).toBe(true);
  });

  it.each([
    ["a Vimeo link", "https://vimeo.com/76979871"],
    ["a ten-digit Vimeo id", "https://vimeo.com/1012345678"],
    ["a YouTube link", "https://www.youtube.com/watch?v=dQw4w9WgXcQ"],
    ["a Behance project", "https://www.behance.net/gallery/123456789/Title"],
    [
      "a long video id",
      "https://www.tiktok.com/@studio/video/7312345678901234567",
    ],
    ["a long query id", "https://www.facebook.com/watch/?v=1012345678901234"],
    ["a Telegram channel", "https://t.me/studiochannel"],
    ["a Telegram invite", "https://t.me/+AbCdEf123"],
    ["a dated path", "https://example.com/2024/05/12/showreel"],
    ["a plain site", "https://nileads.example/work"],
  ])("is false for %s", (_, link) => {
    expect(linkRevealsPhone(link)).toBe(false);
  });
});
