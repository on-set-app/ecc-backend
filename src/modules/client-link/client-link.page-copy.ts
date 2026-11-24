// =============================================================================
// Client page copy, EN + Egyptian AR (ON-SET 2, R-19). Wording follows the
// pilot (60-producer-tools.js, R-19). `{company}` and friends are filled by
// fill(); the RESULT is escaped by the renderer like every other value, so
// copy never carries markup.
// =============================================================================

export type PageLang = "en" | "ar";

export interface PageCopy {
  readonly pageTitle: string;
  readonly notFoundTitle: string;
  readonly notFoundBody: string;
  readonly expiredTitle: string;
  readonly expiredBody: string;
  readonly rateLimitedTitle: string;
  readonly rateLimitedBody: string;
  readonly errorTitle: string;
  readonly errorBody: string;
  readonly badPicksTitle: string;
  readonly badPicksBody: string;
  readonly backToShortlist: string;
  readonly picksFullTitle: string;
  readonly picksFullBody: string;
  readonly picksFullBanner: string;
  readonly expiresOn: string;
  readonly how: string;
  readonly pinLabel: string;
  readonly pinHint: string;
  readonly pinWrong: string;
  readonly pinWrongOne: string;
  readonly pinLocked: string;
  readonly pinSubmit: string;
  readonly years: string;
  readonly cm: string;
  readonly photoAlt: string;
  readonly tapeLabel: string;
  readonly noTape: string;
  readonly notesHeading: string;
  readonly favourite: string;
  readonly commentLabel: string;
  readonly optional: string;
  readonly reviewerLabel: string;
  readonly send: string;
  readonly sending: string;
  readonly sentBanner: string;
  readonly sentStatus: string;
  readonly sendFailed: string;
  readonly nobody: string;
  readonly poweredBy: string;
  readonly otherLanguage: string;
  readonly otherLanguageName: string;
}

const EN: PageCopy = {
  pageTitle: "Shortlist from {company}",
  notFoundTitle: "This link doesn't work",
  notFoundBody: "Check that you opened the whole link, or ask for a new one.",
  expiredTitle: "This link has expired",
  expiredBody: "Ask {company} for a new one.",
  rateLimitedTitle: "Too many requests",
  rateLimitedBody: "Wait a minute, then try again.",
  errorTitle: "Something went wrong",
  errorBody: "Try again in a moment.",
  badPicksTitle: "Your picks couldn't be sent",
  badPicksBody: "Go back to the shortlist and send them again.",
  backToShortlist: "Back to the shortlist",
  picksFullTitle: "This link can't take more picks",
  picksFullBody: "The picks you already sent were received.",
  picksFullBanner:
    "This link can't take more picks. {company} has the ones you sent.",
  expiresOn: "Link expires {date}",
  how: "Watch each tape, tap Favourite on the people you want, and send your picks. No account needed.",
  pinLabel: "Enter the 4-digit PIN from {company}",
  pinHint: "5 tries, then the link locks for an hour.",
  pinWrong: "That PIN didn't work. {count} tries left.",
  pinWrongOne: "That PIN didn't work. 1 try left.",
  pinLocked: "Too many tries. The link is locked until {time}.",
  pinSubmit: "Open shortlist",
  years: "{count} years",
  cm: "{count} cm",
  photoAlt: "{name}, photo {count}",
  tapeLabel: "Self-tape {count}",
  noTape: "No tape yet.",
  notesHeading: "Notes from {company}",
  favourite: "Favourite",
  commentLabel: "Comment for {company}",
  optional: "Optional",
  reviewerLabel: "Your name",
  send: "Send my picks",
  sending: "Sending…",
  sentBanner:
    "Your picks were sent to {company}. You can change them and send again.",
  sentStatus: "Picks sent to {company}.",
  sendFailed: "Your picks weren't sent. Check your connection and try again.",
  nobody: "Nobody is on this shortlist right now.",
  poweredBy: "Powered by",
  otherLanguage: "ar",
  otherLanguageName: "العربية",
};

