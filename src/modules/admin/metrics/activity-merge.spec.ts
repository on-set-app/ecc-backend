import type { ActivityItem } from "@shared";

import { mergeActivity } from "./activity-merge";

function item(id: string, at: string): ActivityItem {
  return {
    id,
    kind: "application",
    at,
    actor: null,
    target: null,
    action: null,
    tag: null,
    typeKey: null,
    subject: null,
  };
}

describe("mergeActivity", () => {
  it("merges sources newest first", () => {
    const feed = mergeActivity(
      [
        [item("a:1", "2026-11-10T10:00:00.000Z")],
        [
          item("b:1", "2026-11-10T11:00:00.000Z"),
          item("b:2", "2026-11-10T09:00:00.000Z"),
        ],
      ],
      10,
    );
    expect(feed.items.map((i) => i.id)).toEqual(["b:1", "a:1", "b:2"]);
    expect(feed.nextBefore).toBeNull();
  });

  it("breaks timestamp ties by id, so the order is stable across polls", () => {
    const at = "2026-11-10T10:00:00.000Z";
    const feed = mergeActivity([[item("a:1", at)], [item("b:1", at)]], 10);
    expect(feed.items.map((i) => i.id)).toEqual(["b:1", "a:1"]);
  });

  it("slices to the limit and points at the last item", () => {
    const feed = mergeActivity(
      [
        [
          item("a:1", "2026-11-10T12:00:00.000Z"),
          item("a:2", "2026-11-10T08:00:00.000Z"),
        ],
        [
          item("b:1", "2026-11-10T11:00:00.000Z"),
          item("b:2", "2026-11-10T07:00:00.000Z"),
        ],
      ],
      2,
    );
    expect(feed.items.map((i) => i.id)).toEqual(["a:1", "b:1"]);
    expect(feed.nextBefore).toBe("2026-11-10T11:00:00.000Z");
  });

  it("says more may exist when one source came back full", () => {
    const feed = mergeActivity(
      [
        [
          item("a:1", "2026-11-10T12:00:00.000Z"),
          item("a:2", "2026-11-10T11:00:00.000Z"),
        ],
        [],
      ],
      2,
    );
    expect(feed.items).toHaveLength(2);
    expect(feed.nextBefore).toBe("2026-11-10T11:00:00.000Z");
  });

  it("is the end when every source came back short", () => {
    const feed = mergeActivity(
      [[item("a:1", "2026-11-10T12:00:00.000Z")], []],
      2,
    );
    expect(feed.nextBefore).toBeNull();
  });

  it("does not mutate its inputs", () => {
    const source = [
      item("a:2", "2026-11-10T08:00:00.000Z"),
      item("a:1", "2026-11-10T12:00:00.000Z"),
    ];
    mergeActivity([source], 5);
    expect(source.map((i) => i.id)).toEqual(["a:2", "a:1"]);
  });
});
