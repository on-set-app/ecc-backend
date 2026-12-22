import { SKILL_LEVEL_SCALES, skillTaxonomyEtag } from "@shared";

import { ifNoneMatchHits, LEVEL_SCALES_TAG, levelScalesTag } from "./etag";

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

// UX phase B3a: the level scales live in code, so the ETag carries a tag of
// them; a phone holding other ladders misses and gets the new copy.
describe("levelScalesTag", () => {
  it("tags the served scales, 8 hex digits, stable", () => {
    expect(LEVEL_SCALES_TAG).toMatch(/^[0-9a-f]{8}$/);
    expect(levelScalesTag(SKILL_LEVEL_SCALES)).toBe(LEVEL_SCALES_TAG);
  });

  it("changes when any level changes", () => {
    const [first, ...rest] = SKILL_LEVEL_SCALES;
    const fewer = [{ ...first!, levels: first!.levels.slice(1) }, ...rest];
    const relabelled = [
      {
        ...first!,
        levels: first!.levels.map((level, index) =>
          index === 0
            ? { ...level, label: { ...level.label, en: "x" } }
            : level,
        ),
      },
      ...rest,
    ];
    expect(levelScalesTag(fewer)).not.toBe(LEVEL_SCALES_TAG);
    expect(levelScalesTag(relabelled)).not.toBe(LEVEL_SCALES_TAG);
  });

  it("puts the tag in the ETag, so the revision-only tag of an older build misses", () => {
    const etag = skillTaxonomyEtag(4, LEVEL_SCALES_TAG);
    expect(etag).toBe(`"skills-r4-l${LEVEL_SCALES_TAG}"`);
    expect(ifNoneMatchHits('"skills-r4"', etag)).toBe(false);
    expect(ifNoneMatchHits(etag, etag)).toBe(true);
    expect(skillTaxonomyEtag(4)).toBe('"skills-r4"');
  });
});
