import type { NextFunction, Request, Response } from "express";

import {
  CLIENT_LINK_IP_LIMIT,
  CLIENT_LINK_MAX_BODY_BYTES,
} from "./client-link.constants";
import { BASELINE_HEADERS, CLIENT_LINK_REQ_LINK_ID } from "./client-link.http";
import {
  ClientLinkHttpMiddleware,
  clientLinkRequestLimit,
} from "./client-link.middleware";
import { ClientLinkSigner } from "./client-link.signer";

// =============================================================================
// /p middleware: body cap before parsing (rendered as a page), baseline
// headers, signature verified once for the throttle key, per-IP limit.
// =============================================================================

const signer = new ClientLinkSigner({
  auth: { accessSecret: "unit_test_access_secret_value_min_32_chars" },
  clientLinks: { baseUrl: "https://api.on-set.app" },
} as never);
const LINK_ID = "clxlinkid000000000000000001";

interface FakeRes {
  headersSent: boolean;
  headers: Map<string, string>;
  setHeader: jest.Mock;
  status: jest.Mock;
  type: jest.Mock;
  send: jest.Mock;
  json: jest.Mock;
}

function fakeRes(): FakeRes {
  const headers = new Map<string, string>();
  const res: FakeRes = {
    headersSent: false,
    headers,
    setHeader: jest.fn(),
    status: jest.fn(),
    type: jest.fn(),
    send: jest.fn(),
    json: jest.fn(),
  };
  res.setHeader.mockImplementation((k: string, v: string) => {
    headers.set(k, v);
    return res;
  });
  res.status.mockReturnValue(res);
  res.type.mockReturnValue(res);
  res.send.mockReturnValue(res);
  res.json.mockReturnValue(res);
  return res;
}

function fakeReq(overrides: Record<string, unknown> = {}): Request {
  return {
    method: "GET",
    headers: {},
    query: {},
    ip: "9.9.9.9",
    originalUrl: `/p/${signer.tokenFor(LINK_ID)}`,
    ...overrides,
  } as unknown as Request;
}

describe("clientLinkRequestLimit (before the body parsers)", () => {
  it("passes small bodies and bodiless requests", () => {
    const next = jest.fn() as NextFunction;
    clientLinkRequestLimit(
      fakeReq({ method: "POST", headers: { "content-length": "120" } }),
      fakeRes() as unknown as Response,
      next,
    );
    clientLinkRequestLimit(fakeReq(), fakeRes() as unknown as Response, next);
    expect(next).toHaveBeenCalledTimes(2);
  });

  it("refuses an oversized body unread, as a page with the /p headers", () => {
    const res = fakeRes();
    const next = jest.fn() as NextFunction;
    clientLinkRequestLimit(
      fakeReq({
        method: "POST",
        headers: { "content-length": String(CLIENT_LINK_MAX_BODY_BYTES + 1) },
      }),
      res as unknown as Response,
      next,
    );
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(413);
    expect(res.type).toHaveBeenCalledWith("html");
    expect(res.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
  });

  it("answers the page script with { code }, and refuses chunked bodies", () => {
    const res = fakeRes();
    clientLinkRequestLimit(
      fakeReq({
        method: "POST",
        headers: {
          "content-type": "application/json",
          "transfer-encoding": "chunked",
        },
      }),
      res as unknown as Response,
      jest.fn(),
    );
    expect(res.status).toHaveBeenCalledWith(411);
    expect(res.json).toHaveBeenCalledWith({ code: "VALIDATION_FAILED" });
  });
});

describe("ClientLinkHttpMiddleware", () => {
  function setup(production: boolean, isBlocked = false) {
    const storage = {
      increment: jest.fn().mockResolvedValue({
        totalHits: 1,
        timeToExpire: 60,
        isBlocked,
        timeToBlockExpire: isBlocked ? 42 : 0,
      }),
    };
    const config = { isProduction: () => production };
    const mw = new ClientLinkHttpMiddleware(
      signer,
      config as never,
      storage as never,
    );
    return { mw, storage };
  }

  it("sets the headers and the verified link id, without limiting outside production", async () => {
    const { mw, storage } = setup(false);
    const req = fakeReq();
    const res = fakeRes();
    const next = jest.fn();
    await mw.use(req, res as unknown as Response, next);
    for (const [k, v] of Object.entries(BASELINE_HEADERS)) {
      expect(res.headers.get(k)).toBe(v);
    }
    expect(
      (req as unknown as Record<string, unknown>)[CLIENT_LINK_REQ_LINK_ID],
    ).toBe(LINK_ID);
    expect(storage.increment).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalled();
  });

  it("records null for a tampered token", async () => {
    const { mw } = setup(false);
    const req = fakeReq({
      originalUrl: `/p/${LINK_ID}.${"A".repeat(22)}/picks`,
    });
    await mw.use(req, fakeRes() as unknown as Response, jest.fn());
    expect(
      (req as unknown as Record<string, unknown>)[CLIENT_LINK_REQ_LINK_ID],
    ).toBeNull();
  });

  it("counts every /p request per IP in production, and 429s past the limit", async () => {
    const ok = setup(true);
    const next = jest.fn();
    await ok.mw.use(fakeReq(), fakeRes() as unknown as Response, next);
    expect(ok.storage.increment).toHaveBeenCalledWith(
      "client-link-ip:9.9.9.9",
      60_000,
      CLIENT_LINK_IP_LIMIT,
      60_000,
      "client-link-ip",
    );
    expect(next).toHaveBeenCalled();

    const blocked = setup(true, true);
    const res = fakeRes();
    const stopped = jest.fn();
    await blocked.mw.use(fakeReq(), res as unknown as Response, stopped);
    expect(stopped).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(429);
    expect(res.headers.get("Retry-After")).toBe("42");
  });
});
