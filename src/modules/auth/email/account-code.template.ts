import type { AccountCodePurpose } from "@prisma/client";

import type { LoginLocale } from "@shared";

import { arabicMinutes, type RenderedEmail } from "./login-code.template";

// =============================================================================
// UX phase B1: the 6-digit code emailed to an existing account, in Arabic
// (first) and English — a password reset, the proof of its address, or
// (Update 5) the confirmation before deleting it.
// -----------------------------------------------------------------------------
// Same layout and voice as the login-code email (login-code.template.ts):
// the code in the subject, Egyptian colloquial Arabic, gender-neutral, the
// "ignore it safely" and "we never ask" lines. Nothing user-supplied is
// interpolated (six digits and a number), so the HTML needs no escaping.
// The reset email also tells an older app build, which can only follow the
// retired reset link, to update first.
// =============================================================================

export interface AccountCodeTemplateInput {
  readonly code: string;
  readonly purpose: AccountCodePurpose;
  readonly locale: LoginLocale;
  readonly expiresInMinutes: number;
}

interface Copy {
  readonly subject: string;
  readonly intro: string;
  readonly expiry: string;
  readonly update: string | null;
  readonly ignore: string;
  readonly neverAsk: string;
}

function copyFor(input: AccountCodeTemplateInput): Copy {
  const { code, purpose, locale, expiresInMinutes: minutes } = input;
  // Update 5: the confirmation asked before deleting an account that has no
  // password and no Apple/Google sign-in.
  if (purpose === "ACCOUNT_DELETION") {
    return locale === "ar"
      ? {
          subject: `كود تأكيد مسح الحساب على ON-SET: ${code}`,
          intro: "وصلنا طلب لمسح حسابك على ON-SET. لو انت اللي طلبت، ده الكود:",
          expiry: `الكود بيشتغل مرة واحدة، وصلاحيته بتخلص بعد ${arabicMinutes(minutes)}.`,
          update: null,
          ignore:
            "لو ماطلبتش مسح الحساب، ماتدخلش الكود في أي مكان، وحسابك هيفضل زي ما هو.",
          neverAsk: "فريق ON-SET عمره ما هيطلب منك الكود ده.",
        }
      : {
          subject: `Your ON-SET account deletion code: ${code}`,
          intro:
            "We got a request to delete your ON-SET account. If it was you, your code:",
          expiry: `It works once and expires in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`,
          update: null,
          ignore:
            "If you didn't ask to delete your account, don't enter this code anywhere. Your account stays as it is.",
          neverAsk: "The ON-SET team will never ask you for this code.",
        };
  }
  const reset = purpose === "PASSWORD_RESET";
  if (locale === "ar") {
    return {
      subject: reset
        ? `كود تغيير كلمة السر على ON-SET: ${code}`
        : `كود تأكيد الإيميل على ON-SET: ${code}`,
      intro: reset
        ? "وصلنا طلب لتغيير كلمة السر بتاعة حسابك على ON-SET. ده الكود:"
        : "ده الكود لتأكيد الإيميل بتاع حسابك على ON-SET:",
      expiry: `الكود بيشتغل مرة واحدة، وصلاحيته بتخلص بعد ${arabicMinutes(minutes)}.`,
      update: reset
        ? "لو التطبيق مش بيطلب كود، لازم تحديث ON-SET لآخر نسخة الأول."
        : null,
      ignore: reset
        ? "لو ماطلبتش تغيير كلمة السر، تقدر تتجاهل الإيميل ده بأمان، وكلمة السر الحالية هتفضل زي ما هي."
        : "لو ماعملتش حساب على ON-SET، تقدر تتجاهل الإيميل ده بأمان.",
      neverAsk: "فريق ON-SET عمره ما هيطلب منك الكود ده.",
    };
  }
  return {
    subject: reset
      ? `Your ON-SET password reset code: ${code}`
      : `Your ON-SET email confirmation code: ${code}`,
    intro: reset
      ? "We got a request to reset the password of your ON-SET account. Your code:"
      : "Your code to confirm the email address of your ON-SET account:",
    expiry: `It works once and expires in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`,
    update: reset
      ? "If the app doesn't ask you for a code, update ON-SET to the latest version first."
      : null,
    ignore: reset
      ? "If you didn't ask to reset your password, you can safely ignore this email. Your password stays the same."
      : "If you didn't create an ON-SET account, you can safely ignore this email.",
    neverAsk: "The ON-SET team will never ask you for this code.",
  };
}

export function renderAccountCodeEmail(
  input: AccountCodeTemplateInput,
): RenderedEmail {
  const { code, locale } = input;
  const copy = copyFor(input);
  const dir = locale === "ar" ? "rtl" : "ltr";
  const muted = (line: string, last = false): string =>
    `<p style="margin:0 0 ${last ? 0 : 8}px;font-size:13px;line-height:1.6;color:#6b6760;">${line}</p>`;

  const text = [
    copy.intro,
    "",
    code,
    "",
    copy.expiry,
    ...(copy.update ? [copy.update] : []),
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
${copy.update ? muted(copy.update) + "\n" : ""}${muted(copy.ignore)}
${muted(copy.neverAsk, true)}
</div>
</body>
</html>`;

  return { subject: copy.subject, text, html };
}
