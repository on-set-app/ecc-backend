// The invite page: one small HTML document, no external fonts, scripts, images (other than
// the inviter's photo) or trackers. Every dynamic value goes through escapeHtml().
// Colours are the app's design tokens (ecc-mobile src/design/tokens.ts): paper and ink
// grounds and one amber accent for the single primary action.

import { displayCode } from "./code.js";
import { COPY } from "./copy.js";

export function escapeHtml(value) {
  return String(value ?? "").replace(
    /[&<>"']/g,
    (ch) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        ch
      ],
  );
}

// Names are wrapped in <bdi> in body text so a Latin name inside Arabic (or the reverse)
// cannot reorder the sentence around it; attributes get plain escaped text.
function fill(template, values, { isolate = false } = {}) {
  return template.replace(/\{(\w+)\}/g, (_, key) => {
    const value = escapeHtml(values[key] ?? "");
    return isolate ? `<bdi>${value}</bdi>` : value;
  });
}

/**
 * @param {object} view
 *   lang: "ar" | "en"; nonce: CSP nonce; result: from api.js lookupCode (or { state: "NOT_FOUND" });
 *   code: normalised code or null; stores: { appStore, playStore } (https URLs or "")
 */
export function renderPage({ lang, nonce, result, code, stores }) {
  const t = COPY[lang];
  const valid = result.state === "VALID";
  const neutral = result.state === "NEUTRAL";
  const heading = valid
    ? validHeading(t, result, true)
    : neutral
      ? escapeHtml(t.headingNeutral)
      : escapeHtml(t.states[result.state][0]);
  const body = valid
    ? validBody(t, result, stores)
    : neutral
      ? invitePanel(t, code, displayCode(code), stores)
      : stateBody(t, result, code, stores, lang);
  const copyScript = valid || neutral || result.state === "ERROR";
  return `<!doctype html>
<html lang="${lang}" dir="${t.dir}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="color-scheme" content="light dark">
<title>${escapeHtml(t.pageTitle)}</title>
<meta name="description" content="${escapeHtml(t.metaDescription)}">
<meta property="og:title" content="${valid ? validHeading(t, result, false) : escapeHtml(t.pageTitle)}">
<meta property="og:description" content="${escapeHtml(t.metaDescription)}">
<meta property="og:type" content="website">
<style nonce="${escapeHtml(nonce)}">${STYLES}</style>
</head>
<body>
<header>
<span class="brand" lang="en" dir="ltr">ON-SET</span>
<a class="lang" href="?lang=${t.switchLang}" lang="${t.switchLang}" hreflang="${t.switchLang}">${escapeHtml(t.switchLabel)}</a>
</header>
<main>
${valid ? photo(t, result) : ""}<h1>${heading}</h1>
${body}
</main>
${copyScript ? `<script nonce="${escapeHtml(nonce)}">${SCRIPT}</script>\n` : ""}</body>
</html>
`;
}

function validHeading(t, result, isolate) {
  if (result.inviterFirstName) {
    return fill(
      t.headingPersonal,
      { name: result.inviterFirstName },
      { isolate },
    );
  }
  if (result.partnerName) {
    return fill(t.headingPartner, { partner: result.partnerName }, { isolate });
  }
  return escapeHtml(t.headingGeneric);
}

function photo(t, result) {
  if (!result.inviterPhotoUrl) return "";
  const alt = fill(t.photoAlt, { name: result.inviterFirstName ?? "" });
  return `<img class="photo" src="${escapeHtml(result.inviterPhotoUrl)}" alt="${alt}" width="96" height="96" referrerpolicy="no-referrer" decoding="async">\n`;
}

function validBody(t, result, stores) {
  return invitePanel(t, result.code, result.displayCode, stores);
}

// The code, Copy, Open in the app and the stores. Also the neutral page (no lookup, or the
// API rate-limited this visitor): it says nothing about who sent the code or whether it works.
function invitePanel(t, code, display, stores) {
  return `<p class="intro">${escapeHtml(t.intro)}</p>
${codeBlock(t, display)}
<a class="button primary" href="onset://i/${encodeURIComponent(code)}">${escapeHtml(t.open)}</a>
<p class="note">${escapeHtml(t.steps)}</p>
${storeLinks(t, stores)}`;
}

function stateBody(t, result, code, stores, lang) {
  let message = t.states[result.state][1];
  if (result.state === "PAUSED" && result.pausedMessage) {
    message = result.pausedMessage[lang] || message;
  }
  const parts = [`<p class="intro">${escapeHtml(message)}</p>`];
  if (result.state === "ERROR") {
    parts.push(`<a class="button" href="">${escapeHtml(t.retry)}</a>`);
  }
  if (result.state === "ERROR" && code) {
    // The API could not be reached: the code may still be good, so let them carry it over.
    parts.push(codeBlock(t, displayCode(code)), storeLinks(t, stores));
  }
  return parts.join("\n");
}

