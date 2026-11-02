import { EventEmitter2 } from "@nestjs/event-emitter";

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
