import { VersioningType, type INestApplication } from "@nestjs/common";
import { Test, type TestingModuleBuilder } from "@nestjs/testing";

import { AppModule } from "../../src/app.module";
import { registerClientLinkRequestLimits } from "../../src/modules/client-link/client-link.middleware";
import type { AccountCodePurpose } from "@prisma/client";

import {
  EMAIL_PORT,
  type AccountCodeEmail,
  type EmailPort,
  type LoginCodeEmail,
  type ProjectInviteEmail,
} from "../../src/modules/auth/ports/email.port";

/** Records every email (login code, account code, team invite) instead of sending it. */
export class CapturingEmail implements EmailPort {
  private readonly sent: LoginCodeEmail[] = [];
  private readonly accountCodes: AccountCodeEmail[] = [];
  private readonly projectInvites: ProjectInviteEmail[] = [];
  private failures = 0;
  private accountCodeDelayMs = 0;

  async sendAccountCode(message: AccountCodeEmail): Promise<void> {
    if (this.failures > 0) {
      this.failures -= 1;
      throw new Error("simulated delivery failure");
    }
    const delay = this.accountCodeDelayMs;
    this.accountCodeDelayMs = 0;
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
    this.accountCodes.push(message);
  }

  /** Make the next account-code email take `ms` to send, as a slow provider would. */
  delayNextAccountCode(ms: number): void {
    this.accountCodeDelayMs = ms;
  }

  /** Every account-code email of `purpose` sent to `email`, oldest first. */
  accountCodesFor(
    email: string,
    purpose: AccountCodePurpose,
  ): AccountCodeEmail[] {
    const key = email.trim().toLowerCase();
    return this.accountCodes.filter(
      (m) => m.to === key && m.purpose === purpose,
    );
  }

  /** The code of the last account-code email of `purpose` sent to `email`. */
  lastAccountCodeFor(email: string, purpose: AccountCodePurpose): string {
    const last = this.accountCodesFor(email, purpose).at(-1);
    if (!last) {
      throw new Error(`No ${purpose} code captured for ${email}`);
    }
    return last.code;
  }

  async sendLoginCode(message: LoginCodeEmail): Promise<void> {
    if (this.failures > 0) {
      this.failures -= 1;
      throw new Error("simulated delivery failure");
    }
    this.sent.push(message);
  }

  async sendProjectInvite(message: ProjectInviteEmail): Promise<void> {
    if (this.failures > 0) {
      this.failures -= 1;
      throw new Error("simulated delivery failure");
    }
    this.projectInvites.push(message);
  }

  /** UX phase B6: every team invite email sent to `email`, oldest first. */
  projectInvitesFor(email: string): ProjectInviteEmail[] {
    const key = email.trim().toLowerCase();
    return this.projectInvites.filter((m) => m.to === key);
  }

  /** Make the next send throw, as a refused delivery would. */
  failNext(): void {
    this.failures += 1;
  }

  lastFor(email: string): LoginCodeEmail {
    const key = email.trim().toLowerCase();
    const found = [...this.sent].reverse().find((m) => m.to === key);
    if (!found) {
      throw new Error(`No login code captured for ${email}`);
    }
    return found;
  }

  lastCodeFor(email: string): string {
    return this.lastFor(email).code;
  }

  countFor(email: string): number {
    const key = email.trim().toLowerCase();
    return this.sent.filter((m) => m.to === key).length;
  }

  clear(): void {
    this.sent.length = 0;
    this.accountCodes.length = 0;
    this.projectInvites.length = 0;
    this.failures = 0;
    this.accountCodeDelayMs = 0;
  }
}

export interface TestApp {
  readonly app: INestApplication;
  readonly email: CapturingEmail;
  close(): Promise<void>;
}

/**
 * Boot the real app. `configure` may add provider overrides on top of the
 * capturing email port (e.g. a query-counting Prisma client).
 */
export async function createTestApp(
  configure: (builder: TestingModuleBuilder) => TestingModuleBuilder = (b) => b,
): Promise<TestApp> {
  const email = new CapturingEmail();

  const moduleRef = await configure(
    Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(EMAIL_PORT)
      .useValue(email),
  ).compile();

  const app = moduleRef.createNestApplication({ logger: false, rawBody: true });
  // As main.ts: the /p body cap runs before the body parsers (added at init).
  registerClientLinkRequestLimits(app);
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: "1" });
  await app.init();

  return {
    app,
    email,
    close: async () => {
      await app.close();
    },
  };
}
