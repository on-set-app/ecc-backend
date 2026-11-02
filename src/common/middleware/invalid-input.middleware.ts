import { Injectable, type NestMiddleware } from "@nestjs/common";
import type { NextFunction, Request, Response } from "express";

import { ValidationError } from "../errors/app-error";

const NUL = "\u0000";

/**
 * True when any string (or object key) inside `value` carries a NUL byte.
 * Iterative, so a deeply nested body cannot blow the stack.
 */
export function containsNulByte(value: unknown): boolean {
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const current = stack.pop();
    if (typeof current === "string") {
      if (current.includes(NUL)) return true;
    } else if (Array.isArray(current)) {
      stack.push(...current);
    } else if (current !== null && typeof current === "object") {
      for (const [key, inner] of Object.entries(current)) {
        if (key.includes(NUL)) return true;
        stack.push(inner);
      }
    }
  }
  return false;
}

function decodedPathHasNul(path: string): boolean {
  try {
    return decodeURIComponent(path).includes(NUL);
  } catch {
    // A malformed escape (`%E0%A4%A`) cannot be a valid id either.
    return true;
  }
}

/**
 * QA 2026-11-02: Postgres refuses a NUL byte in a text value, so an id like
 * `/public/talents/%00` — or a NUL anywhere in a query or JSON body — became
 * a driver error and a 500 (unauthenticated, so a free way to flood the
 * error log). Every request is screened once here and answered 400 instead.
 */
@Injectable()
export class InvalidInputMiddleware implements NestMiddleware {
  use(req: Request, _res: Response, next: NextFunction): void {
    // originalUrl, not path: mounted on "*", Express hands the middleware a
    // path relative to the mount point ("/").
    const rawPath = (req.originalUrl ?? req.url ?? "").split("?")[0];
    if (
      decodedPathHasNul(rawPath) ||
      containsNulByte(req.query) ||
      containsNulByte(req.body)
    ) {
      throw new ValidationError(
        "Request validation failed",
        "The request contains an invalid character",
      );
    }
    next();
  }
}
