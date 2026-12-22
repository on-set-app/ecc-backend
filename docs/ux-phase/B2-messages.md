# UX phase B2: messages (pin, reply, inbox filters, mark all read)

Backend branch `feat/ux-b2-messages`. Errors use the usual problem+json envelope (`code`, `status`,
`title`, `detail`, `params`). Shared types live in `src/shared/dto/messaging.ts` (exported from
`@shared`).

What changes:
- `POST /v1/threads/:id/pin` and `DELETE /v1/threads/:id/pin`: a per-person pin.
- `POST /v1/threads/:id/messages` takes `replyToMessageId`; every `MessageView` carries `replyTo`.
- `GET /v1/threads/me` takes `unread`, `pinned` and `q`, lists pinned threads first, and pages with a
  position cursor.
- `POST /v1/threads/mark-all-read`.
- `ThreadView` gains `pinned` and `pinnedAt`.
- New error code `REPLY_TARGET_INVALID` (400) and enum `ReplyTargetRefusalReasonValues`.
- A talent no longer sees the thread of their rejected application in any list, search, filter,
  count or mark-all-read (they already got 404 opening it).
- Migrations `20261221110000_ux_b2_messages`, `20261221110100_ux_b2_message_reply_validate` and
  `20261221110200_ux_b2_message_body_trgm` (additive).

## Who can call

Every route is AUTH scope, as the rest of messaging:

| caller | answer |
|---|---|
| no token | 401 `UNAUTHORIZED` |
| an ADMIN token | 403 `FORBIDDEN` |
| a user with neither a talent nor a producer profile | 403 `FORBIDDEN` |
| a suspended account, on POST / DELETE | 403 `ACCOUNT_SUSPENDED` |
| not a participant of the thread (unknown id, another talent's or producer's thread) | 404 `NOT_FOUND` |
| the talent of a REJECTED application (unchanged rule; see "Talent of a rejected application") | 404 `NOT_FOUND` |

## Data

```prisma
model Thread {
  // ...
  talentPinnedAt   DateTime?   // null = not pinned
  producerPinnedAt DateTime?
  @@index([talentId, talentPinnedAt])
  @@index([producerId, producerPinnedAt])
}

model Message {
  // ...
  replyToId String?   // → Message.id, ON DELETE SET NULL; the API calls it replyToMessageId
  @@index([replyToId])
}
```

Plus one index Prisma's schema cannot declare (Prisma leaves it alone, and `prisma migrate diff` stays
clean): `Message_body_fold_trgm_idx`, a pg_trgm GIN index on the Arabic-folded text of USER messages,
`translate("body", 'أإآٱىة', 'اااايه') ... WHERE "kind" = 'USER'` (see Search).

Existing threads read as unpinned on both sides, existing messages as non-replies. Prisma runs each
migration file as one transaction, holding its locks to the end, so the change is split in three files,
each with `lock_timeout = '5s'`:

1. `20261221110000_ux_b2_messages`: the new columns, the two `Thread` pin indexes, the reply foreign
   key added `NOT VALID` (no scan), and `CREATE EXTENSION IF NOT EXISTS pg_trgm`. Catalog changes
   only, plus the two small `Thread` index builds.
2. `20261221110100_ux_b2_message_reply_validate`: `VALIDATE CONSTRAINT` (reads and writes go on
   during it) and the `Message.replyToId` index (writes to `Message` wait for one pass over it).
3. `20261221110200_ux_b2_message_body_trgm`: the folded trigram index. Reads go on; writes to
   `Message` wait while it builds, about 23 s per million USER messages on a local Postgres 16
   (SYSTEM lines are only read past, so a table with 30% SYSTEM lines took 15 s per million rows).

