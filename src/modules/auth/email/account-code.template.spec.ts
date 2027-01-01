import { renderAccountCodeEmail } from "./account-code.template";

describe("renderAccountCodeEmail", () => {
  it("renders the English reset email with the code in subject, text and html", () => {
    const mail = renderAccountCodeEmail({
      code: "048213",
      purpose: "PASSWORD_RESET",
      locale: "en",
      expiresInMinutes: 15,
    });

    expect(mail.subject).toBe("Your ON-SET password reset code: 048213");
    expect(mail.text).toContain("\n048213\n");
    expect(mail.text).toContain("expires in 15 minutes");
    expect(mail.text).toContain("update ON-SET");
    expect(mail.text).toContain("Your password stays the same");
    expect(mail.html).toContain('lang="en"');
    expect(mail.html).toContain('dir="ltr"');
    expect(mail.html).toContain(">048213<");
    expect(mail.html).not.toContain("href=");
  });

  it("renders the Arabic reset email right-to-left with the code kept left-to-right", () => {
    const mail = renderAccountCodeEmail({
      code: "048213",
      purpose: "PASSWORD_RESET",
      locale: "ar",
      expiresInMinutes: 15,
    });

    expect(mail.subject).toBe("كود تغيير كلمة السر على ON-SET: 048213");
    expect(mail.text).toContain("15 دقيقة");
    expect(mail.text).toContain("تحديث ON-SET");
    expect(mail.html).toContain('lang="ar"');
    expect(mail.html).toContain('dir="rtl"');
    expect(mail.html).toContain('dir="ltr">048213<');
  });

  it("renders the verification email without the update line", () => {
    const en = renderAccountCodeEmail({
      code: "777001",
      purpose: "EMAIL_VERIFICATION",
      locale: "en",
      expiresInMinutes: 15,
    });
    const ar = renderAccountCodeEmail({
      code: "777001",
      purpose: "EMAIL_VERIFICATION",
      locale: "ar",
      expiresInMinutes: 15,
    });

    expect(en.subject).toBe("Your ON-SET email confirmation code: 777001");
    expect(en.text).toContain("confirm the email address");
    expect(en.text).not.toContain("update ON-SET");
    expect(ar.subject).toBe("كود تأكيد الإيميل على ON-SET: 777001");
    expect(ar.text).not.toContain("تحديث ON-SET");
  });

  it("renders the account deletion email in both languages (Update 5)", () => {
    const en = renderAccountCodeEmail({
      code: "530912",
      purpose: "ACCOUNT_DELETION",
      locale: "en",
      expiresInMinutes: 15,
    });
    const ar = renderAccountCodeEmail({
      code: "530912",
      purpose: "ACCOUNT_DELETION",
      locale: "ar",
      expiresInMinutes: 15,
    });

    expect(en.subject).toBe("Your ON-SET account deletion code: 530912");
    expect(en.text).toContain("delete your ON-SET account");
    expect(en.text).toContain("don't enter this code");
    expect(en.text).not.toContain("update ON-SET");
    expect(ar.subject).toBe("كود تأكيد مسح الحساب على ON-SET: 530912");
    expect(ar.html).toContain('dir="rtl"');
    expect(ar.html).toContain('dir="ltr">530912<');
  });
});
