import { renderLoginCodeEmail } from "./login-code.template";

describe("renderLoginCodeEmail", () => {
  it("renders Arabic, right-to-left, with the code in the subject", () => {
    const mail = renderLoginCodeEmail({
      code: "482913",
      locale: "ar",
      expiresInMinutes: 5,
    });

    expect(mail.subject).toContain("482913");
    expect(mail.subject).toContain("ON-SET");
    expect(mail.text).toContain("482913");
    expect(mail.text).toContain("5 دقائق");
    expect(mail.html).toContain('dir="rtl"');
    expect(mail.html).toContain('lang="ar"');
    expect(mail.html).toContain("482913");
  });

  it("renders English, left-to-right", () => {
    const mail = renderLoginCodeEmail({
      code: "482913",
      locale: "en",
      expiresInMinutes: 5,
    });

    expect(mail.subject).toBe("Your ON-SET sign-in code: 482913");
    expect(mail.text).toContain("5 minutes");
    expect(mail.html).toContain('dir="ltr"');
    expect(mail.html).toContain('lang="en"');
  });

  it.each([
    [1, "دقيقة واحدة"],
    [2, "دقيقتين"],
    [10, "10 دقائق"],
    [15, "15 دقيقة"],
  ])("uses the Arabic plural form for %i minutes", (minutes, phrase) => {
    const mail = renderLoginCodeEmail({
      code: "000000",
      locale: "ar",
      expiresInMinutes: minutes,
    });
    expect(mail.text).toContain(phrase);
  });

  it("uses the English singular for one minute", () => {
    const mail = renderLoginCodeEmail({
      code: "000000",
      locale: "en",
      expiresInMinutes: 1,
    });
    expect(mail.text).toContain("1 minute.");
  });

  it("keeps the code a left-to-right island inside Arabic text", () => {
    const mail = renderLoginCodeEmail({
      code: "123456",
      locale: "ar",
      expiresInMinutes: 5,
    });
    expect(mail.html).toMatch(/<[^>]+dir="ltr"[^>]*>123456</);
  });
});
