import { AsyncLocalStorage } from "node:async_hooks";

import { Logger } from "@nestjs/common";

// =============================================================================
// afterEventSettled — run work once the domain event being handled is done.
// -----------------------------------------------------------------------------
// `emitAsync` starts every listener of an event at once and they interleave.
// Most of the time that is fine, but a push's app-icon badge counts open
// threads with unread chat, and the thread for the same event (closed on
// reject/withdraw) is written by a DIFFERENT listener. Counted from inside
// the notification listener, the badge could land before that write and be
// off by one. (SYSTEM lines written for shortlist, booking and tape events
// never count toward the badge, so their timing does not matter to it.)
//
// So emitSettled runs each event inside a scope. A listener hands work to
// `afterEventSettled`; inside a scope it is queued and runs after EVERY
// listener of the event has finished (and before emitSettled resolves, so it
// still happens while the request holds the CPU). Outside a scope (a direct
// call from a request handler or a sweep) it runs at once.
//
// A nested emitSettled (a listener emitting another event) joins the
// outermost scope, so its queued work also waits for the outer event's
// listeners. Queued work is best-effort: each task is isolated and logged on
// failure, and never fails the emit.
// =============================================================================

type Task = () => unknown;

interface EventScope {
  readonly tasks: Task[];
}

const scopes = new AsyncLocalStorage<EventScope>();
const logger = new Logger("DomainEvents");

/** Queue `task` until the current event settles, or run it now if none. */
export async function afterEventSettled(task: Task): Promise<void> {
  const scope = scopes.getStore();
  if (scope) {
    scope.tasks.push(task);
    return;
  }
  await task();
}

/**
 * Run `emit` (the listeners) in a scope, then the work they queued. Used by
 * emitSettled only.
 */
export async function runInEventScope(
  emit: () => Promise<void>,
): Promise<void> {
  if (scopes.getStore()) {
    await emit();
    return;
  }
  const scope: EventScope = { tasks: [] };
  await scopes.run(scope, emit);
  // Out of the scope here: a task that emits starts its own.
  for (const task of scope.tasks) {
    try {
      await task();
    } catch (err) {
      logger.error(
        `Deferred work after an event failed: ${
          err instanceof Error ? err.message : String(err)
        }`,
        err instanceof Error ? err.stack : undefined,
      );
    }
  }
}
