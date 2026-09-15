import { ValidationError } from "../errors/app-error";

import { buildPage, decodeCursor, encodeCursor } from "./cursor";

describe("cursor pagination", () => {
  describe("encode / decode", () => {
    it("round-trips a payload", () => {
      const encoded = encodeCursor({ id: "abc", sortValue: "z" });
      expect(decodeCursor(encoded)).toEqual({ id: "abc", sortValue: "z" });
    });

    it("returns undefined when input is absent", () => {
      expect(decodeCursor(undefined)).toBeUndefined();
    });

    it("throws ValidationError on garbage input", () => {
      expect(() => decodeCursor("not-base64url!!")).toThrow(ValidationError);
    });

    it("throws ValidationError when payload has no id", () => {
      const bad = Buffer.from(
        JSON.stringify({ sortValue: "z" }),
        "utf8",
      ).toString("base64url");
      expect(() => decodeCursor(bad)).toThrow(ValidationError);
    });
  });

  describe("buildPage", () => {
    it("returns hasNext=false when items <= limit", () => {
      const page = buildPage([{ id: "1" }, { id: "2" }], 5, (i) => ({
        id: i.id,
      }));
      expect(page.data).toHaveLength(2);
      expect(page.pageInfo.hasNext).toBe(false);
      expect(page.pageInfo.nextCursor).toBeNull();
    });

    it("returns hasNext=true and nextCursor when items exceed limit", () => {
      const items = [{ id: "1" }, { id: "2" }, { id: "3" }];
      const page = buildPage(items, 2, (i) => ({ id: i.id }));
      expect(page.data).toHaveLength(2);
      expect(page.pageInfo.hasNext).toBe(true);
      expect(page.pageInfo.nextCursor).not.toBeNull();

      const decoded = decodeCursor(page.pageInfo.nextCursor!);
      expect(decoded?.id).toBe("2");
    });
  });
});
