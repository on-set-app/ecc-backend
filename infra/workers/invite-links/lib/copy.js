// Page copy. Arabic is Egyptian colloquial with Latin digits only (docs/round-4/AGENT-BRIEF.md,
// ecc-mobile docs/i18n/ar-eg-style.md). The inviter's gender is unknown, so the Arabic never
// conjugates a verb for them ("وصلتك دعوة من {name}", not "بيدعوك").
// {name} and {partner} are replaced with already-escaped values by page.js.
// `reset` is the /reset-password page (reset-page.js); its states are [heading, text].

export const LANGS = ["ar", "en"];

export const COPY = {
  en: {
    dir: "ltr",
    switchLabel: "العربية",
    switchLang: "ar",
    pageTitle: "Invite to ON-SET",
    metaDescription:
      "An invite to join ON-SET, the casting app for talent in Egypt.",
    headingPersonal: "{name} invited you to ON-SET",
    headingPartner: "An invite from {partner}",
    headingGeneric: "You're invited to ON-SET",
    headingNeutral: "Join ON-SET with this code",
    photoAlt: "Photo of {name}",
    intro: "ON-SET is where talent in Egypt finds casting calls.",
    codeLabel: "Your referral code",
    copy: "Copy code",
    copied: "Code copied",
    copyFailed: "Couldn't copy. Select the code and copy it.",
    open: "Open in the app",
    steps:
      "Have the app? Open it and the code fills in. New to ON-SET? Install the app, sign up as talent and type this code in the Referral code field.",
    appStore: "Download on the App Store",
    playStore: "Get it on Google Play",
    retry: "Try again",
    storesLabel: "Get the app",
    states: {
      NOT_FOUND: [
        "We couldn't find this invite",
        "Check the code with whoever sent it to you.",
      ],
      USED_UP: [
        "This invite is used up",
        "Every place on it is taken. Ask whoever sent it for another code.",
      ],
      EXPIRED: [
        "This invite has expired",
        "Ask whoever sent it for a new code.",
      ],
      REVOKED: [
        "This invite no longer works",
        "It can't be used to join. Ask someone else on ON-SET for a code.",
      ],
      PAUSED: [
        "Invites are paused for now",
        "Sign-ups with invites are paused. Try again later.",
      ],
      ERROR: [
        "We couldn't check this invite",
        "Check your connection and try again. You can still type the code in the app.",
      ],
    },
    reset: {
      pageTitle: "New password for ON-SET",
      heading: "Set a new password",
      intro:
        "Have the app? Open this link there. Or choose your new password here.",
      formLabel: "New password form",
      password: "New password",
      confirm: "Type it again",
      hint: "At least 8 characters.",
      show: "Show passwords",
      submit: "Save new password",
      errors: {
        tooShort: "Use at least 8 characters.",
        tooLong: "Use at most 128 characters.",
        mismatch: "The two passwords don't match.",
        weak: "Choose a stronger password, at least 8 characters.",
        rateLimited: "Too many tries. Wait a few minutes and try again.",
        failed:
          "Something went wrong and your password wasn't changed. Try again.",
      },
      states: {
        INVALID: ["This link isn't valid", "Ask for a new one in the app."],
        TOKEN_INVALID: [
          "This link has expired or was already used",
          "Ask for a new one in the app.",
        ],
        TOKEN_EXPIRED: [
          "This link has expired",
          "Ask for a new one in the app.",
        ],
        ACCOUNT_LOCKED: [
          "This account can't be used",
          "Contact support from the app.",
        ],
        DONE: [
          "Your password is changed",
          "Sign in in the app with your new password.",
        ],
        APP_ONLY: [
          "Set a new password",
          "Set your new password in the app. Tap Open in the app.",
        ],
      },
    },
  },
  ar: {
    dir: "rtl",
    switchLabel: "English",
    switchLang: "en",
    pageTitle: "دعوة لـ ON-SET",
    metaDescription:
      "دعوة تنضم بيها لـ ON-SET، تطبيق الكاستينج للمواهب في مصر.",
    headingPersonal: "وصلتك دعوة من {name} لـ ON-SET",
    headingPartner: "وصلتك دعوة من {partner}",
    headingGeneric: "وصلتك دعوة لـ ON-SET",
    headingNeutral: "انضم لـ ON-SET بالكود ده",
    photoAlt: "صورة {name}",
    intro: "ON-SET هو المكان اللي المواهب في مصر بتلاقي فيه إعلانات الكاستينج.",
    codeLabel: "كود الدعوة بتاعك",
    copy: "انسخ الكود",
    copied: "الكود اتنسخ",
    copyFailed: "معرفناش ننسخه. حدد الكود وانسخه.",
    open: "افتح في التطبيق",
    steps:
      "عندك التطبيق؟ افتحه والكود هيتكتب لوحده. أول مرة على ON-SET؟ نزّل التطبيق، اعمل حساب موهبة، واكتب الكود ده في خانة «كود الدعوة».",
    appStore: "نزّله من App Store",
    playStore: "نزّله من Google Play",
    retry: "جرّب تاني",
    storesLabel: "نزّل التطبيق",
    states: {
      NOT_FOUND: ["مش لاقيين الدعوة دي", "اتأكد من الكود مع اللي بعتهولك."],
      USED_UP: [
        "الدعوة دي خلصت",
        "كل الأماكن اللي فيها اتاخدت. اطلب كود تاني من اللي بعتهالك.",
      ],
      EXPIRED: ["صلاحية الدعوة دي خلصت", "اطلب كود جديد من اللي بعتهالك."],
      REVOKED: [
        "الدعوة دي مبقتش شغالة",
        "مينفعش تنضم بيها. اطلب كود من حد تاني على ON-SET.",
      ],
      PAUSED: [
        "الدعوات واقفة دلوقتي",
        "التسجيل بالدعوات واقف مؤقتًا. جرّب تاني بعدين.",
      ],
      ERROR: [
        "معرفناش نتأكد من الدعوة",
        "اتأكد إن النت شغّال وجرّب تاني. تقدر برضه تكتب الكود في التطبيق.",
      ],
    },
    reset: {
      pageTitle: "باسورد جديد لـ ON-SET",
      heading: "اختار باسورد جديد",
      intro: "عندك التطبيق؟ افتح اللينك ده فيه. أو اختار الباسورد الجديد هنا.",
      formLabel: "فورم الباسورد الجديد",
      password: "الباسورد الجديد",
      confirm: "اكتبه تاني",
      hint: "8 حروف على الأقل.",
      show: "اعرض الباسورد",
      submit: "احفظ الباسورد الجديد",
      errors: {
        tooShort: "استخدم 8 حروف على الأقل.",
        tooLong: "استخدم 128 حرف بالكتير.",
        mismatch: "الباسوردين مش زي بعض.",
        weak: "اختار باسورد أقوى، 8 حروف على الأقل.",
        rateLimited: "محاولات كتير. استنى كام دقيقة وجرّب تاني.",
        failed: "حصلت مشكلة والباسورد متغيّرش. جرّب تاني.",
      },
      states: {
        INVALID: ["اللينك ده مش شغّال", "اطلب لينك جديد من التطبيق."],
        TOKEN_INVALID: [
          "صلاحية اللينك ده خلصت أو اتستخدم قبل كده",
          "اطلب لينك جديد من التطبيق.",
        ],
        TOKEN_EXPIRED: ["صلاحية اللينك ده خلصت", "اطلب لينك جديد من التطبيق."],
        ACCOUNT_LOCKED: ["الحساب ده مينفعش يتستخدم", "كلّم الدعم من التطبيق."],
        DONE: ["الباسورد اتغيّر", "سجّل دخولك في التطبيق بالباسورد الجديد."],
        APP_ONLY: [
          "اختار باسورد جديد",
          "اختار الباسورد الجديد من التطبيق. دوس «افتح في التطبيق».",
        ],
      },
    },
  },
};

/** ?lang= wins; otherwise the higher-ranked of ar/en in Accept-Language; Arabic by default. */
export function pickLang(url, acceptLanguage) {
  const explicit = url.searchParams.get("lang");
  if (explicit && LANGS.includes(explicit.toLowerCase()))
    return explicit.toLowerCase();
  let best = { lang: "ar", q: -1 };
  for (const part of String(acceptLanguage ?? "").split(",")) {
    const [tag, ...params] = part.trim().split(";");
    const primary = tag.trim().toLowerCase().split("-")[0];
    if (!LANGS.includes(primary)) continue;
    const qParam = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
    const q = qParam ? Number.parseFloat(qParam.slice(2)) : 1;
    if (Number.isFinite(q) && q > best.q) best = { lang: primary, q };
  }
  return best.lang;
}
