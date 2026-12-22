// The retired /reset-password page (reset.js): the invite page's look (page.js STYLES), no
// external fonts, scripts, images or trackers, and no form. The CSP allows exactly
// RESET_STYLES by hash (reset.js), so it must be emitted byte for byte as it is here.

import { COPY } from "./copy.js";
import { STYLES, escapeHtml } from "./page.js";

/** Opens the app wherever it starts; the reset itself begins on its sign-in screen. */
export const APP_HOME_LINK = "onset://";

export const RESET_STYLES = STYLES;

/**
 * @param {object} args
 *   lang: "ar" | "en"
 *   switchHref: the other language's URL
 */
export function renderResetPage({ lang, switchHref }) {
  const t = COPY[lang];
  const r = t.reset;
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
<span class="brand" lang="en" dir="ltr">ON-SET</span>
<a class="lang" href="${escapeHtml(switchHref)}" lang="${t.switchLang}" hreflang="${t.switchLang}">${escapeHtml(t.switchLabel)}</a>
</header>
<main>
<h1>${escapeHtml(r.heading)}</h1>
<p class="intro">${escapeHtml(r.text)}</p>
<a class="button primary" href="${APP_HOME_LINK}">${escapeHtml(t.open)}</a>
</main>
</body>
</html>
`;
}
