import type { AppConfigService } from "../../../config/config.service";

import {
  TWILIO_API_BASE,
  TwilioSmsService,
  otpMessageBody,
} from "./twilio-sms.service";

function makeConfig(
  overrides: Partial<{
    from?: string;
    messagingServiceSid?: string;
    accountSid?: string;
    authToken?: string;
  }> = {},
) {
  const sms = {
    provider: "twilio",
    from: "ONSET",
    twilio: {
      accountSid: "ACxxx",
      authToken: "tok",
      messagingServiceSid: undefined,
      ...overrides,
    },
    ...(overrides.from !== undefined ? { from: overrides.from } : {}),
  };
  return { sms } as unknown as AppConfigService;
}

function mockFetch(status = 201, body = "{}") {
  const fetchMock = jest
    .fn()
    .mockResolvedValue({ ok: status < 400, status, text: async () => body });
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

describe("TwilioSmsService.sendOtp", () => {
  it("POSTs the message to the account's Messages resource with Basic auth", async () => {
    const fetchMock = mockFetch();
    await new TwilioSmsService(makeConfig()).sendOtp("+201012345678", "123456");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${TWILIO_API_BASE}/Accounts/ACxxx/Messages.json`);
    expect((init.headers as Record<string, string>).Authorization).toBe(
      `Basic ${Buffer.from("ACxxx:tok").toString("base64")}`,
    );
    const form = init.body as URLSearchParams;
    expect(form.get("To")).toBe("+201012345678");
    expect(form.get("From")).toBe("ONSET");
    expect(form.get("Body")).toBe(otpMessageBody("123456"));
  });

  it("prefers a Messaging Service SID over a plain sender", async () => {
    const fetchMock = mockFetch();
    await new TwilioSmsService(
      makeConfig({ messagingServiceSid: "MGyyy" }),
    ).sendOtp("+2010", "1");
    const form = (fetchMock.mock.calls[0] as [string, RequestInit])[1]
      .body as URLSearchParams;
    expect(form.get("MessagingServiceSid")).toBe("MGyyy");
    expect(form.get("From")).toBeNull();
  });

  it("throws when Twilio refuses, so the OTP request does not pretend to succeed", async () => {
    mockFetch(401, '{"message":"Authenticate"}');
    await expect(
      new TwilioSmsService(makeConfig()).sendOtp("+2010", "1"),
    ).rejects.toThrow("Twilio responded 401");
  });

  it("throws before calling Twilio when credentials are missing", async () => {
    const fetchMock = mockFetch();
    await expect(
      new TwilioSmsService(makeConfig({ accountSid: undefined })).sendOtp(
        "+2010",
        "1",
      ),
    ).rejects.toThrow("not configured");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("carries the code in both languages", () => {
    expect(otpMessageBody("987654")).toContain("ON-SET code: 987654");
    expect(otpMessageBody("987654")).toContain("رمز ON-SET: 987654");
  });
});
