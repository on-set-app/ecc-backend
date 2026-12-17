import { renderPasswordResetEmail } from "./password-reset.template";

const LINK = "https://on-set.app/reset-password?token=AbC_-123";

describe("renderPasswordResetEmail", () => {
  it("renders English, left-to-right, with the link in text and html", () => {
    const mail = renderPasswordResetEmail({
      link: LINK,
      locale: "en",
      expiresInMinutes: 60,
    });

    expect(mail.subject).toBe("Reset your ON-SET password");
    expect(mail.text).toContain(LINK);
    expect(mail.text).toContain("expires in 60 minutes");
    expect(mail.text).toContain("safely ignore");
    expect(mail.html).toContain('lang="en"');
    expect(mail.html).toContain('dir="ltr"');
    expect(mail.html).toContain(`href="${LINK}"`);
  });

  it("renders Arabic, right-to-left, with the link kept left-to-right", () => {
    const mail = renderPasswordResetEmail({
      link: LINK,
      locale: "ar",
      expiresInMinutes: 60,
    });

    expect(mail.subject).toBe("تغيير كلمة السر لحسابك على ON-SET");
    expect(mail.text).toContain(LINK);
    expect(mail.text).toContain("60 دقيقة");
    expect(mail.html).toContain('lang="ar"');
    expect(mail.html).toContain('dir="rtl"');
    expect(mail.html).toContain(`href="${LINK}"`);
  });

  it("HTML-escapes the link", () => {
    const mail = renderPasswordResetEmail({
      link: 'https://x.example/r?token=a"><script>',
      locale: "en",
      expiresInMinutes: 60,
    });
    expect(mail.html).not.toContain("<script>");
    expect(mail.html).toContain("&quot;&gt;&lt;script&gt;");
  });
});
