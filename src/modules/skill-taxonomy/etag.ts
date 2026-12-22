import { createHash } from "node:crypto";

import { SKILL_LEVEL_SCALES, type SkillLevelScaleView } from "@shared";

/**
 * UX phase B3a: a short hash of the level scales a read serves, for the
 * ETag (skillTaxonomyEtag). The scales live in code, not in the revision.
 */
export function levelScalesTag(
  scales: readonly SkillLevelScaleView[] = SKILL_LEVEL_SCALES,
): string {
  return createHash("sha256")
    .update(JSON.stringify(scales))
    .digest("hex")
    .slice(0, 8);
}

/** UX phase B3a: the tag of the scales this build serves. */
export const LEVEL_SCALES_TAG = levelScalesTag();

/**
 * RFC 9110 If-None-Match for a GET: weak comparison, any listed tag or `*`.
 * A proxy that compresses the body may weaken the tag (W/"…"), so the weak
 * form must still hit.
 */
export function ifNoneMatchHits(
  header: string | undefined,
  etag: string,
): boolean {
  if (!header) return false;
  return header
    .split(",")
    .map((tag) => tag.trim())
    .some((tag) => tag === "*" || tag.replace(/^W\//, "") === etag);
}
