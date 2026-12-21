import type { LoginLocale, ProjectMemberPermission } from "@shared";

import { redactContactDetails } from "../../../common/anti-leakage/anti-leakage";

import type { RenderedEmail } from "./login-code.template";

// =============================================================================
// UX phase B6: the project team invite email, in Arabic (first) and English.
// -----------------------------------------------------------------------------
// Sent to an address that may have no account, so it carries no link and no
// credential: the invite is matched to an account by its proven email inside
// the app. The company name and the project title are the only interpolated
// text and both come from a producer, so each is passed through the contact
// redaction (no phone numbers, addresses or links ride along to a stranger's
// inbox), stripped of invisible and direction-changing characters (which
// could reorder or hide words) and HTML-escaped. The title is left out until
// moderation has passed it (projectTitle null). Same layout and voice as the
// other auth emails; Arabic copy is gender-neutral.
// =============================================================================

export interface ProjectInviteTemplateInput {
  readonly companyName: string;
  readonly projectTitle: string | null;
  readonly permission: ProjectMemberPermission;
  readonly locale: LoginLocale;
  readonly expiresInDays: number;
}

interface Copy {
  readonly subject: string;
  readonly intro: string;
  readonly how: string;
  readonly expiry: string;
  readonly ignore: string;
  readonly neverAsk: string;
}

const PERMISSION_COPY: Record<
  LoginLocale,
  Record<ProjectMemberPermission, string>
> = {
  en: {
    EDITOR: "to help run the casting",
    REVIEWER: "to review applicants",
    VIEWER: "to follow the casting",
  },
  ar: {
    EDITOR: "بصلاحية إدارة الكاستنج",
    REVIEWER: "بصلاحية مراجعة المتقدمين",
    VIEWER: "بصلاحية متابعة الكاستنج",
  },
};

/** Arabic counted noun for days: 1, 2, 3–10 and 11+ take different forms. */
function arabicDays(n: number): string {
  if (n === 1) return "يوم واحد";
  if (n === 2) return "يومين";
  if (n >= 3 && n <= 10) return `${n} أيام`;
  return `${n} يوم`;
}

function copyFor(
  input: ProjectInviteTemplateInput,
  company: string,
  project: string | null,
): Copy {
  const permission = PERMISSION_COPY[input.locale][input.permission];
  const days = input.expiresInDays;
  if (input.locale === "ar") {
    return {
      subject: `دعوة من ${company} لفريق مشروع على ON-SET`,
      intro:
        project === null
          ? `دعوة من ${company} للانضمام لفريق مشروع على ON-SET ${permission}.`
          : `دعوة من ${company} للانضمام لفريق مشروع «${project}» على ON-SET ${permission}.`,
      how: "قبول الدعوة أو رفضها بيكون من تطبيق ON-SET، بتسجيل الدخول بالإيميل ده في حساب شركة إنتاج.",
      expiry: `الدعوة صالحة لمدة ${arabicDays(days)}.`,
      ignore:
        "لو الشركة دي مش معروفة بالنسبالك، تقدر تتجاهل الإيميل ده بأمان. مفيش حاجة بتحصل من غير قبول.",
      neverAsk: "فريق ON-SET عمره ما هيطلب منك كلمة السر أو كود الدخول.",
    };
  }
  return {
    subject: `${company} invited you to a project team on ON-SET`,
    intro:
      project === null
        ? `${company} invited you to join a project team on ON-SET ${permission}.`
        : `${company} invited you to join the team of “${project}” on ON-SET ${permission}.`,
    how: "To accept or decline, open the ON-SET app and sign in with this email address on a production company account.",
    expiry: `The invite stays open for ${days} ${days === 1 ? "day" : "days"}.`,
    ignore:
      "If you don't know this company, you can safely ignore this email. Nothing happens unless you accept.",
    neverAsk:
      "The ON-SET team will never ask you for your password or a login code.",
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

/**
 * Invisible and direction-changing characters: C0/C1 controls (whitespace is
 * folded separately), the soft hyphen, the Arabic letter mark, zero-width
 * characters, bidi marks, embeddings, overrides and isolates, word joiners
 * and the byte order mark.
 */
const INVISIBLE =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u061C\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;

/**
 * One line of producer text: invisible characters dropped, contact details
 * hidden, whitespace folded.
 */
function clean(value: string): string {
  return redactContactDetails(value.replace(INVISIBLE, ""))
    .replace(/\s+/g, " ")
    .trim();
}

export function renderProjectInviteEmail(
  input: ProjectInviteTemplateInput,
): RenderedEmail {
  const company = clean(input.companyName);
  const project =
    input.projectTitle === null ? null : clean(input.projectTitle);
  const copy = copyFor(input, company, project);
  const html = copyFor(
    input,
    escapeHtml(company),
    project === null ? null : escapeHtml(project),
  );
  const dir = input.locale === "ar" ? "rtl" : "ltr";

  const text = [
    copy.intro,
    "",
    copy.how,
    copy.expiry,
    "",
    copy.ignore,
    copy.neverAsk,
  ].join("\n");

  const body = `<!doctype html>
<html lang="${input.locale}" dir="${dir}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${html.subject}</title></head>
<body style="margin:0;padding:24px;background:#f6f5f2;font-family:-apple-system,'Segoe UI',Tahoma,Arial,sans-serif;color:#1c1b19;">
<div style="max-width:480px;margin:0 auto;background:#ffffff;border-radius:16px;padding:32px;text-align:start;">
<p style="margin:0 0 4px;font-size:13px;letter-spacing:2px;color:#6b6760;" dir="ltr">ON-SET</p>
<p style="margin:16px 0 20px;font-size:16px;line-height:1.6;">${html.intro}</p>
<p style="margin:0 0 16px;font-size:15px;line-height:1.6;">${html.how}</p>
<p style="margin:0 0 16px;font-size:15px;line-height:1.6;">${html.expiry}</p>
<p style="margin:0 0 8px;font-size:13px;line-height:1.6;color:#6b6760;">${html.ignore}</p>
<p style="margin:0;font-size:13px;line-height:1.6;color:#6b6760;">${html.neverAsk}</p>
</div>
</body>
</html>`;

  return { subject: copy.subject, text, html: body };
}
