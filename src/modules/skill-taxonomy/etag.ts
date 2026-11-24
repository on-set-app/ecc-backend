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
