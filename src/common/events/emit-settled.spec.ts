import { EventEmitter2 } from "@nestjs/event-emitter";

import { afterEventSettled } from "./after-event-settled";
import { emitSettled } from "./emit-settled";

describe("emitSettled", () => {
  it("resolves only after every async listener has finished", async () => {
    const events = new EventEmitter2();
    const done: string[] = [];
    events.on("thing.happened", async () => {
      await new Promise((r) => setTimeout(r, 10));
      done.push("slow");
    });
    events.on("thing.happened", async () => {
      done.push("fast");
    });

    await emitSettled(events, "thing.happened", { id: 1 });

    expect(done.sort()).toEqual(["fast", "slow"]);
  });

  it("never rejects when an async listener fails", async () => {
    const events = new EventEmitter2();
    events.on("thing.happened", async () => {
      throw new Error("listener blew up");
    });

    await expect(
      emitSettled(events, "thing.happened", {}),
    ).resolves.toBeUndefined();
  });

  it("never rejects when a listener throws synchronously", async () => {
    const events = new EventEmitter2();
    events.on("thing.happened", () => {
      throw new Error("sync failure");
    });
    await expect(
      emitSettled(events, "thing.happened", {}),
    ).resolves.toBeUndefined();
  });
});

// =============================================================================
// Round 4 C1 follow-up — work deferred until the event has settled.
// -----------------------------------------------------------------------------
// emitAsync runs an event's listeners concurrently. A push whose badge counts
// threads must wait for the listener that writes the thread, so the push is
// handed to afterEventSettled and runs once EVERY listener has finished.
// =============================================================================

describe("afterEventSettled", () => {
  it("runs the task at once outside an event", async () => {
    const done: string[] = [];

    await afterEventSettled(async () => {
      done.push("task");
    });

    expect(done).toEqual(["task"]);
  });

  it("inside emitSettled, runs the task after every listener has finished", async () => {
    const events = new EventEmitter2();
    const order: string[] = [];
    let notifierDone!: () => void;
    const gate = new Promise<void>((resolve) => (notifierDone = resolve));
    events.on("thing.happened", async () => {
      await afterEventSettled(async () => {
        order.push("push");
      });
      order.push("notifier done");
      notifierDone();
    });
    // Finishes strictly after the notifier: the worst case for a badge.
    events.on("thing.happened", async () => {
      await gate;
      order.push("thread written");
    });

    await emitSettled(events, "thing.happened", {});

    expect(order).toEqual(["notifier done", "thread written", "push"]);
  });

  it("defers a nested event's tasks until the outermost event settles", async () => {
    const events = new EventEmitter2();
    const order: string[] = [];
    let innerDone!: () => void;
    const gate = new Promise<void>((resolve) => (innerDone = resolve));
    events.on("inner.happened", async () => {
      await afterEventSettled(async () => {
        order.push("inner push");
      });
    });
    events.on("outer.happened", async () => {
      await emitSettled(events, "inner.happened", {});
      order.push("inner emitted");
      innerDone();
    });
    events.on("outer.happened", async () => {
      await gate;
      order.push("outer side effect");
    });

    await emitSettled(events, "outer.happened", {});

    expect(order).toEqual(["inner emitted", "outer side effect", "inner push"]);
  });

  it("runs every task even when one fails, and never rejects", async () => {
    const events = new EventEmitter2();
    const done: string[] = [];
    events.on("thing.happened", async () => {
      await afterEventSettled(async () => {
        throw new Error("push blew up");
      });
      await afterEventSettled(async () => {
        done.push("second");
      });
    });

    await expect(
      emitSettled(events, "thing.happened", {}),
    ).resolves.toBeUndefined();
    expect(done).toEqual(["second"]);
  });

  it("runs the tasks before emitSettled resolves", async () => {
    const events = new EventEmitter2();
    const done: string[] = [];
    events.on("thing.happened", async () => {
      await afterEventSettled(async () => {
        await new Promise((r) => setTimeout(r, 5));
        done.push("task");
      });
    });

    await emitSettled(events, "thing.happened", {});

    expect(done).toEqual(["task"]);
  });
});
