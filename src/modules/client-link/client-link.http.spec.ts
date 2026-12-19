import type { Request } from "express";

import {
  basePathFor,
  buildPageCsp,
  CLIENT_LINK_REQ_LINK_ID,
  clientLinkTracker,
  isClientLinkUrl,
  tokenFromUrl,
  parseCookies,
  wantsJson,
} from "./client-link.http";

describe("buildPageCsp", () => {
  it("allows images only from the given origins, style/script only by nonce", () => {
    const csp = buildPageCsp("abc", ["https://m.example"]);
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("img-src https://m.example");
    // No video since self-tapes were removed.
    expect(csp).toContain("media-src 'none'");
    expect(csp).toContain("style-src 'nonce-abc'");
    expect(csp).toContain("script-src 'nonce-abc'");
    expect(csp).toContain("form-action 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("base-uri 'none'");
    expect(csp).not.toContain("unsafe-inline");
  });

  it("falls back to 'none' for media when there is none", () => {
    expect(buildPageCsp("abc", [])).toContain("img-src 'none'");
  });
});

describe("helpers", () => {
  it("keys the throttle by IP and the VERIFIED link id only", () => {
    expect(
      clientLinkTracker({ ip: "1.2.3.4", [CLIENT_LINK_REQ_LINK_ID]: "abc123" }),
    ).toBe("1.2.3.4:abc123");
    // Not verified (garbage or tampered token): one shared bucket per IP.
    expect(
      clientLinkTracker({ ip: "1.2.3.4", [CLIENT_LINK_REQ_LINK_ID]: null }),
    ).toBe("1.2.3.4:-");
    expect(clientLinkTracker({ ip: "1.2.3.4" })).toBe("1.2.3.4:-");
  });

  it("finds the token in a /p URL", () => {
    expect(tokenFromUrl("/p/abc.def/picks?lang=en")).toBe("abc.def");
    expect(tokenFromUrl("/p/abc.def?x=1")).toBe("abc.def");
    expect(tokenFromUrl("/v1/projects")).toBeUndefined();
    expect(isClientLinkUrl("/p/abc")).toBe(true);
    expect(isClientLinkUrl("/projects/p/abc")).toBe(false);
    expect(isClientLinkUrl("/public/x")).toBe(false);
  });

  it("parses cookies defensively", () => {
    const c = parseCookies('a=1; cl_x=%41b; bad; q="v"; a=2');
    expect(c.get("a")).toBe("1");
    expect(c.get("cl_x")).toBe("Ab");
    expect(c.get("q")).toBe("v");
    expect(parseCookies(undefined).size).toBe(0);
    expect(parseCookies("x=%E0%A4%A").size).toBe(0);
  });

  it("builds a base path only from a token-shaped value", () => {
    expect(basePathFor("abc.DEF_-1")).toBe("/p/abc.DEF_-1");
    expect(basePathFor('"><script>')).toBe("/p/-");
    expect(basePathFor(undefined)).toBe("/p/-");
  });

  it("detects JSON callers", () => {
    const req = (h: Record<string, string>) =>
      ({ headers: h }) as unknown as Request;
    expect(wantsJson(req({ "content-type": "application/json" }))).toBe(true);
    expect(wantsJson(req({ accept: "application/json" }))).toBe(true);
    expect(wantsJson(req({ accept: "text/html,application/json" }))).toBe(
      false,
    );
  });
});
