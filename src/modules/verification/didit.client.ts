import { Injectable, ServiceUnavailableException } from "@nestjs/common";
import { z } from "zod";
import { AppConfigService } from "../../config/config.service";

export const DiditStatus = z.enum([
  "Not Started",
  "In Progress",
  "Approved",
  "Declined",
  "In Review",
  "Resubmitted",
  "Expired",
  "Abandoned",
  "Kyc Expired",
  "Awaiting User",
]);
const HostedUrl = z
  .string()
  .url()
  .refine((value) => {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.hostname === "verify.didit.me" &&
      !url.username &&
      !url.password
    );
  });
const Decision = z.object({
  session_id: z.string().uuid(),
  workflow_id: z.string().uuid(),
  vendor_data: z.string(),
  status: DiditStatus,
  session_url: HostedUrl.nullish(),
  expires_at: z.string().datetime({ offset: true }).nullish(),
});
const Session = Decision.extend({
  url: HostedUrl,
  expires_at: z.string().datetime({ offset: true }),
});

@Injectable()
export class DiditClient {
  constructor(private readonly config: AppConfigService) {}

  async create(userId: string, language: string, requestId: string) {
    return Session.parse(
      await this.request("/v3/session/", {
        method: "POST",
        headers: { "Idempotency-Key": requestId },
        body: JSON.stringify({
          workflow_id: this.config.didit.workflowId,
          vendor_data: userId,
          language,
        }),
      }),
    );
  }

  async decision(sessionId: string) {
    return Decision.parse(
      await this.request(
        `/v3/session/${encodeURIComponent(sessionId)}/decision/`,
      ),
    );
  }

  private async request(
    path: string,
    init: RequestInit = {},
  ): Promise<unknown> {
    try {
      const response = await fetch(`https://verification.didit.me${path}`, {
        ...init,
        headers: {
          "x-api-key": this.config.didit.apiKey!,
          "Content-Type": "application/json",
          ...init.headers,
        },
        signal: AbortSignal.timeout(8_000),
      });
      if (!response.ok) throw new Error("Provider unavailable");
      return await response.json();
    } catch {
      // Never attach provider response bodies: they can contain identity/biometric data.
      throw new ServiceUnavailableException(
        "Identity verification is temporarily unavailable. Please try again.",
      );
    }
  }
}
