import { Injectable, type OnApplicationShutdown } from "@nestjs/common";

import { closeSentry } from "./sentry";

/** On SIGTERM (enableShutdownHooks), flush Sentry before the process exits. */
@Injectable()
export class SentryShutdownHook implements OnApplicationShutdown {
  async onApplicationShutdown(): Promise<void> {
    await closeSentry();
  }
}
