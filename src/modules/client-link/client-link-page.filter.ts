import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  Logger,
} from "@nestjs/common";
import type { Request, Response } from "express";

import { AppError } from "../../common/errors/app-error";

import {
  clientLinkErrorStatus,
  sendClientLinkError,
} from "./client-link.error-response";

const HTTP_INTERNAL = 500;

// =============================================================================
// ClientLinkPageFilter — errors on /p render as pages, never as API envelopes.
// -----------------------------------------------------------------------------
// The client is a person in a browser, not the app: a throttled request gets
// "Too many requests", a bad picks post gets a page with a way back. The page
// script (Accept: application/json) gets a minimal { code } instead.
// =============================================================================
@Catch()
export class ClientLinkPageFilter implements ExceptionFilter {
  private readonly logger = new Logger(ClientLinkPageFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const status = clientLinkErrorStatus(exception);
    if (status >= HTTP_INTERNAL) {
      this.logger.error(
        `Client page failed: ${exception instanceof Error ? exception.message : String(exception)}`,
        exception instanceof Error ? exception.stack : undefined,
      );
    }
    const code = exception instanceof AppError ? exception.code : null;
    sendClientLinkError(
      http.getRequest<Request>(),
      http.getResponse<Response>(),
      status,
      code,
    );
  }
}
