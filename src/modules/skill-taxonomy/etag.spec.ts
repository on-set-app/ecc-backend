import { ifNoneMatchHits } from "./etag";

const ETAG = '"skills-r4"';

describe("ifNoneMatchHits", () => {
  it.each([
    ['"skills-r4"', true],
    ['W/"skills-r4"', true],
    ['"skills-r3", "skills-r4"', true],
    ["*", true],
    ['"skills-r3"', false],
    ["skills-r4", false],
    ["", false],
  ])("%s → %s", (header, hit) => {
    expect(ifNoneMatchHits(header, ETAG)).toBe(hit);
  });

  it("misses when the header is absent", () => {
    expect(ifNoneMatchHits(undefined, ETAG)).toBe(false);
  });
});
