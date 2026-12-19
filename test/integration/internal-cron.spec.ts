import { VersioningType, type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";

import { AppModule } from "../../src/app.module";
import { CronLockService } from "../../src/infra/cron/cron-lock.service";
import { EMAIL_PORT } from "../../src/modules/auth/ports/email.port";
import { CRON_ID_TOKEN_VERIFIER } from "../../src/modules/cron/cron.tokens";
import { CapturingEmail } from "../helpers/test-app";

// POST /v1/internal/cron/:name, end to end: guard, dispatcher, the real
// Postgres advisory lock and a real sweep. Google's token check is replaced
// by a fake that accepts one token string, so no network is involved.

const AUDIENCE = "https://api-test.a.run.app";
const INVOKER = "scheduler@onset-test.iam.gserviceaccount.com";
const GOOD_TOKEN = "scheduler-token";
const OTHER_ACCOUNT_TOKEN = "other-account-token";

const fakeVerifier = {
  verifyIdToken: async ({
    idToken,
    audience,
  }: {
    idToken: string;
    audience: string;
  }) => {
    if (audience !== AUDIENCE) throw new Error("Wrong recipient");
    if (idToken === GOOD_TOKEN) {
      return { getPayload: () => ({ email: INVOKER, email_verified: true }) };
    }
    if (idToken === OTHER_ACCOUNT_TOKEN) {
      return {
        getPayload: () => ({
          email: "intruder@onset-test.iam.gserviceaccount.com",
          email_verified: true,
        }),
      };
    }
    throw new Error("Invalid token signature");
  },
};

describe("internal cron endpoint", () => {
  let app: INestApplication;
  const saved = {
    audience: process.env.CRON_OIDC_AUDIENCE,
    invoker: process.env.CRON_INVOKER_EMAIL,
  };

  beforeAll(async () => {
    process.env.CRON_OIDC_AUDIENCE = AUDIENCE;
    process.env.CRON_INVOKER_EMAIL = INVOKER;
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(EMAIL_PORT)
      .useValue(new CapturingEmail())
      .overrideProvider(CRON_ID_TOKEN_VERIFIER)
      .useValue(fakeVerifier)
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.enableVersioning({ type: VersioningType.URI, defaultVersion: "1" });
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    process.env.CRON_OIDC_AUDIENCE = saved.audience;
    process.env.CRON_INVOKER_EMAIL = saved.invoker;
  });

  const post = (name: string, token?: string) => {
    const req = request(app.getHttpServer()).post(`/v1/internal/cron/${name}`);
    return token ? req.set("Authorization", `Bearer ${token}`) : req;
  };

  it("runs a sweep for Cloud Scheduler's service account", async () => {
    const res = await post("verification-retention", GOOD_TOKEN).expect(200);
    expect(res.body).toEqual({ job: "verification-retention", ran: true });
  });

  it("refuses a call without a token (401)", async () => {
    await post("shoot-day").expect(401);
  });

  it("refuses a token Google does not vouch for (401)", async () => {
    await post("shoot-day", "forged").expect(401);
  });

  it("refuses a valid token from another account (403)", async () => {
    await post("shoot-day", OTHER_ACCOUNT_TOKEN).expect(403);
  });

  it("answers 404 for an unknown job", async () => {
    await post("drop-tables", GOOD_TOKEN).expect(404);
    // Self-tape removed: its retention job is gone with it. Cloud Scheduler's
    // cron-tape-retention answers 404 until tofu removes it.
    await post("tape-retention", GOOD_TOKEN).expect(404);
  });

  it("lets exactly one of two overlapping runs of the same job work", async () => {
    const locks = app.get(CronLockService);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let entered!: () => void;
    const holding = new Promise<void>((resolve) => (entered = resolve));

    const first = locks.runExclusive(
      "booking-auto-complete",
      10_000,
      async () => {
        entered();
        await gate;
        return "first";
      },
    );
    await holding;
    const [second, http] = await Promise.all([
      locks.runExclusive("booking-auto-complete", 10_000, async () => "second"),
      post("booking-auto-complete", GOOD_TOKEN),
    ]);
    release();

    expect(await first).toEqual({ ran: true, value: "first" });
    expect(second).toEqual({ ran: false });
    expect(http.status).toBe(200);
    expect(http.body).toEqual({ job: "booking-auto-complete", ran: false });
  });
});
