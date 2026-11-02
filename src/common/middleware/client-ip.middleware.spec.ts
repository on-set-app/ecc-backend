import type { NextFunction, Request, Response } from "express";

import type { AppConfigService } from "../../config/config.service";

import {
  CLIENT_IP_HEADER,
  ClientIpMiddleware,
  PROXY_SECRET_HEADER,
} from "./client-ip.middleware";

const SECRET = "s".repeat(40);

function config(sharedSecret: string | undefined): AppConfigService {
  return { proxy: { sharedSecret } } as unknown as AppConfigService;
}

// A request whose `ip` is a prototype getter, like Express's.
function makeReq(headers: Record<string, string>, socketIp = "172.70.1.1") {
  const proto = {
    get ip(): string {
      return socketIp;
    },
  };
  const req = Object.create(proto) as Request & { headers: typeof headers };
  req.headers = headers;
  return req;
}

function run(mw: ClientIpMiddleware, req: Request): void {
  const next = jest.fn() as unknown as NextFunction;
  mw.use(req, {} as Response, next);
  expect(next).toHaveBeenCalledTimes(1);
}

describe("ClientIpMiddleware", () => {
  it("trusts the Worker's client IP when the shared secret matches", () => {
    const req = makeReq({
      [PROXY_SECRET_HEADER]: SECRET,
      [CLIENT_IP_HEADER]: "41.33.12.7",
    });
    run(new ClientIpMiddleware(config(SECRET)), req);
    expect(req.ip).toBe("41.33.12.7");
  });

  it("accepts an IPv6 client address", () => {
    const req = makeReq({
      [PROXY_SECRET_HEADER]: SECRET,
      [CLIENT_IP_HEADER]: "2c0f:fc88::1",
    });
    run(new ClientIpMiddleware(config(SECRET)), req);
    expect(req.ip).toBe("2c0f:fc88::1");
  });

  it("ignores the header when the secret is wrong (a spoof)", () => {
    const req = makeReq({
      [PROXY_SECRET_HEADER]: "x".repeat(40),
      [CLIENT_IP_HEADER]: "1.2.3.4",
    });
    run(new ClientIpMiddleware(config(SECRET)), req);
    expect(req.ip).toBe("172.70.1.1");
  });

  it("ignores the header when the secret is missing", () => {
    const req = makeReq({ [CLIENT_IP_HEADER]: "1.2.3.4" });
    run(new ClientIpMiddleware(config(SECRET)), req);
    expect(req.ip).toBe("172.70.1.1");
  });

  it("never trusts the header when no secret is configured", () => {
    const req = makeReq({
      [PROXY_SECRET_HEADER]: "",
      [CLIENT_IP_HEADER]: "1.2.3.4",
    });
    run(new ClientIpMiddleware(config(undefined)), req);
    expect(req.ip).toBe("172.70.1.1");
  });

  it("ignores a client IP that is not an IP address", () => {
    const req = makeReq({
      [PROXY_SECRET_HEADER]: SECRET,
      [CLIENT_IP_HEADER]: "not-an-ip, 1.2.3.4",
    });
    run(new ClientIpMiddleware(config(SECRET)), req);
    expect(req.ip).toBe("172.70.1.1");
  });
});