const AR: PageCopy = {
  pageTitle: "قائمة الترشيحات من {company}",
  notFoundTitle: "الرابط ده مش شغال",
  notFoundBody: "اتأكد إنك فتحت الرابط كامل، أو اطلب رابط جديد.",
  expiredTitle: "صلاحية الرابط خلصت",
  expiredBody: "اطلب رابط جديد من {company}.",
  rateLimitedTitle: "طلبات كتير",
  rateLimitedBody: "استنى دقيقة وجرّب تاني.",
  errorTitle: "حصلت مشكلة",
  errorBody: "جرّب تاني كمان شوية.",
  badPicksTitle: "الاختيارات متبعتتش",
  badPicksBody: "ارجع لقائمة الترشيحات وابعت اختياراتك تاني.",
  backToShortlist: "ارجع للقائمة",
  picksFullTitle: "الرابط ده مبقاش بيقبل اختيارات جديدة",
  picksFullBody: "وصلتنا الاختيارات اللي بعتها قبل كده.",
  picksFullBanner:
    "الرابط ده مبقاش بيقبل اختيارات جديدة. {company} وصلتها اختياراتك.",
  expiresOn: "صلاحية الرابط بتخلص يوم {date}",
  how: "شوف كل سيلف تيب، ودوس «مفضّل» عند كل شخص تختاره، وابعت اختياراتك. مش محتاج حساب.",
  pinLabel: "اكتب الرقم السري اللي وصلك من {company} (4 أرقام)",
  pinHint: "5 محاولات، وبعدها الرابط بيتقفل ساعة.",
  pinWrong: "الرقم السري غلط. المحاولات الباقية: {count}",
  pinWrongOne: "الرقم السري غلط. فاضل محاولة واحدة.",
  pinLocked: "محاولات كتير. الرابط مقفول لحد {time}.",
  pinSubmit: "افتح القائمة",
  years: "{count} سنة",
  cm: "{count} سم",
  photoAlt: "{name}، صورة {count}",
  tapeLabel: "سيلف تيب {count}",
  noTape: "لسه مفيش سيلف تيب.",
  notesHeading: "ملاحظات {company}",
  favourite: "مفضّل",
  commentLabel: "تعليق لـ{company}",
  optional: "اختياري",
  reviewerLabel: "اسمك",
  send: "ابعت اختياراتي",
  sending: "بنبعت اختياراتك…",
  sentBanner: "اختياراتك اتبعتت لـ{company}. تقدر تغيّرها وتبعتها تاني.",
  sentStatus: "الاختيارات اتبعتت لـ{company}.",
  sendFailed: "الاختيارات متبعتتش. اتأكد من النت وجرّب تاني.",
  nobody: "مفيش حد في القائمة دي دلوقتي.",
  poweredBy: "بدعم من",
  otherLanguage: "en",
  otherLanguageName: "English",
};

const COPY: Readonly<Record<PageLang, PageCopy>> = { en: EN, ar: AR };

export function copyFor(lang: PageLang): PageCopy {
  return COPY[lang];
}

/** Replace `{name}` tokens. Missing tokens render empty, never literally. */
export function fill(
  template: string,
  tokens: Readonly<Record<string, string>>,
): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => tokens[key] ?? "");
}

const SUPPORTED: readonly PageLang[] = ["en", "ar"];

function asLang(raw: string): PageLang | null {
  const base = raw.trim().toLowerCase().split("-")[0];
  return (SUPPORTED as readonly string[]).includes(base)
    ? (base as PageLang)
    : null;
}

/**
 * `?lang=` wins, then the best supported Accept-Language entry (by q), then
 * English: a client's browser language is a better guess than the producer's.
 */
export function resolvePageLang(
  queryLang: unknown,
  acceptLanguage: string | undefined,
): PageLang {
  if (typeof queryLang === "string") {
    const fromQuery = asLang(queryLang);
    if (fromQuery) return fromQuery;
  }
  if (acceptLanguage) {
    const ranked = acceptLanguage
      .slice(0, 200)
      .split(",")
      .map((part, index) => {
        const [tag, ...params] = part.split(";");
        const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
        const weight = q ? Number(q.slice(2)) : 1;
        return {
          lang: asLang(tag ?? ""),
          weight: Number.isFinite(weight) ? weight : 0,
          index,
        };
      })
      .filter((e) => e.lang !== null && e.weight > 0)
      .sort((a, b) => b.weight - a.weight || a.index - b.index);
    if (ranked[0]?.lang) return ranked[0].lang;
  }
  return "en";
}
