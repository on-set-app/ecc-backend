import type { LoginLocale } from "@shared";

// =============================================================================
// The login-code email, in Arabic (first) and English.
// -----------------------------------------------------------------------------
// The code goes in the subject so it can be read from the notification
// without opening the mail. Nothing user-supplied is interpolated: the code
// is six digits and the expiry a number, so the HTML needs no escaping.
// Arabic copy is gender-neutral (no imperative addressed to one gender).
// =============================================================================

export interface LoginCodeTemplateInput {
  readonly code: string;
  readonly locale: LoginLocale;
  readonly expiresInMinutes: number;
}

export interface RenderedEmail {
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

interface Copy {
  readonly subject: string;
  readonly intro: string;
  readonly expiry: string;
  readonly ignore: string;
  readonly neverAsk: string;
}

/** Arabic counted noun for minutes: 1, 2, 3–10 and 11+ take different forms. */
function arabicMinutes(n: number): string {
  if (n === 1) return "دقيقة واحدة";
  if (n === 2) return "دقيقتين";
  if (n >= 3 && n <= 10) return `${n} دقائق`;
  return `${n} دقيقة`;
}

function copyFor(code: string, locale: LoginLocale, minutes: number): Copy {
  if (locale === "ar") {
    return {
      subject: `رمز الدخول إلى ON-SET: ${code}`,
      intro: "رمز الدخول إلى حسابك على ON-SET:",
      expiry: `صالح لمدة ${arabicMinutes(minutes)}، ولمرة واحدة فقط.`,
      ignore:
        "إذا لم يكن طلب الرمز منك، فلا حاجة لأي إجراء؛ يمكن تجاهل هذه الرسالة بأمان.",
      neverAsk: "فريق ON-SET لن يطلب هذا الرمز أبدًا.",
    };
  }
  return {
    subject: `Your ON-SET sign-in code: ${code}`,
    intro: "Your ON-SET sign-in code:",
    expiry: `It works once and expires in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`,
    ignore:
      "If you didn't ask for this code, you can safely ignore this email.",
    neverAsk: "The ON-SET team will never ask you for this code.",
  };
}

export function renderLoginCodeEmail(
  input: LoginCodeTemplateInput,
): RenderedEmail {
  const { code, locale, expiresInMinutes } = input;
  const copy = copyFor(code, locale, expiresInMinutes);
  const dir = locale === "ar" ? "rtl" : "ltr";

  const text = [
    copy.intro,
    "",
    code,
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
<p style="margin:16px 0 8px;font-size:16px;line-height:1.6;">${copy.intro}</p>
<p style="margin:0 0 16px;font-size:34px;font-weight:700;letter-spacing:8px;" dir="ltr">${code}</p>
<p style="margin:0 0 16px;font-size:15px;line-height:1.6;">${copy.expiry}</p>
<p style="margin:0 0 8px;font-size:13px;line-height:1.6;color:#6b6760;">${copy.ignore}</p>
<p style="margin:0;font-size:13px;line-height:1.6;color:#6b6760;">${copy.neverAsk}</p>
</div>
</body>
</html>`;

  return { subject: copy.subject, text, html };
}
