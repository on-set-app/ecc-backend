import {
  ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  Logger,
} from "@nestjs/common";
import { ErrorCodes } from "@shared";
import { Prisma } from "@prisma/client";
import type { Request, Response } from "express";
import { ZodError } from "zod";

import { sendClientLinkError } from "../../modules/client-link/client-link.error-response";
import { isClientLinkUrl } from "../../modules/client-link/client-link.http";
import { AppError } from "../errors/app-error";

export interface ErrorEnvelope {
  type: string;
  code: string;
  status: number;
  title: string;
  detail?: string;
  params?: Record<string, unknown>;
  // Talent referral program: REFERRAL_CODE_INVALID repeats its params here,
  // the name docs/referral/CONTRACT.md uses. Absent on every other error.
  details?: Record<string, unknown>;
  requestId: string;
  timestamp: string;
}

function hasDetails(
  exception: AppError,
): exception is AppError & { details: Record<string, unknown> } {
  const details = (exception as { details?: unknown }).details;
  return typeof details === "object" && details !== null;
}

// RFC 7807 `type` is an identifier, not a link. A URN keeps it stable and
// off a domain we do not own (QA V-03 / A-07).
const ERROR_BASE_URL = "urn:onset:error:";

/**
 * Q1.9 (QA F-22): body-parser / raw-body errors (`request entity too large`,
 * unsupported encoding) are http-errors instances, not HttpExceptions, so
 * they fell through to a 500 with a stack trace — a free way to flood the
 * error log from an unauthenticated route.
 */
function httpErrorStatus(exception: unknown): number | null {
  if (typeof exception !== "object" || exception === null) return null;
  const e = exception as {
    status?: unknown;
    statusCode?: unknown;
    expose?: unknown;
  };
  const status = typeof e.status === "number" ? e.status : e.statusCode;
  if (typeof status !== "number" || status < 400 || status > 499) return null;
  return e.expose === true ? status : null;
}

/**
 * UX phase B8: a RATE_LIMITED raised by a service (the stored per-account
 * limits, common/rate-limit) carries the same Retry-After header the API
 * limiter sets itself. A header already set (the limiter's) is kept.
 */
function setRetryAfter(res: Response, envelope: ErrorEnvelope): void {
  if (envelope.code !== ErrorCodes.RATE_LIMITED) return;
  const seconds = envelope.params?.retryAfterSeconds;
  if (typeof seconds !== "number" || res.getHeader("Retry-After")) return;
  res.header("Retry-After", String(seconds));
  // As ApiThrottlerGuard: a 429 must never be cached by a proxy.
  res.header("Cache-Control", "no-store");
}

@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(GlobalExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();

    const envelope = this.toEnvelope(exception, req);
    this.logIfNeeded(exception, envelope);
    // ON-SET 2 (R-19): failures on the public client page that never reach
    // its controller (a malformed JSON body, an unmatched /p path) still
    // answer as the page does, not with this API envelope.
    if (isClientLinkUrl(req.originalUrl ?? req.url)) {
      sendClientLinkError(req, res, envelope.status);
      return;
    }
    setRetryAfter(res, envelope);
    res.status(envelope.status).json(envelope);
  }

  private toEnvelope(exception: unknown, req: Request): ErrorEnvelope {
    const requestId = req.requestId ?? "unknown";
    const timestamp = new Date().toISOString();

    if (exception instanceof AppError) {
      return {
        type: `${ERROR_BASE_URL}${exception.code}`,
        code: exception.code,
        status: exception.status,
        title: exception.title,
        detail: exception.message,
        params: Object.keys(exception.params).length
          ? exception.params
          : undefined,
        ...(hasDetails(exception) ? { details: exception.details } : {}),
        requestId,
        timestamp,
      };
    }

    if (exception instanceof ZodError) {
      return {
        type: `${ERROR_BASE_URL}${ErrorCodes.VALIDATION_FAILED}`,
        code: ErrorCodes.VALIDATION_FAILED,
        status: 400,
        title: "Request validation failed",
        detail: exception.issues[0]?.message,
        params: { issues: exception.issues },
        requestId,
        timestamp,
      };
    }

    if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      return this.mapPrismaError(exception, requestId, timestamp);
    }

    const httpErrorCode = httpErrorStatus(exception);
    if (httpErrorCode !== null) {
      return {
        type: `${ERROR_BASE_URL}HTTP_${httpErrorCode}`,
        code: `HTTP_${httpErrorCode}`,
        status: httpErrorCode,
        title:
          httpErrorCode === 413
            ? "Payload too large"
            : (exception as Error).message,
        requestId,
        timestamp,
      };
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const body = exception.getResponse();
      const title =
        typeof body === "string"
          ? body
          : ((body as { message?: string }).message ?? exception.message);
      return {
        type: `${ERROR_BASE_URL}HTTP_${status}`,
        code: `HTTP_${status}`,
        status,
        title,
        requestId,
        timestamp,
      };
    }

    return {
      type: `${ERROR_BASE_URL}${ErrorCodes.INTERNAL_ERROR}`,
      code: ErrorCodes.INTERNAL_ERROR,
      status: 500,
      title: "Internal server error",
      requestId,
      timestamp,
    };
  }

  private mapPrismaError(
    exception: Prisma.PrismaClientKnownRequestError,
    requestId: string,
    timestamp: string,
  ): ErrorEnvelope {
    switch (exception.code) {
      case "P2002":
        return {
          type: `${ERROR_BASE_URL}${ErrorCodes.CONFLICT}`,
          code: ErrorCodes.CONFLICT,
          status: 409,
          title: "Unique constraint violation",
          params: { target: exception.meta?.target },
          requestId,
          timestamp,
        };
      case "P2025":
        return {
          type: `${ERROR_BASE_URL}${ErrorCodes.NOT_FOUND}`,
          code: ErrorCodes.NOT_FOUND,
          status: 404,
          title: "Resource not found",
          requestId,
          timestamp,
        };
      default:
        return {
          type: `${ERROR_BASE_URL}${ErrorCodes.INTERNAL_ERROR}`,
          code: ErrorCodes.INTERNAL_ERROR,
          status: 500,
          title: "Database error",
          params: { prismaCode: exception.code },
          requestId,
          timestamp,
        };
    }
  }

  private logIfNeeded(exception: unknown, envelope: ErrorEnvelope): void {
    if (envelope.status >= 500) {
      this.logger.error(
        `[${envelope.requestId}] ${envelope.code}: ${envelope.title}`,
        exception instanceof Error ? exception.stack : String(exception),
      );
      return;
    }
    if (envelope.status >= 400) {
      this.logger.debug(
        `[${envelope.requestId}] ${envelope.code}: ${envelope.title}`,
      );
    }
  }
}
