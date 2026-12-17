import type { LoginLocale } from "@shared";

import type { RenderedEmail } from "./login-code.template";

// =============================================================================
// The "forgot password" email, in Arabic (first) and English (round 4).
// -----------------------------------------------------------------------------
// Same layout and voice as the login-code email (login-code.template.ts):
// Egyptian colloquial Arabic, gender-neutral (no imperative addressed to one
// gender), the same "ignore it safely" and "we never ask" lines. The link is
// the only interpolated text that is not a number; it is HTML-escaped even
// though the token is base64url, because the base comes from configuration.
// =============================================================================

export interface PasswordResetTemplateInput {
  readonly link: string;
  readonly locale: LoginLocale;
  readonly expiresInMinutes: number;
}

interface Copy {
  readonly subject: string;
  readonly intro: string;
  readonly button: string;
  readonly expiry: string;
  readonly ignore: string;
  readonly fallback: string;
  readonly neverAsk: string;
}

/** Arabic counted noun for minutes: 1, 2, 3–10 and 11+ take different forms. */
function arabicMinutes(n: number): string {
  if (n === 1) return "دقيقة واحدة";
  if (n === 2) return "دقيقتين";
  if (n >= 3 && n <= 10) return `${n} دقايق`;
  return `${n} دقيقة`;
}

function copyFor(locale: LoginLocale, minutes: number): Copy {
  if (locale === "ar") {
    return {
      subject: "تغيير كلمة السر لحسابك على ON-SET",
      intro: "وصلنا طلب لتغيير كلمة السر بتاعة حسابك على ON-SET.",
      button: "اختيار كلمة سر جديدة",
      expiry: `الرابط بيشتغل مرة واحدة، وصلاحيته بتخلص بعد ${arabicMinutes(minutes)}.`,
      ignore:
        "لو ماطلبتش تغيير كلمة السر، تقدر تتجاهل الإيميل ده بأمان، وكلمة السر الحالية هتفضل زي ما هي.",
      fallback: "لو الزرار مش شغال، الرابط ده ممكن يتنسخ ويتفتح في المتصفح:",
      neverAsk: "فريق ON-SET عمره ما هيطلب منك كلمة السر.",
    };
  }
  return {
    subject: "Reset your ON-SET password",
    intro: "We got a request to reset the password of your ON-SET account.",
    button: "Set a new password",
    expiry: `The link works once and expires in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`,
    ignore:
      "If you didn't ask to reset your password, you can safely ignore this email. Your password stays the same.",
    fallback: "If the button doesn't work, copy this link into your browser:",
    neverAsk: "The ON-SET team will never ask you for your password.",
  };
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function renderPasswordResetEmail(
  input: PasswordResetTemplateInput,
): RenderedEmail {
  const { link, locale, expiresInMinutes } = input;
  const copy = copyFor(locale, expiresInMinutes);
  const dir = locale === "ar" ? "rtl" : "ltr";
  const href = escapeHtml(link);

  const text = [
    copy.intro,
    "",
    `${copy.button}:`,
    link,
    "",
    copy.expiry,
    copy.ignore,
    copy.neverAsk,
  ].join("\n");

  const html = `<!doctype html>
<html lang="${locale}" dir="${dir}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${copy.subject}</title></head>
<body style="margin:0;padding:24px;background:#f6f5f2;font-family:-apple-system,'Segoe UI',Tahoma,Arial,sans-serif;color:#1c1b19;">
<div style="max-width:480px;margin:0 auto;background:#ffffff;border-radius:16px;padding:32px;text-align:start;">
<p style="margin:0 0 4px;font-size:13px;letter-spacing:2px;color:#6b6760;" dir="ltr">ON-SET</p>
<p style="margin:16px 0 20px;font-size:16px;line-height:1.6;">${copy.intro}</p>
<p style="margin:0 0 20px;"><a href="${href}" style="display:inline-block;padding:12px 20px;border-radius:10px;background:#1c1b19;color:#ffffff;font-size:15px;font-weight:600;text-decoration:none;">${copy.button}</a></p>
<p style="margin:0 0 16px;font-size:15px;line-height:1.6;">${copy.expiry}</p>
<p style="margin:0 0 8px;font-size:13px;line-height:1.6;color:#6b6760;">${copy.fallback}</p>
<p style="margin:0 0 16px;font-size:12px;line-height:1.5;color:#6b6760;word-break:break-all;" dir="ltr"><a href="${href}" style="color:#6b6760;">${href}</a></p>
<p style="margin:0 0 8px;font-size:13px;line-height:1.6;color:#6b6760;">${copy.ignore}</p>
<p style="margin:0;font-size:13px;line-height:1.6;color:#6b6760;">${copy.neverAsk}</p>
</div>
</body>
</html>`;

  return { subject: copy.subject, text, html };
}
