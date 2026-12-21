import type { AppConfigService } from "../../../config/config.service";

import { RESEND_API_BASE, ResendEmailService } from "./resend-email.service";

function makeConfig(apiKey: string | null = "re_key") {
  return {
    email: {
      provider: "resend",
      resendApiKey: apiKey ?? undefined,
      from: "ON-SET <no-reply@on-set.app>",
    },
  } as unknown as AppConfigService;
}

function mockFetch(status = 200, body = '{"id":"em_1"}') {
  const fetchMock = jest
    .fn()
    .mockResolvedValue({ ok: status < 400, status, text: async () => body });
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

describe("ResendEmailService.sendLoginCode", () => {
  it("POSTs one email to Resend with Bearer auth, from the configured sender", async () => {
    const fetchMock = mockFetch();
    const service = new ResendEmailService(makeConfig());

    await service.sendLoginCode({
      to: "james@demo.on-set.app",
      code: "482913",
      locale: "en",
      expiresInMinutes: 5,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${RESEND_API_BASE}/emails`);
    expect(init.method).toBe("POST");
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer re_key");
    expect(headers["Content-Type"]).toBe("application/json");
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(body.from).toBe("ON-SET <no-reply@on-set.app>");
    expect(body.to).toEqual(["james@demo.on-set.app"]);
    expect(body.subject).toContain("482913");
    expect(body.text).toContain("482913");
    expect(body.html).toContain("482913");
  });

  it("renders the template in the requested locale", async () => {
    const fetchMock = mockFetch();
    const service = new ResendEmailService(makeConfig());

    await service.sendLoginCode({
      to: "a@b.co",
      code: "111111",
      locale: "ar",
      expiresInMinutes: 5,
    });

    const body = JSON.parse(
      (fetchMock.mock.calls[0] as [string, RequestInit])[1].body as string,
    ) as { html: string };
    expect(body.html).toContain('lang="ar"');
  });

  // Round 4 set 2: the purpose reaches the template.
  it("sends the create-your-account copy for a SIGN_UP code", async () => {
    const fetchMock = mockFetch();
    const service = new ResendEmailService(makeConfig());

    await service.sendLoginCode({
      to: "a@b.co",
      code: "222222",
      locale: "en",
      expiresInMinutes: 5,
      purpose: "SIGN_UP",
    });

    const body = JSON.parse(
      (fetchMock.mock.calls[0] as [string, RequestInit])[1].body as string,
    ) as { subject: string };
    expect(body.subject).toBe(
      "Your code to create your ON-SET account: 222222",
    );
  });

  it("throws when Resend refuses, so the caller never claims a code was sent", async () => {
    mockFetch(422, '{"message":"domain not verified"}');
    const service = new ResendEmailService(makeConfig());

    await expect(
      service.sendLoginCode({
        to: "a@b.co",
        code: "111111",
        locale: "en",
        expiresInMinutes: 5,
      }),
    ).rejects.toThrow(/422/);
  });

  it("throws when no API key is configured", async () => {
    mockFetch();
    const service = new ResendEmailService(makeConfig(null));

    await expect(
      service.sendLoginCode({
        to: "a@b.co",
        code: "111111",
        locale: "en",
        expiresInMinutes: 5,
      }),
    ).rejects.toThrow(/RESEND_API_KEY/);
  });
});

describe("ResendEmailService.sendPasswordReset", () => {
  const LINK = "https://on-set.app/reset-password?token=AbC_-123";

  it("POSTs the reset email with the link, in the requested locale", async () => {
    const fetchMock = mockFetch();
    const service = new ResendEmailService(makeConfig());

    await service.sendPasswordReset({
      to: "mona@example.com",
      link: LINK,
      locale: "ar",
      expiresInMinutes: 60,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${RESEND_API_BASE}/emails`);
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(body.to).toEqual(["mona@example.com"]);
    expect(body.subject).toBe("تغيير كلمة السر لحسابك على ON-SET");
    expect(body.text).toContain(LINK);
    expect(body.html).toContain('lang="ar"');
  });

  it("throws when Resend refuses, without the link in the error", async () => {
    mockFetch(500, '{"message":"down"}');
    const service = new ResendEmailService(makeConfig());

    const err = await service
      .sendPasswordReset({
        to: "a@b.co",
        link: LINK,
        locale: "en",
        expiresInMinutes: 60,
      })
      .catch((e: unknown) => e as Error);

    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/500/);
    expect((err as Error).message).not.toContain("AbC_-123");
  });
});

describe("ResendEmailService.sendProjectInvite (UX phase B6)", () => {
  it("POSTs the invite email in the requested locale", async () => {
    const fetchMock = mockFetch();
    const service = new ResendEmailService(makeConfig());

    await service.sendProjectInvite({
      to: "new@example.com",
      companyName: "Studio One",
      projectTitle: "Summer campaign",
      permission: "EDITOR",
      locale: "en",
      expiresInDays: 14,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${RESEND_API_BASE}/emails`);
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(body.to).toEqual(["new@example.com"]);
    expect(body.subject).toBe(
      "Studio One invited you to a project team on ON-SET",
    );
    expect(body.html).toContain('lang="en"');
  });

  it("throws when Resend refuses", async () => {
    mockFetch(500, '{"message":"down"}');
    const service = new ResendEmailService(makeConfig());

    await expect(
      service.sendProjectInvite({
        to: "a@b.co",
        companyName: "Studio One",
        projectTitle: "Summer campaign",
        permission: "VIEWER",
        locale: "ar",
        expiresInDays: 14,
      }),
    ).rejects.toThrow(/500/);
  });
});
