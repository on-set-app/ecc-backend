import { renderProjectInviteEmail } from "./project-invite.template";

describe("renderProjectInviteEmail (UX phase B6)", () => {
  it("renders English, left-to-right, naming the company, project and role", () => {
    const mail = renderProjectInviteEmail({
      companyName: "Studio One",
      projectTitle: "Summer campaign",
      permission: "REVIEWER",
      locale: "en",
      expiresInDays: 14,
    });

    expect(mail.subject).toBe(
      "Studio One invited you to a project team on ON-SET",
    );
    expect(mail.text).toContain("Studio One");
    expect(mail.text).toContain("“Summer campaign”");
    expect(mail.text).toContain("to review applicants");
    expect(mail.text).toContain("stays open for 14 days");
    expect(mail.text).toContain("safely ignore");
    expect(mail.html).toContain('lang="en"');
    expect(mail.html).toContain('dir="ltr"');
  });

  it("renders Arabic, right-to-left, with the counted day noun", () => {
    const mail = renderProjectInviteEmail({
      companyName: "Studio One",
      projectTitle: "Summer campaign",
      permission: "EDITOR",
      locale: "ar",
      expiresInDays: 14,
    });

    expect(mail.subject).toContain("Studio One");
    expect(mail.text).toContain("«Summer campaign»");
    expect(mail.text).toContain("بصلاحية إدارة الكاستنج");
    expect(mail.text).toContain("14 يوم");
    expect(mail.html).toContain('lang="ar"');
    expect(mail.html).toContain('dir="rtl"');
  });

  it("carries no link at all (the invite is answered in the app)", () => {
    const mail = renderProjectInviteEmail({
      companyName: "Studio One",
      projectTitle: "Summer campaign",
      permission: "VIEWER",
      locale: "en",
      expiresInDays: 14,
    });
    expect(mail.html).not.toMatch(/href=/i);
    expect(mail.text).not.toMatch(/https?:\/\//i);
  });

  it("HTML-escapes the producer's text and folds it to one line", () => {
    const mail = renderProjectInviteEmail({
      companyName: 'Evil <b>"Co"</b>',
      projectTitle: "Line one\r\nBcc: someone",
      permission: "VIEWER",
      locale: "en",
      expiresInDays: 14,
    });
    expect(mail.html).not.toContain("<b>");
    expect(mail.html).toContain("&lt;b&gt;&quot;Co&quot;&lt;/b&gt;");
    expect(mail.subject).not.toMatch(/[\r\n]/);
    expect(mail.text).toContain("“Line one Bcc: someone”");
  });

  it("hides contact details a producer typed into the company or title", () => {
    const mail = renderProjectInviteEmail({
      companyName: "Call 01012345678",
      projectTitle: "Shoot, see www.example-casting.com",
      permission: "VIEWER",
      locale: "en",
      expiresInDays: 14,
    });
    expect(mail.text).not.toContain("01012345678");
    expect(mail.html).not.toContain("01012345678");
    expect(mail.text).not.toContain("example-casting.com");
    expect(mail.subject).not.toContain("01012345678");
  });

  it("drops invisible and direction-changing characters from the producer's text", () => {
    const mail = renderProjectInviteEmail({
      companyName: "Nile\u202E oC\u202C\u200B Pictures\u0007",
      projectTitle: "\u2067Spring\u2069 \uFEFFshoot\u061C",
      permission: "VIEWER",
      locale: "en",
      expiresInDays: 14,
    });
    for (const out of [mail.subject, mail.text, mail.html]) {
      expect(out).not.toMatch(
        /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u061C\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/,
      );
    }
    expect(mail.subject).toContain("Nile oC Pictures");
    expect(mail.text).toContain("“Spring shoot”");
  });

  it.each(["en", "ar"] as const)(
    "leaves the title out until moderation has passed it (%s)",
    (locale) => {
      const mail = renderProjectInviteEmail({
        companyName: "Nile Pictures",
        projectTitle: null,
        permission: "EDITOR",
        locale,
        expiresInDays: 14,
      });
      expect(mail.text).toContain("Nile Pictures");
      expect(mail.text).not.toMatch(/[“«]/);
      expect(mail.html).not.toMatch(/[“«]/);
      expect(mail.text).not.toContain("null");
    },
  );
});
