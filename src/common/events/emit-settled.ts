import { Logger } from "@nestjs/common";
import type { EventEmitter2 } from "@nestjs/event-emitter";

import { runInEventScope } from "./after-event-settled";

// =============================================================================
// emitSettled — publish a domain event and wait for its listeners.
// -----------------------------------------------------------------------------
// On Cloud Run an instance has CPU only while a request is open, so a
// fire-and-forget `emit` whose async listeners (notification row, push,
// system message, thread close/reopen) are still running after the response
// gets frozen or lost. Every emit after a committed write therefore awaits
// `emitAsync`, so those side effects finish before the response.
//
// A listener failure must never fail the user's request: the write it reacts
// to has already committed. @OnEvent listeners already log and swallow their
// own errors (and Nest's suppressErrors wraps each one), so this catch is the
// last line: it logs and resolves.
//
// Call it only after the transaction commits, never inside one: a listener
// runs on its own connection and would wait on the transaction's row locks.
// =============================================================================

const logger = new Logger("DomainEvents");

export async function emitSettled(
  events: Pick<EventEmitter2, "emitAsync">,
  event: string,
  payload: unknown,
): Promise<void> {
  // Round 4 C1: work a listener defers with afterEventSettled (the push, so
  // its badge sees every listener's writes) runs once all of them finish.
  await runInEventScope(async () => {
    try {
      await events.emitAsync(event, payload);
    } catch (err) {
      logger.error(
        `Listener for ${event} failed: ${err instanceof Error ? err.message : String(err)}`,
        err instanceof Error ? err.stack : undefined,
      );
    }
  });
}
