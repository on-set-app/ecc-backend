// =============================================================================
// Self-Tape Studio (ON-SET Phase 5) — numeric policy shared by both repos.
// Schema-coupled string limits (instructions/sides/decline reason) stay in
// dto/tape-request.ts next to the schemas that enforce them; this file holds
// the policy numbers the studio, the retention sweep and the slate all read.
// =============================================================================

// Per-request tape length cap, in seconds. The producer may set it when
// requesting; NULL in the database means "use the default", and the API
// always emits a RESOLVED value so no client has to know the default.
export const TAPE_LIMIT_SEC_DEFAULT = 60;
export const TAPE_LIMIT_SEC_MIN = 15;
// Hard ceiling, deliberately equal to MEDIA_MAX_VIDEO_DURATION_MS / 1000.
// A higher limit would let the studio record a take that the media presign
// then rejects — the failure would land after the recording, which is the
// worst possible moment to tell someone their audition is too long.
export const TAPE_LIMIT_SEC_MAX = 60;

// Shorter than this and it isn't a performance — the studio refuses to keep
// the take rather than letting someone submit a half-second misfire.
export const TAPE_MIN_TAKE_SEC = 6;

// How long a submitted tape's media stays in object storage, measured from
// submittedAt. The TapeRequest row survives expiry — only the bytes go.
export const TAPE_RETENTION_DAYS = 30;

// Lifetime of a signed streaming URL. Clients that hold a view longer than
// this must refetch the request rather than reusing a dead URL.
export const TAPE_STREAM_TTL_SECONDS = 900;

// Slots on the talent trust ladder rendered on the auto-slate card.
// Slot 4 (government ID) is unreachable until Phase 6 ships the talent
// verification flow — see buildVerifiedCount() for the current table.
export const TAPE_VERIFIED_LADDER_MAX = 4;

// Completeness score at which the "profile complete" trust slot fills.
export const TAPE_SLATE_COMPLETENESS_MIN = 80;

// Local take retention on the device, in days. The studio's copy quotes this
// number; if you change it, change the copy in the same commit.
export const TAPE_LOCAL_TAKE_RETENTION_DAYS = 7;
