// The /reset-password page: the invite page's look (page.js STYLES), no external fonts,
// scripts, images or trackers. It works without JavaScript: a plain form that POSTs back to
// /reset-password. The one inline script only reveals a "Show passwords" checkbox.
// The CSP allows exactly RESET_STYLES and RESET_SCRIPT by hash (reset.js), so both must be
// emitted byte for byte as they are here.
//
// The token appears only in the hidden form field, the app link and the language link (both
// GET only), always HTML-escaped; the password is never written back into the page.
// Any app can claim the onset:// scheme, so on Android the token goes in an intent: URL pinned
// to the app's package; elsewhere (iOS opens the https link itself) it is onset://. Pages
// without a token (done, invalid, locked) just open the app.

import { MIN_PASSWORD_LENGTH } from "./api.js";
import { COPY } from "./copy.js";
import { STYLES, escapeHtml } from "./page.js";

/** Opens the app wherever it starts; after a reset the next step is signing in. */
export const APP_HOME_LINK = "onset://";

/**
 * The app's own reset screen (ecc-mobile). With an Android package, an intent: URL that only
 * that package can receive (Chrome sends the visitor to Play if it is missing).
 */
export function appResetLink(token, androidPackage = null) {
  const path = `auth/reset-password?token=${encodeURIComponent(token)}`;
  return androidPackage
    ? `intent://${path}#Intent;scheme=onset;package=${encodeURIComponent(androidPackage)};end`
    : `onset://${path}`;
}

// Where each form error is shown: under its field, or above the fields for the whole form.
const ERROR_FIELD = {
  tooShort: "password",
  tooLong: "password",
  weak: "password",
  mismatch: "confirm",
  rateLimited: "form",
  failed: "form",
};

/**
 * @param {object} args
 *   lang: "ar" | "en"
 *   view: { state: "FORM", token, error?: keyof ERROR_FIELD }
 *       | { state: "APP_ONLY", token }   no form: the API cannot be called from here
 *       | { state: "INVALID" | "TOKEN_INVALID" | "TOKEN_EXPIRED" | "ACCOUNT_LOCKED" | "DONE" }
 *   switchHref: the other language's URL, or null for no language link
 *   androidPackage: set for Android visitors (appResetLink), else null
 */
export function renderResetPage({
  lang,
  view,
  switchHref,
  androidPackage = null,
}) {
  const t = COPY[lang];
  const r = t.reset;
  const isForm = view.state === "FORM";
  const [heading, text] = isForm ? [r.heading, r.intro] : r.states[view.state];
  const langLink = switchHref
    ? `\n<a class="lang" href="${escapeHtml(switchHref)}" lang="${t.switchLang}" hreflang="${t.switchLang}">${escapeHtml(t.switchLabel)}</a>`
    : "";
  const withToken = isForm || view.state === "APP_ONLY";
  const appLink = withToken
    ? appResetLink(view.token, androidPackage)
    : APP_HOME_LINK;
  const body = isForm
    ? formBody(t, view, lang, appLink)
    : `<a class="button primary" href="${escapeHtml(appLink)}">${escapeHtml(t.open)}</a>`;
  return `<!doctype html>
<html lang="${lang}" dir="${t.dir}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<meta name="color-scheme" content="light dark">
<title>${escapeHtml(r.pageTitle)}</title>
<style>${RESET_STYLES}</style>
</head>
<body>
<header>
<span class="brand" lang="en" dir="ltr">ON-SET</span>${langLink}
</header>
<main>
<h1>${escapeHtml(heading)}</h1>
<p class="intro">${escapeHtml(text)}</p>
${body}
</main>
${isForm ? `<script>${RESET_SCRIPT}</script>\n` : ""}</body>
</html>
`;
}

function formBody(t, view, lang, appLink) {
  const r = t.reset;
  const where = ERROR_FIELD[view.error] ?? null;
  const message = where ? escapeHtml(r.errors[view.error]) : "";
  const errorLine = (field) =>
    where === field
      ? [`<p id="${field}-error" class="error" role="alert">${message}</p>`]
      : [];
  const invalid = (field) => {
    const ids = field === "password" ? ["password-hint"] : [];
    if (where === field) ids.push(`${field}-error`);
    const described = ids.length ? ` aria-describedby="${ids.join(" ")}"` : "";
    return (where === field ? ' aria-invalid="true"' : "") + described;
  };
  return [
    `<a class="button" href="${escapeHtml(appLink)}">${escapeHtml(t.open)}</a>`,
    `<form class="panel" method="post" action="/reset-password?lang=${lang}" aria-label="${escapeHtml(r.formLabel)}">`,
    `<input type="hidden" name="token" value="${escapeHtml(view.token)}">`,
    ...errorLine("form"),
    `<div class="field">`,
    `<label for="password">${escapeHtml(r.password)}</label>`,
    `<input id="password" name="password" type="password" autocomplete="new-password" minlength="${MIN_PASSWORD_LENGTH}" required dir="auto"${invalid("password")}>`,
    `<p id="password-hint" class="note">${escapeHtml(r.hint)}</p>`,
    ...errorLine("password"),
    `</div>`,
    `<div class="field">`,
    `<label for="confirm">${escapeHtml(r.confirm)}</label>`,
    `<input id="confirm" name="confirm" type="password" autocomplete="new-password" minlength="${MIN_PASSWORD_LENGTH}" required dir="auto"${invalid("confirm")}>`,
    ...errorLine("confirm"),
    `</div>`,
    `<label class="show" hidden><input id="show" type="checkbox"> ${escapeHtml(r.show)}</label>`,
    `<button class="button primary" type="submit">${escapeHtml(r.submit)}</button>`,
    `</form>`,
  ].join("\n");
}

// "Show passwords": hidden until this runs, so a page without JS has only the two fields.
export const RESET_SCRIPT = `(function(){var s=document.getElementById("show");if(!s)return;s.parentNode.hidden=false;s.addEventListener("change",function(){var t=s.checked?"text":"password";document.getElementById("password").type=t;document.getElementById("confirm").type=t})})();`;

export const RESET_STYLES = `${STYLES}.panel{background:var(--surface);border:1px solid var(--line);border-radius:16px;padding:16px;display:flex;flex-direction:column;gap:16px;margin:0}
.field{display:flex;flex-direction:column;gap:6px}
.field label{font-weight:600}
.field input{width:100%;min-height:48px;padding:10px 12px;border-radius:12px;border:1px solid var(--control);background:var(--bg);color:var(--ink);font:inherit}
.field input[aria-invalid="true"]{border:2px solid var(--focus)}
.error{margin:0;font-size:.94rem;font-weight:600}
.show{display:flex;align-items:center;gap:8px;min-height:44px}
.show[hidden]{display:none}
.show input{width:20px;height:20px;margin:0;accent-color:var(--accent)}
input:focus-visible{outline:3px solid var(--focus);outline-offset:2px}
`;
