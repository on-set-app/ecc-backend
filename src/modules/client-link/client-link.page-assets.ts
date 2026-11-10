// =============================================================================
// The client page's one inline stylesheet and one inline script (R-19).
// -----------------------------------------------------------------------------
// Both are static strings: no value from the database is ever interpolated
// here. Data reaches the script only through escaped DOM attributes. They run
// under a per-response CSP nonce; no inline `style=` attributes or event
// handlers are used anywhere, since the CSP forbids both.
//
// Look: ON-SET "Call Sheet" — paper and ink neutrals, one Slate Amber accent
// with ink text on it, IBM Plex when the device has it. No web fonts: the CSP
// is default-src 'none', and the page must work on a slow phone connection.
// =============================================================================

export const PAGE_STYLE = `
:root{--paper:#faf8f4;--card:#fff;--ink:#16140f;--ink-2:#5d584e;--line:#e6e1d6;--chip:#f1ede4;
--amber:#e8a33d;--amber-soft:#fbefd9;--danger:#b4321f;--ok:#2f6b3a;--radius:16px;
--sans:"IBM Plex Sans","IBM Plex Sans Arabic",system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans Arabic",sans-serif;
--mono:"IBM Plex Mono",ui-monospace,SFMono-Regular,Menlo,monospace;color-scheme:light dark}
@media (prefers-color-scheme:dark){:root{--paper:#12110e;--card:#1c1a16;--ink:#f3efe6;--ink-2:#a8a296;
--line:#2e2b25;--chip:#26231d;--amber:#f0b23e;--amber-soft:#3a2f1a;--danger:#ff8a75;--ok:#8fd19b}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--paper);color:var(--ink);font:400 17px/1.45 var(--sans)}
[dir=rtl] body{line-height:1.6}
.page{max-width:640px;margin:0 auto;padding:20px 16px 230px}
.page.narrow{padding-bottom:40px}
.head{display:flex;gap:12px;align-items:center;margin:8px 0 16px}
.mark{flex:none;width:48px;height:48px;border-radius:12px;background:var(--chip);display:grid;place-items:center}
.head-text{min-width:0}
.company{margin:0;font-size:20px;font-weight:600;line-height:1.25}
.sub{margin:2px 0 0;color:var(--ink-2);font-size:15px}
.foot-note{margin:2px 0 0;color:var(--ink-2);font-size:13px}
.how{color:var(--ink-2);font-size:16px;margin:0 0 20px}
.banner{background:var(--amber-soft);border-radius:12px;padding:12px 14px;margin:0 0 16px;font-size:15px}
.cards{display:flex;flex-direction:column;gap:16px}
.card{background:var(--card);border:1px solid var(--line);border-radius:var(--radius);overflow:hidden}
.photos{display:flex;gap:8px;overflow-x:auto;scroll-snap-type:x mandatory;padding:12px 12px 0;-webkit-overflow-scrolling:touch}
.photos img{flex:none;width:72%;max-width:300px;aspect-ratio:4/5;object-fit:cover;border-radius:12px;background:var(--chip);scroll-snap-align:start}
.photos img:only-child{width:100%;max-width:none}
.body{padding:14px 16px 16px;display:flex;flex-direction:column;gap:12px}
.name{margin:0;font-size:22px;font-weight:600;line-height:1.25}
.meta{margin:-8px 0 0;color:var(--ink-2);font-size:15px}
.tape{display:flex;flex-direction:column;gap:6px}
.tape video{width:100%;max-height:70vh;border-radius:12px;background:#000}
.label{font-size:13px;color:var(--ink-2)}
.muted{color:var(--ink-2);font-size:15px;margin:0}
.notes{background:var(--chip);border-radius:12px;padding:10px 12px}
.notes h3{margin:0 0 4px;font-size:13px;font-weight:600;color:var(--ink-2)}
.notes p{margin:0;white-space:pre-line;font-size:15px}
.notes p+p{margin-top:8px}
.fav{display:inline-flex;align-items:center;gap:8px;align-self:flex-start;min-height:44px;padding:0 16px;border-radius:22px;border:1px solid var(--line);background:var(--card);font-weight:500;cursor:pointer;user-select:none}
.fav input{width:20px;height:20px;margin:0;accent-color:var(--amber)}
@supports selector(:has(*)){.fav input{position:absolute;opacity:0;width:1px;height:1px}}
.fav svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:1.8}
.fav:has(input:checked){background:var(--amber);border-color:var(--amber);color:#16140f}
.fav:has(input:checked) svg{fill:currentColor}
.fav:has(input:focus-visible){outline:3px solid var(--amber);outline-offset:2px}
.field{display:flex;flex-direction:column;gap:6px}
.field span{font-size:13px;color:var(--ink-2)}
input[type=text],textarea,input[inputmode=numeric]{font:inherit;color:var(--ink);background:var(--paper);border:1px solid var(--line);border-radius:12px;padding:12px 14px;min-height:50px;width:100%}
textarea{resize:vertical;min-height:72px}
input:focus-visible,textarea:focus-visible,button:focus-visible,a:focus-visible{outline:3px solid var(--amber);outline-offset:2px}
.bar{position:fixed;inset-inline:0;bottom:0;background:var(--card);border-top:1px solid var(--line);padding:12px 16px calc(12px + env(safe-area-inset-bottom))}
.bar-inner{max-width:640px;margin:0 auto;display:flex;flex-direction:column;gap:8px}
.btn{font:inherit;font-weight:600;min-height:52px;border:0;border-radius:14px;background:var(--amber);color:#16140f;padding:0 20px;width:100%;cursor:pointer}
.btn:disabled{opacity:.6;cursor:default}
.status{margin:0;font-size:13px;color:var(--ink-2);min-height:1em}
.status.err{color:var(--danger)}
.pin{display:flex;flex-direction:column;gap:12px;margin-top:8px}
.pin input{font:600 28px/1 var(--mono);letter-spacing:.4em;text-align:center;direction:ltr}
.error{color:var(--danger);margin:0;font-size:15px}
.state{text-align:center;padding:64px 8px 24px}
.state h1{font-size:24px;margin:16px 0 8px}
.state p{color:var(--ink-2);margin:0 0 16px}
.state a{color:inherit;font-weight:600}
.powered{display:flex;justify-content:center;align-items:center;gap:6px;color:var(--ink-2);font-size:13px;padding:24px 0 8px}
.powered a{color:inherit}
.lang{display:block;text-align:center;font-size:13px;color:var(--ink-2)}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
`;

