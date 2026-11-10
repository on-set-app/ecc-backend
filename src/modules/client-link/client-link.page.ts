import {
  CLIENT_LINK_COMMENT_MAX,
  CLIENT_LINK_REVIEWER_NAME_MAX,
} from "@shared";

import {
  CLIENT_LINK_FALLBACK_TIMEZONE,
  CLIENT_LINK_PIN_DIGITS,
} from "./client-link.constants";
import { isSafeMediaUrl } from "./client-link.eligibility";
import {
  FRAME_MARK_SVG,
  PAGE_SCRIPT,
  PAGE_STYLE,
  STAR_SVG,
} from "./client-link.page-assets";
import {
  copyFor,
  fill,
  type PageCopy,
  type PageLang,
} from "./client-link.page-copy";

// =============================================================================
// Client page renderer — pure functions, string in, string out (R-19).
// -----------------------------------------------------------------------------
// THE RULE: every interpolated value goes through esc(), names, comments,
// titles, notes, URLs and copy alike. No value is ever written into the
// <script> or <style> (both static, nonce'd). Media URLs are additionally
// checked to be http(s) before they are emitted.
// =============================================================================

export interface PageContext {
  readonly lang: PageLang;
  /** Per-response CSP nonce. */
  readonly nonce: string;
  /** `/p/<token>`: the base of every same-origin link and form on the page. */
  readonly basePath: string;
}

export interface PublicTape {
  readonly videoUrl: string;
  readonly posterUrl: string | null;
}

export interface PublicEntry {
  /** Opaque ClientLinkEntry id: the only id the page carries. */
  readonly entryId: string;
  readonly name: string;
  readonly age: number | null;
  readonly location: string;
  readonly heightCm: number | null;
  readonly photoUrls: readonly string[];
  readonly tapes: readonly PublicTape[];
  readonly notes: readonly string[];
  /** Prefilled from the latest submission, so a revisit can revise it. */
  readonly favourite: boolean;
  readonly comment: string;
}

export interface LinkHeader {
  readonly company: string;
  readonly project: string;
  readonly role: string;
  readonly expiresAt: Date;
}

export interface SharePageModel extends LinkHeader {
  readonly includeTapes: boolean;
  readonly entries: readonly PublicEntry[];
  readonly reviewerName: string;
  /** Just sent through the no-JS form path. */
  readonly sent: boolean;
  /** False once the link took CLIENT_LINK_MAX_SUBMISSIONS: no send bar. */
  readonly acceptsPicks: boolean;
}

export type PinPageState =
  | { readonly kind: "ask" }
  | { readonly kind: "wrong"; readonly triesLeft: number }
  | { readonly kind: "locked"; readonly until: Date };

export interface PinPageModel extends LinkHeader {
  readonly state: PinPageState;
}

export type MessageKind =
  | "notFound"
  | "rateLimited"
  | "error"
  | "badPicks"
  | "picksFull";

const ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
  "`": "&#96;",
};