function codeBlock(t, display) {
  return `<section class="code-box" aria-labelledby="code-label">
<h2 id="code-label" class="label">${escapeHtml(t.codeLabel)}</h2>
<p id="code" class="code" dir="ltr" lang="en">${escapeHtml(display)}</p>
<button id="copy" class="button" type="button" hidden data-ok="${escapeHtml(t.copied)}" data-fail="${escapeHtml(t.copyFailed)}">${escapeHtml(t.copy)}</button>
<p id="copy-status" class="status" role="status" aria-live="polite"></p>
</section>`;
}

function storeLinks(t, stores) {
  const links = [];
  if (stores.appStore) {
    links.push(
      `<a class="button" href="${escapeHtml(stores.appStore)}" rel="noopener">${escapeHtml(t.appStore)}</a>`,
    );
  }
  if (stores.playStore) {
    links.push(
      `<a class="button" href="${escapeHtml(stores.playStore)}" rel="noopener">${escapeHtml(t.playStore)}</a>`,
    );
  }
  if (links.length === 0) return "";
  return `<nav class="stores" aria-label="${escapeHtml(t.storesLabel)}">\n${links.join("\n")}\n</nav>`;
}

// Copy button: hidden until this runs, so a page without JS shows only the selectable code.
const SCRIPT = `(function(){var b=document.getElementById("copy");if(!b)return;var c=document.getElementById("code"),s=document.getElementById("copy-status");b.hidden=false;function sel(){var r=document.createRange();r.selectNodeContents(c);var g=window.getSelection();g.removeAllRanges();g.addRange(r)}function ok(){s.textContent=b.getAttribute("data-ok")}function fallback(){sel();var done=false;try{done=document.execCommand("copy")}catch(e){}s.textContent=b.getAttribute(done?"data-ok":"data-fail")}b.addEventListener("click",function(){var v=c.textContent.trim();if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(v).then(ok,fallback)}else{fallback()}})})();`;

// Also the base of the /reset-password page (reset-page.js).
export const STYLES = `
:root{--bg:#F6F5F3;--surface:#FFFFFF;--ink:#121212;--ink2:#5A5650;--line:#E4E2DE;--control:#8A867F;--accent:#E8A33D;--on-accent:#121212;--focus:#8A5600;color-scheme:light dark}
@media (prefers-color-scheme:dark){:root{--bg:#0C0C0D;--surface:#18181A;--ink:#F2F1EE;--ink2:#A9A6A0;--line:#2B2B2F;--control:#7A7873;--accent:#F0B23E;--on-accent:#121212;--focus:#F0B23E}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--ink);font:17px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans Arabic",Tahoma,sans-serif}
header{display:flex;justify-content:space-between;align-items:center;max-width:480px;margin:0 auto;padding:16px}
.brand{font-weight:700;letter-spacing:.08em}
.lang{color:var(--ink);padding:10px 4px;min-height:44px;display:inline-flex;align-items:center}
main{max-width:480px;margin:0 auto;padding:8px 16px 48px;display:flex;flex-direction:column;gap:16px}
h1{font-size:1.6rem;line-height:1.25;margin:8px 0 0}
.intro,.note{margin:0;color:var(--ink2)}
.note{font-size:.94rem}
.photo{width:96px;height:96px;border-radius:50%;object-fit:cover;background:var(--line)}
.code-box{background:var(--surface);border:1px solid var(--line);border-radius:16px;padding:16px;display:flex;flex-direction:column;gap:12px}
.label{font-size:.94rem;font-weight:500;color:var(--ink2);margin:0}
.code{margin:0;font:600 1.75rem/1.2 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;letter-spacing:.06em;user-select:all;-webkit-user-select:all;overflow-wrap:anywhere;text-align:center}
.status{margin:0;min-height:1.5em;font-size:.94rem;color:var(--ink2);text-align:center}
.status:empty{min-height:0}
.button{display:flex;align-items:center;justify-content:center;min-height:48px;padding:12px 16px;border-radius:14px;border:1px solid var(--control);background:transparent;color:var(--ink);font:inherit;font-weight:600;text-decoration:none;cursor:pointer}
.button[hidden]{display:none}
.button.primary{background:var(--accent);border-color:var(--accent);color:var(--on-accent)}
.stores{display:flex;flex-direction:column;gap:12px}
a:focus-visible,button:focus-visible{outline:3px solid var(--focus);outline-offset:2px}
`;