When pg_trgm already lives in another schema (a Supabase project that enabled it from the dashboard
has it in `extensions`, which is not on Prisma's search path), the index names the operator class
through that schema.

## Pin

`POST /v1/threads/:id/pin` (no body, or `{}`; any key is 400 `VALIDATION_FAILED`) and
`DELETE /v1/threads/:id/pin` answer 200 with the caller's `ThreadView`.

- Each side pins on its own. The view, the order and the `pinned` filter only ever read the caller's
  column; the other side never learns of a pin.
- Pin is idempotent and keeps the first pin time: the write is conditional on "not pinned yet", so a
  repeat or a parallel pin stores one time and every answer carries it. Unpin is idempotent too.
- Any thread the caller can open can be pinned: open, closed, archived or blocked. A pin stays when a
  thread closes. `pinned=true` on its own lists pinned threads in every state, closed ones included;
  the default list (no `pinned=true`) stays open-only.

## Inbox: `GET /v1/threads/me`

New query parameters, combinable with each other and with `state`, `status`, `cursor`, `limit`:

- `unread=true`: threads whose `unreadCount` for the caller is above 0. The filter uses the same rule
  as the count (a USER message from the other side, or a SYSTEM line addressed to the caller, newer
  than the caller's read mark), so the two never disagree.
- `pinned=true`: threads the caller pinned. With no `state` and no `status` in the request it lists
  them in every state (open and closed); an explicit `state` or `status` narrows as for any list
  (`pinned=true&state=open` is the open pins only).
- `q`: trimmed, at most 100 characters; blank means no search. A case-insensitive substring of the
  other person's display name (the producer's company name for a talent, the talent's display name
  for a producer), the project title, the role title, or the text of a USER message in the thread.
  `%`, `_` and backslash match literally. Arabic spelling variants match each other in every field,
  in both directions: the alef forms أ إ آ ٱ and bare ا, ى and ي, ة and ه ("مدرسه" finds "مدرسة",
  "على" finds "علي", and the reverse). SYSTEM lines are not searched (their stored text is rendered per
  reader and language, so it is not what the reader sees), and the caller's own name is not searched.

For both flags only `true` filters; `false` is the same as leaving it out, and any other value is 400.

**Visibility.** The query starts from the caller's own threads (their talent or producer profile id),
leaves out a talent's rejected-application thread (below), and applies the existing open/closed rule;
every new filter narrows inside that. `q` therefore cannot reach a thread of another person, and a
closed or blocked thread shows up under `q` exactly when it shows up in the plain list.

**Talent of a rejected application.** Opening the thread by id is 404 to that talent (existing rule).
Every list now agrees: for that talent the thread is left out of `GET /v1/threads/me` in every
`state`, `status` and filter, out of `q`, out of mark-all-read, out of
`GET /v1/threads/me/unread-count` and out of the app-icon badge (the last two also while it is still
open, before the rejection listener closes it). A pin set before the rejection stays stored but is
never shown. The producer keeps the thread as before. An `{id}` cursor naming such a thread still
resumes from its position.

**Order.** Pinned threads first, newest pin first; then the rest by `lastMessageAt`; ties by
`lastMessageAt`, then `id`, all descending. With no pins this is the old order. No index serves this
order (Prisma cannot declare `NULLS LAST` index keys): it is a top-N sort over the caller's own
threads, which is cheap at today's thread counts per person.

**Cursor.** `nextCursor` is opaque base64url JSON `{ id, sortValue: lastMessageAt, pinnedAt }`, the
last row's position in the order. The next page starts strictly after that position, so a thread that
gets a message or a pin between two pages is not served twice. The position is taken from the page
query itself, not from the hydrated rows. A cursor minted before B2 (`{id}` alone) is still accepted:
the position is read from that thread, as the old id cursor did. A malformed cursor (id not cuid
shaped, a time that is not an exact ISO datetime with a year 0001–9999), or an old cursor naming a
thread that is not the caller's, is 400 `VALIDATION_FAILED`.

**Query shape.** One raw statement selects the page of ids (the unread filter compares each thread's
own read mark, which Prisma's `where` cannot express); the rows are then loaded with the usual include
and put back in order. `totalUnreadCount` keeps its meaning (all open threads, no filters).

### Search: why trigram, and its limits

Production runs on Supabase Postgres (docs/infra.md), which offers `pg_trgm`; it is also a trusted
extension, so the migration role may create it. The two options:

- **Built-in full-text search** (`tsvector`, the `simple` configuration, a GIN index): no extension,
  but it matches whole words or word prefixes only. Arabic attaches the article and several
  conjunctions and prepositions to the word ("النيل", "والنيل", "بالنيل"), so searching "نيل" finds
  none of them; mid-word matches are impossible in any language.
- **Substring match (`ILIKE '%term%'`) with a trigram GIN index**: matches anywhere inside a word in
  both scripts, which is what an inbox search box is expected to do. Chosen.

Arabic letter forms: the term and every searched column are folded the same way before the match,
alef forms أ إ آ ٱ → ا, ى → ي, ة → ه (`src/modules/messaging/arabic-fold.ts`: the term in TS, the
columns with SQL `translate()` from the same two strings). The message-text index is built on that
exact folded expression, for USER messages only, so the search query uses it.

Limits of the choice:
- Only those letter forms are folded: diacritics (tashkeel) and tatweel are matched as typed, so
  "مُدرسة" does not find "مدرسة".
- Case folding follows the database locale (Latin is case-insensitive; Arabic has no case).
- No stemming or ranking: results come in inbox order.
- A term shorter than 3 characters yields no trigrams, so the index cannot serve it; the match is
  still correct, scanned within the caller's own threads.
- Names and titles are matched through the thread's own profile, application, role and project rows
  (primary-key lookups per thread); they need no index because the scan is already limited to the
  caller's threads. Only message text grows without bound, so only the (folded) message text is
  indexed.

## Reply

`POST /v1/threads/:id/messages` body: `{ body, replyToMessageId?: string | null }`. Absent or `null`
is not a reply; otherwise 1–64 characters (400 `VALIDATION_FAILED`).

Checks run in this order: participant (404), block (403 `THREAD_BLOCKED` to the talent, 409
`THREAD_CLOSED` to the producer), closed (409 `THREAD_CLOSED`), reply target, then the body (422
`MESSAGE_ONLY_CONTACT`). The reply target must be a USER message of the same thread:

| target | answer |
|---|---|
| unknown id, or a message of another thread | 400 `REPLY_TARGET_INVALID`, `params.reason: "NOT_IN_THREAD"` (one answer for both, so ids of other threads are never confirmed) |
| a SYSTEM line | 400 `REPLY_TARGET_INVALID`, `params.reason: "SYSTEM_MESSAGE"` |
| a USER message (either side's, redacted by moderation or not) | accepted |

Messages are never deleted on their own today. If a target row is ever removed, the foreign key sets
the reply's link to null and the reply renders as a plain message.

### Quote

Every `MessageView` (send answer and message list) carries `replyTo`: `null`, or

```jsonc
{
  "id": "ck…",              // the replied-to message
  "kind": "USER",
  "fromId": "ck…",          // its sender's user id (null if the account row is gone)
  "fromSide": "PRODUCER",   // TALENT | PRODUCER | null
  "excerpt": "Are you free on the 12th?"
}
```

`excerpt` is the target's current text as the reader sees it (a moderation redaction shows through),
with whitespace runs collapsed to one space and trimmed, cut to 100 characters counted in Unicode code
points (never half an emoji) with "…" as the last one when cut. The quote is loaded together with the
messages, so the app needs no extra request.

## Mark all read: `POST /v1/threads/mark-all-read`

No body, or `{}`. One `UPDATE` sets the caller's read mark to now on every thread of theirs (open and
closed: what `GET /v1/threads/me?state=all` lists) that has something unread for them, by the same
rule as `unreadCount`. A mark is never moved back: when a later mark is already stored (a single
mark-read that landed first), it is kept. Answers 200 `{ "count": n }`, the number of threads it marked; 0 when nothing
was unread.

- The other side's read mark is never touched.
- The caller's thread count and app-icon badge caches are dropped, as a single mark-read does: after
  it, `GET /v1/threads/me/unread-count` reads 0 and the badge loses its thread half until a new message
  lands. Bell rows are not touched (opening a thread does not touch them either).
- Two calls at once: the second waits on the row locks, then finds nothing unread on the rows the
  first marked, so each thread is counted once.

## What an older app build sees

The new keys (`pinned`, `pinnedAt`, `replyTo`) are optional in the shared schemas and ignored by an
older parser. The order is unchanged until the account pins something (only a newer build can). An
older build's `{id}` cursors keep working across the deploy, and it never sends the new parameters.
