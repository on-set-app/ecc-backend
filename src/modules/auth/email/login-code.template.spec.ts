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
    expect(mail.text).toContain("5 دقايق");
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
    [10, "10 دقايق"],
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

  // Round 4 set 2: an address with no account gets "create your account"
  // copy; an existing one (or an omitted purpose) keeps the sign-in copy.
  describe("purpose", () => {
    it("keeps the sign-in copy when purpose is SIGN_IN or omitted", () => {
      for (const purpose of ["SIGN_IN", undefined] as const) {
        const en = renderLoginCodeEmail({
          code: "482913",
          locale: "en",
          expiresInMinutes: 5,
          purpose,
        });
        expect(en.subject).toBe("Your ON-SET sign-in code: 482913");
        expect(en.text.split("\n")[0]).toBe("Your ON-SET sign-in code:");

        const ar = renderLoginCodeEmail({
          code: "482913",
          locale: "ar",
          expiresInMinutes: 5,
          purpose,
        });
        expect(ar.subject).toBe("كود دخول ON-SET: 482913");
        expect(ar.text.split("\n")[0]).toBe("ده كود الدخول لحسابك على ON-SET:");
      }
    });

    it("uses the create-your-account copy in English for SIGN_UP", () => {
      const mail = renderLoginCodeEmail({
        code: "482913",
        locale: "en",
        expiresInMinutes: 5,
        purpose: "SIGN_UP",
      });

      expect(mail.subject).toBe(
        "Your code to create your ON-SET account: 482913",
      );
      expect(mail.text.split("\n")[0]).toBe(
        "Your code to create your ON-SET account:",
      );
      expect(mail.text).not.toContain("sign-in");
      // The expiry stays the normal one the caller passes.
      expect(mail.text).toContain("expires in 5 minutes");
      expect(mail.html).toContain(
        "<title>Your code to create your ON-SET account: 482913</title>",
      );
      expect(mail.html).toContain('dir="ltr"');
    });

    it("uses the create-your-account copy in Arabic for SIGN_UP", () => {
      const mail = renderLoginCodeEmail({
        code: "482913",
        locale: "ar",
        expiresInMinutes: 5,
        purpose: "SIGN_UP",
      });

      expect(mail.subject).toBe("كود إنشاء حساب ON-SET: 482913");
      expect(mail.text.split("\n")[0]).toBe("ده كود إنشاء حسابك على ON-SET:");
      expect(mail.text).not.toContain("كود الدخول");
      expect(mail.text).toContain("5 دقايق");
      expect(mail.html).toContain('dir="rtl"');
      expect(mail.html).toMatch(/<[^>]+dir="ltr"[^>]*>482913</);
    });
  });
});