/**
 * Progressive enhancement only: without it the picks form posts normally and
 * the server answers with a redirect. With it, the form sends JSON and stays
 * on the page; `<time data-local>` is re-rendered in the viewer's own zone.
 */
export const PAGE_SCRIPT = `
(function(){
var lang=document.documentElement.lang||'en';
var times=document.querySelectorAll('time[data-local]');
for(var i=0;i<times.length;i++){try{var t=times[i];var d=new Date(t.getAttribute('datetime'));
if(!isNaN(d.getTime())){t.textContent=new Intl.DateTimeFormat(lang==='ar'?'ar-EG':'en-GB',
t.getAttribute('data-local')==='time'?{weekday:'short',day:'numeric',month:'short',hour:'numeric',minute:'2-digit'}:{weekday:'short',day:'numeric',month:'short'}).format(d);}}catch(e){}}
var form=document.getElementById('picks');
if(!form||!window.fetch||!window.JSON)return;
var status=document.getElementById('status');var button=document.getElementById('send');
form.addEventListener('submit',function(ev){ev.preventDefault();
var cards=form.querySelectorAll('[data-entry]');var picks=[];
for(var j=0;j<cards.length;j++){var c=cards[j];var fav=c.querySelector('input[type=checkbox]');var note=c.querySelector('textarea');
picks.push({entryId:c.getAttribute('data-entry'),favourite:!!(fav&&fav.checked),comment:note?note.value:''});}
if(!picks.length)return;
var who=form.querySelector('input[name=reviewerName]');
button.disabled=true;status.className='status';status.textContent=form.getAttribute('data-sending');
fetch(form.getAttribute('action'),{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','Accept':'application/json'},
body:JSON.stringify({reviewerName:who?who.value:'',picks:picks})}).then(function(r){if(r.ok){status.textContent=form.getAttribute('data-sent');return;}
return r.json().catch(function(){return {};}).then(function(b){throw new Error(b&&b.code||String(r.status));});})
.catch(function(e){status.className='status err';status.textContent=form.getAttribute(e&&e.message==='CLIENT_LINK_PICKS_FULL'?'data-full':'data-failed');})
.then(function(){button.disabled=false;});});
})();
`;

/** The ON-SET "Frame" mark: viewfinder brackets around the amber bar. */
export const FRAME_MARK_SVG =
  '<svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true" focusable="false">' +
  '<path d="M3 9V3h6M19 3h6v6M25 19v6h-6M9 25H3v-6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>' +
  '<rect x="8" y="12.5" width="12" height="3" rx="1.5" fill="#e8a33d"/></svg>';

export const STAR_SVG =
  '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z" stroke-linejoin="round"/></svg>';
