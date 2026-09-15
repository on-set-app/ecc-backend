import type { ArgumentsHost } from "@nestjs/common";

import { NotFoundError } from "../errors/app-error";

import { GlobalExceptionFilter } from "./global-exception.filter";

// =============================================================================
// GlobalExceptionFilter — envelope shape, and Q1.9 (QA F-22): a body over the
// parser limit is a 413, not a 500 with a stack trace in the error log.
// =============================================================================

function makeHost() {
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  const req = { requestId: "req-1" };
  const host = {
    switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
  } as unknown as ArgumentsHost;
  return { host, res };
}

describe("GlobalExceptionFilter", () => {
  it("maps an AppError to its status, code and a URN type", () => {
    const { host, res } = makeHost();
    new GlobalExceptionFilter().catch(
      new NotFoundError("Thread not found"),
      host,
    );
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        code: "NOT_FOUND",
        status: 404,
        type: "urn:onset:error:NOT_FOUND",
        requestId: "req-1",
      }),
    );
  });

  it('maps a raw-body "entity too large" error to 413 without logging an error', () => {
    const { host, res } = makeHost();
    const filter = new GlobalExceptionFilter();
    const errorSpy = jest.spyOn(
      (filter as unknown as { logger: { error: jest.Mock } }).logger,
      "error",
    );
    const tooLarge = Object.assign(new Error("request entity too large"), {
      status: 413,
      statusCode: 413,
      expose: true,
      type: "entity.too.large",
    });
    filter.catch(tooLarge, host);
    expect(res.status).toHaveBeenCalledWith(413);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        code: "HTTP_413",
        status: 413,
        title: "Payload too large",
      }),
    );
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("still answers 500 for an unknown error", () => {
    const { host, res } = makeHost();
    new GlobalExceptionFilter().catch(new Error("boom"), host);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: "INTERNAL_ERROR" }),
    );
  });
});
