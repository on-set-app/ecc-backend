import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseFilters,
  VERSION_NEUTRAL,
} from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import type { Request, Response } from "express";

import { Public } from "../../common/decorators/public.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";
import { ValidationError } from "../../common/errors/app-error";

import {
  ClientLinkPublicService,
  type CookieReader,
  type GateOutcome,
} from "./client-link-public.service";
import { ClientLinkPageFilter } from "./client-link-page.filter";
import {
  CLIENT_LINK_PAGE_LIMIT,
  CLIENT_LINK_PAGE_TTL_MS,
  CLIENT_LINK_PICKS_LIMIT,
  CLIENT_LINK_PICKS_TTL_MS,
  CLIENT_LINK_PIN_COOKIE_PATH,
  CLIENT_LINK_PIN_POST_LIMIT,
  CLIENT_LINK_PIN_POST_TTL_MS,
  CLIENT_LINK_PUBLIC_PATH,
} from "./client-link.constants";
import {
  basePathFor,
  buildPageCsp,
  clientLinkTracker,
  newNonce,
  parseCookies,
  pinCookieName,
  wantsJson,
} from "./client-link.http";
import {
  renderExpiredPage,
  renderMessagePage,
  renderPinPage,
  renderSharePage,
  type PageContext,
} from "./client-link.page";
import { resolvePageLang, type PageLang } from "./client-link.page-copy";
import { ClientLinkSigner } from "./client-link.signer";

const HTTP_OK = 200;
const HTTP_SEE_OTHER = 303;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_GONE = 410;

function cookieReader(req: Request): CookieReader {
  const cookies = parseCookies(req.headers.cookie);
  return (linkId) => cookies.get(pinCookieName(linkId));
}

function isFormOrJson(req: Request): boolean {
  return Boolean(
    req.is(["application/json", "application/x-www-form-urlencoded"]),
  );
}

// =============================================================================
// ClientLinkPublicController — the client presentation page (R-19).
// -----------------------------------------------------------------------------
//   GET  /p/:token          HTML: the shortlist, the PIN page, or a state page
//   POST /p/:token/pin      form { pin } → 303 to the page with the PIN cookie
//   POST /p/:token/picks    JSON (page script) or form (no script)
// Version-neutral and public: no account, no /v1. Every response carries the
// /p security headers (ClientLinkModule middleware); HTML replaces the CSP
// with a per-response nonce. Rate limits are per IP + link through the app's
// throttler (production only, like every other @Throttle in the app).
// =============================================================================
@RoleScope("PUBLIC")
@Public()
@UseFilters(ClientLinkPageFilter)
@Controller({ path: CLIENT_LINK_PUBLIC_PATH, version: VERSION_NEUTRAL })
export class ClientLinkPublicController {
  constructor(
    private readonly pages: ClientLinkPublicService,
    private readonly signer: ClientLinkSigner,
  ) {}

  @Get(":token")
  @Throttle({
    default: {
      limit: CLIENT_LINK_PAGE_LIMIT,
      ttl: CLIENT_LINK_PAGE_TTL_MS,
      getTracker: clientLinkTracker,
    },
  })
  async page(
    @Param("token") token: string,
    @Query("sent") sent: unknown,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const ctx = this.context(req, token);
    const outcome = await this.pages.page(
      token,
      cookieReader(req),
      sent === "1",
    );
    switch (outcome.kind) {
      case "share":
        this.html(
          res,
          HTTP_OK,
          ctx,
          renderSharePage(ctx, outcome.model),
          outcome.mediaOrigins,
        );
        return;
      case "pin":
        this.html(res, HTTP_OK, ctx, renderPinPage(ctx, outcome.model));
        return;
      default:
        this.gate(res, ctx, outcome);
    }
  }

  @Post(":token/pin")
  @Throttle({
    default: {
      limit: CLIENT_LINK_PIN_POST_LIMIT,
      ttl: CLIENT_LINK_PIN_POST_TTL_MS,
      getTracker: clientLinkTracker,
    },
  })
  async pin(
    @Param("token") token: string,
    @Body() body: unknown,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const ctx = this.context(req, token);
    const typed =
      typeof body === "object" && body !== null
        ? (body as Record<string, unknown>).pin
        : undefined;
    const outcome = await this.pages.submitPin(token, typed);
    switch (outcome.kind) {
      case "open":
        if (outcome.cookie) {
          res.cookie(outcome.cookie.name, outcome.cookie.value, {
            httpOnly: true,
            secure: this.signer.secureCookies,
            sameSite: "lax",
            path: CLIENT_LINK_PIN_COOKIE_PATH,
            maxAge: outcome.cookie.maxAgeMs,
          });
        }
        res.redirect(HTTP_SEE_OTHER, this.pageUrl(ctx));
        return;
      case "retry":
        this.html(res, HTTP_OK, ctx, renderPinPage(ctx, outcome.model));
        return;
      default:
        this.gate(res, ctx, outcome);
    }
  }

  @Post(":token/picks")
  @Throttle({
    default: {
      limit: CLIENT_LINK_PICKS_LIMIT,
      ttl: CLIENT_LINK_PICKS_TTL_MS,
      getTracker: clientLinkTracker,
    },
  })
  async picks(
    @Param("token") token: string,
    @Body() body: unknown,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    if (!isFormOrJson(req)) {
      throw new ValidationError("Unsupported body", "Send JSON or a form.");
    }
    const ctx = this.context(req, token);
    const json = wantsJson(req);
    const outcome = await this.pages.submitPicks(
      token,
      cookieReader(req),
      body,
      Boolean(req.is("application/json")),
    );
    if (outcome.kind === "sent") {
      if (json) {
        res
          .status(HTTP_OK)
          .json({ ok: true, submittedAt: outcome.submittedAt.toISOString() });
      } else {
        res.redirect(HTTP_SEE_OTHER, this.pageUrl(ctx, "&sent=1"));
      }
      return;
    }
    if (json) {
      const status =
        outcome.kind === "needsPin"
          ? HTTP_FORBIDDEN
          : outcome.kind === "expired"
            ? HTTP_GONE
            : HTTP_NOT_FOUND;
      res.status(status).json({ code: outcome.kind });
      return;
    }
    if (outcome.kind === "needsPin") {
      res.redirect(HTTP_SEE_OTHER, this.pageUrl(ctx));
      return;
    }
    this.gate(res, ctx, outcome);
  }

  // --- helpers -------------------------------------------------------------

  private context(
    req: Request,
    token: string,
  ): PageContext & { lang: PageLang } {
    return {
      lang: resolvePageLang(req.query.lang, req.headers["accept-language"]),
      nonce: newNonce(),
      basePath: basePathFor(token),
    };
  }

  private pageUrl(ctx: PageContext, extra = ""): string {
    return `${ctx.basePath}?lang=${ctx.lang}${extra}`;
  }

  private gate(res: Response, ctx: PageContext, outcome: GateOutcome): void {
    if (outcome.kind === "expired") {
      this.html(res, HTTP_GONE, ctx, renderExpiredPage(ctx, outcome.company));
      return;
    }
    this.html(res, HTTP_NOT_FOUND, ctx, renderMessagePage(ctx, "notFound"));
  }

  private html(
    res: Response,
    status: number,
    ctx: PageContext,
    body: string,
    mediaOrigins: readonly string[] = [],
  ): void {
    res
      .status(status)
      .setHeader(
        "Content-Security-Policy",
        buildPageCsp(ctx.nonce, mediaOrigins),
      )
      .type("html")
      .send(body);
  }
}
