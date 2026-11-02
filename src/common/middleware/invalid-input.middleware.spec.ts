import type { NextFunction, Request, Response } from "express";

import { ValidationError } from "../errors/app-error";

import {
  InvalidInputMiddleware,
  containsNulByte,
} from "./invalid-input.middleware";

// QA 2026-11-02: `/public/talents/%00` (and every other id route) answered
// 500 — Postgres refuses a NUL byte in text, and the driver error fell
// through the filter. Requests carrying one are refused up front with 400.
function run(req: Partial<Request>): unknown {
  const next = jest.fn() as unknown as NextFunction;
  try {
    new InvalidInputMiddleware().use(
      { originalUrl: "/", query: {}, body: undefined, ...req } as Request,
      {} as Response,
      next,
    );
  } catch (err) {
    return err;
  }
  return (next as unknown as jest.Mock).mock.calls.length === 1
    ? "next"
    : "stuck";
}

describe("InvalidInputMiddleware", () => {
  it("passes an ordinary request through", () => {
    expect(
      run({
        originalUrl: "/v1/public/talents/ckabc?q=%D8%B3",
        query: { q: "سلمى" },
        body: { title: "Hello", tags: ["a"] },
      }),
    ).toBe("next");
  });

  it.each([
    [
      "an encoded NUL in the path",
      { originalUrl: "/v1/public/talents/%00?x=1" },
    ],
    ["a malformed escape in the path", { originalUrl: "/v1/talents/%E0%A4%A" }],
    ["a NUL in a query value", { query: { cursor: "a\u0000b" } }],
    ["a NUL deep in a JSON body", { body: { roles: [{ title: "x\u0000" }] } }],
    ["a NUL in a body key", { body: { "a\u0000": 1 } }],
  ])("refuses %s with 400", (_label, req) => {
    expect(run(req as Partial<Request>)).toBeInstanceOf(ValidationError);
  });

  it("detects NUL in nested values only up to a sane depth", () => {
    let deep: unknown = "x\u0000";
    for (let i = 0; i < 200; i++) deep = [deep];
    expect(containsNulByte(deep)).toBe(true);
  });
});