/** HTML-escape for text and (quoted) attribute values. */
export function esc(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  return String(value).replace(/[&<>"'`]/g, (ch) => ESCAPES[ch] ?? ch);
}

function numberFor(lang: PageLang, n: number): string {
  return new Intl.NumberFormat(lang === "ar" ? "ar-EG" : "en").format(n);
}

function dateFor(lang: PageLang, d: Date, withTime: boolean): string {
  return new Intl.DateTimeFormat(lang === "ar" ? "ar-EG" : "en-GB", {
    timeZone: CLIENT_LINK_FALLBACK_TIMEZONE,
    weekday: "short",
    day: "numeric",
    month: "short",
    ...(withTime ? { hour: "numeric", minute: "2-digit" } : {}),
  }).format(d);
}

/** A date the page script re-renders in the viewer's own time zone. */
function localTime(lang: PageLang, d: Date, withTime: boolean): string {
  return `<time datetime="${esc(d.toISOString())}" data-local="${withTime ? "time" : "date"}">${esc(dateFor(lang, d, withTime))}</time>`;
}

function withLang(path: string, lang: PageLang, extra = ""): string {
  return `${path}?lang=${lang}${extra}`;
}

function layout(
  ctx: PageContext,
  title: string,
  main: string,
  opts: { readonly narrow?: boolean; readonly after?: string } = {},
): string {
  const copy = copyFor(ctx.lang);
  const dir = ctx.lang === "ar" ? "rtl" : "ltr";
  const other = copy.otherLanguage as PageLang;
  return [
    "<!doctype html>",
    `<html lang="${ctx.lang}" dir="${dir}">`,
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">',
    '<meta name="robots" content="noindex, nofollow">',
    '<meta name="referrer" content="no-referrer">',
    '<meta name="color-scheme" content="light dark">',
    '<meta name="format-detection" content="telephone=no">',
    `<title>${esc(title)}</title>`,
    `<style nonce="${esc(ctx.nonce)}">${PAGE_STYLE}</style>`,
    "</head>",
    "<body>",
    `<main class="page${opts.narrow ? " narrow" : ""}">`,
    main,
    `<p class="powered"><span>${esc(copy.poweredBy)}</span>${FRAME_MARK_SVG}<span>ON-SET</span></p>`,
    `<a class="lang" href="${esc(withLang(ctx.basePath, other))}" hreflang="${other}" lang="${other}">${esc(copy.otherLanguageName)}</a>`,
    "</main>",
    opts.after ?? "",
    `<script nonce="${esc(ctx.nonce)}">${PAGE_SCRIPT}</script>`,
    "</body>",
    "</html>",
  ].join("\n");
}

function header(ctx: PageContext, h: LinkHeader): string {
  const copy = copyFor(ctx.lang);
  return [
    '<header class="head">',
    `<div class="mark">${FRAME_MARK_SVG}</div>`,
    '<div class="head-text">',
    `<h1 class="company" dir="auto">${esc(h.company)}</h1>`,
    `<p class="sub"><span dir="auto">${esc(h.project)}</span> · <span dir="auto">${esc(h.role)}</span></p>`,
    `<p class="foot-note">${fillHtml(copy.expiresOn, { date: localTime(ctx.lang, h.expiresAt, false) })}</p>`,
    "</div>",
    "</header>",
  ].join("");
}

/**
 * fill() for templates whose tokens are ALREADY-ESCAPED HTML fragments: the
 * template text itself is escaped, the fragments are inserted as they are.
 */
function fillHtml(
  template: string,
  htmlTokens: Readonly<Record<string, string>>,
): string {
  return template
    .split(/(\{\w+\})/g)
    .map((part) => {
      const m = /^\{(\w+)\}$/.exec(part);
      return m ? (htmlTokens[m[1]] ?? "") : esc(part);
    })
    .join("");
}

function metaLine(ctx: PageContext, copy: PageCopy, e: PublicEntry): string {
  const parts: string[] = [];
  if (e.age !== null) {
    parts.push(fill(copy.years, { count: numberFor(ctx.lang, e.age) }));
  }
  if (e.location) parts.push(e.location);
  if (e.heightCm !== null) {
    parts.push(fill(copy.cm, { count: numberFor(ctx.lang, e.heightCm) }));
  }
  return parts.map((p) => `<span dir="auto">${esc(p)}</span>`).join(" · ");
}

function photosBlock(ctx: PageContext, copy: PageCopy, e: PublicEntry): string {
  const urls = e.photoUrls.filter(isSafeMediaUrl);
  if (urls.length === 0) return "";
  const imgs = urls.map(
    (url, i) =>
      `<img src="${esc(url)}" alt="${esc(fill(copy.photoAlt, { name: e.name, count: numberFor(ctx.lang, i + 1) }))}" width="400" height="500" loading="${i === 0 ? "eager" : "lazy"}" decoding="async">`,
  );
  return `<div class="photos">${imgs.join("")}</div>`;
}

function tapesBlock(
  ctx: PageContext,
  copy: PageCopy,
  model: SharePageModel,
  e: PublicEntry,
): string {
  if (!model.includeTapes) return "";
  const tapes = e.tapes.filter((t) => isSafeMediaUrl(t.videoUrl));
  if (tapes.length === 0) return `<p class="muted">${esc(copy.noTape)}</p>`;
  return tapes
    .map((t, i) => {
      const label = fill(copy.tapeLabel, { count: numberFor(ctx.lang, i + 1) });
      const poster =
        t.posterUrl && isSafeMediaUrl(t.posterUrl)
          ? ` poster="${esc(t.posterUrl)}"`
          : "";
      return `<div class="tape"><span class="label">${esc(label)}</span><video controls playsinline preload="none"${poster} src="${esc(t.videoUrl)}" aria-label="${esc(`${label} · ${e.name}`)}"></video></div>`;
    })
    .join("");
}

function notesBlock(copy: PageCopy, company: string, e: PublicEntry): string {
  if (e.notes.length === 0) return "";
  const paragraphs = e.notes.map((n) => `<p dir="auto">${esc(n)}</p>`).join("");
  return `<section class="notes"><h3>${esc(fill(copy.notesHeading, { company }))}</h3>${paragraphs}</section>`;
}

function entryCard(
  ctx: PageContext,
  model: SharePageModel,
  e: PublicEntry,
): string {
  const copy = copyFor(ctx.lang);
  const id = esc(e.entryId);
  const nameId = `n-${id}`;
  return [
    `<article class="card" data-entry="${id}" aria-labelledby="${nameId}">`,
    photosBlock(ctx, copy, e),
    '<div class="body">',
    `<h2 class="name" id="${nameId}" dir="auto">${esc(e.name)}</h2>`,
    `<p class="meta">${metaLine(ctx, copy, e)}</p>`,
    tapesBlock(ctx, copy, model, e),
    notesBlock(copy, model.company, e),
    `<label class="fav"><input type="checkbox" name="fav-${id}" value="1"${e.favourite ? " checked" : ""}>${STAR_SVG}<span>${esc(copy.favourite)}</span><span class="sr"> · ${esc(e.name)}</span></label>`,
    `<label class="field"><span>${esc(fill(copy.commentLabel, { company: model.company }))}</span>`,
    `<textarea name="comment-${id}" maxlength="${CLIENT_LINK_COMMENT_MAX}" rows="2" dir="auto" placeholder="${esc(copy.optional)}">${esc(e.comment)}</textarea></label>`,
    "</div>",
    "</article>",
  ].join("");
}

export function renderSharePage(
  ctx: PageContext,
  model: SharePageModel,
): string {
  const copy = copyFor(ctx.lang);
  const company = model.company;
  const bannerText = !model.acceptsPicks
    ? copy.picksFullBanner
    : model.sent
      ? copy.sentBanner
      : null;
  const banner = bannerText
    ? `<p class="banner" role="status">${esc(fill(bannerText, { company }))}</p>`
    : "";
  if (model.entries.length === 0) {
    return layout(
      ctx,
      fill(copy.pageTitle, { company }),
      `${header(ctx, model)}${banner}<p class="muted">${esc(copy.nobody)}</p>`,
      { narrow: true },
    );
  }
  const cards = model.entries.map((e) => entryCard(ctx, model, e)).join("");
  const action = withLang(`${ctx.basePath}/picks`, ctx.lang);
  const form = [
    `<form id="picks" method="post" action="${esc(action)}"`,
    ` data-sending="${esc(copy.sending)}"`,
    ` data-sent="${esc(fill(copy.sentStatus, { company }))}"`,
    ` data-failed="${esc(copy.sendFailed)}"`,
    ` data-full="${esc(copy.picksFullTitle)}">`,
    header(ctx, model),
    banner,
    `<p class="how">${esc(copy.how)}</p>`,
    `<div class="cards">${cards}</div>`,
    model.acceptsPicks ? sendBar(copy, model) : "",
    "</form>",
  ].join("");
  return layout(ctx, fill(copy.pageTitle, { company }), form);
}

function sendBar(copy: PageCopy, model: SharePageModel): string {
  return [
    '<div class="bar"><div class="bar-inner">',
    `<label class="field"><span>${esc(copy.reviewerLabel)}</span>`,
    `<input type="text" name="reviewerName" maxlength="${CLIENT_LINK_REVIEWER_NAME_MAX}" autocomplete="name" dir="auto" placeholder="${esc(copy.optional)}" value="${esc(model.reviewerName)}"></label>`,
    `<button class="btn" id="send" type="submit">${esc(copy.send)}</button>`,
    '<p class="status" id="status" role="status" aria-live="polite"></p>',
    "</div></div>",
  ].join("");
}

export function renderPinPage(ctx: PageContext, model: PinPageModel): string {
  const copy = copyFor(ctx.lang);
  const { state } = model;
  let message = "";
  if (state.kind === "wrong") {
    const text =
      state.triesLeft === 1
        ? copy.pinWrongOne
        : fill(copy.pinWrong, { count: numberFor(ctx.lang, state.triesLeft) });
    message = `<p class="error" role="alert">${esc(text)}</p>`;
  } else if (state.kind === "locked") {
    message = `<p class="error" role="alert">${fillHtml(copy.pinLocked, { time: localTime(ctx.lang, state.until, true) })}</p>`;
  }
  const form =
    state.kind === "locked"
      ? ""
      : [
          `<form class="pin" method="post" action="${esc(withLang(`${ctx.basePath}/pin`, ctx.lang))}">`,
          `<label class="field" for="pin"><span>${esc(fill(copy.pinLabel, { company: model.company }))}</span></label>`,
          `<input id="pin" name="pin" type="text" inputmode="numeric" pattern="[0-9]{${CLIENT_LINK_PIN_DIGITS}}" maxlength="${CLIENT_LINK_PIN_DIGITS}" autocomplete="one-time-code" required autofocus>`,
          `<p class="foot-note">${esc(copy.pinHint)}</p>`,
          `<button class="btn" type="submit">${esc(copy.pinSubmit)}</button>`,
          "</form>",
        ].join("");
  return layout(
    ctx,
    fill(copy.pageTitle, { company: model.company }),
    `${header(ctx, model)}${message}${form}`,
    { narrow: true },
  );
}

function statePage(
  ctx: PageContext,
  title: string,
  body: string,
  back?: string,
): string {
  const link = back
    ? `<p><a href="${esc(withLang(ctx.basePath, ctx.lang))}">${esc(back)}</a></p>`
    : "";
  return layout(
    ctx,
    title,
    `<section class="state"><div class="mark">${FRAME_MARK_SVG}</div><h1>${esc(title)}</h1><p>${esc(body)}</p>${link}</section>`,
    { narrow: true },
  );
}

/** Valid signature, but off or expired: names the company, never talent. */
export function renderExpiredPage(ctx: PageContext, company: string): string {
  const copy = copyFor(ctx.lang);
  return statePage(ctx, copy.expiredTitle, fill(copy.expiredBody, { company }));
}

/** Generic pages: no producer, no link details. */
export function renderMessagePage(ctx: PageContext, kind: MessageKind): string {
  const copy = copyFor(ctx.lang);
  switch (kind) {
    case "notFound":
      return statePage(ctx, copy.notFoundTitle, copy.notFoundBody);
    case "rateLimited":
      return statePage(ctx, copy.rateLimitedTitle, copy.rateLimitedBody);
    case "badPicks":
      return statePage(
        ctx,
        copy.badPicksTitle,
        copy.badPicksBody,
        copy.backToShortlist,
      );
    case "picksFull":
      return statePage(ctx, copy.picksFullTitle, copy.picksFullBody);
    case "error":
      return statePage(ctx, copy.errorTitle, copy.errorBody);
  }
}
