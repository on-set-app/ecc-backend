# UX phase B6: project team

A project's owner can bring other producer accounts onto the project as **editors**, **reviewers** or
**viewers**. This page lists the endpoints, the permission matrix and the rules behind them. Errors use
the usual problem+json envelope (`code`, `status`, `title`, `detail`, `params`). Shared types live in
`src/shared/dto/project-team.ts`, enums in `src/shared/enums/index.ts` and the matrix in
`src/shared/constants/project-team.ts` (all exported from `@shared`, so the app can call
`projectPermissionAllows(permission, action)` to hide what a member cannot do).

## 1. Model

- **Owner** (implicit, no row): the user behind the project's `ProducerProfile` (`Project.producerId`).
  Always `OWNER`; cannot be removed, invited, demoted or transferred.
- **Member** (`ProjectMember` row): `projectId`, `userId`, `permission` (`EDITOR | REVIEWER | VIEWER`),
  `invitedByUserId`, timestamps. One row per (project, user). Members are producer accounts with a
  producer profile (checked when they accept).
- **Invite** (`ProjectInvite` row): by email (trimmed, lower-cased). `permission`, `status`, `expiresAt`,
  `sendCount`, `lastSentAt`, `respondedAt`, `acceptedUserId`. At most one `PENDING` invite per
  (project, email) (partial unique index).
- Members act **on behalf of the project**: an offer, an invite-to-apply or a thread they touch stays the
  project's (`producerId` = the owner's producer profile), so the talent always sees the project's
  company. The acting user is recorded where a row has an author (`Message.fromId`, note author,
  client link `ownerUserId`, invite `invitedByUserId`).
- Access is read from the database on every request (no cache): removing a member or lowering a
  permission takes effect on their next request.
- The owner's standing carries over to the team. While the owner's account is suspended or their
  company is hidden by moderation, members keep the reads the owner keeps and may leave; every other
  action answers 403 `PROJECT_OWNER_UNAVAILABLE` (section 3). Once the owner's account or company is
  deleted, members have no access at all.

## 2. Enums (new)

| enum                      | values                                                  | where                                                                          |
| ------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `ProjectPermission`       | `OWNER`, `EDITOR`, `REVIEWER`, `VIEWER`                 | wire only (`OWNER` is never stored)                                            |
| `ProjectMemberPermission` | `EDITOR`, `REVIEWER`, `VIEWER`                          | invite input, member rows (Postgres enum)                                      |
| `ProjectInviteStatus`     | `PENDING`, `ACCEPTED`, `DECLINED`, `REVOKED`, `EXPIRED` | Postgres enum; `EXPIRED` is also reported for a `PENDING` row past `expiresAt` |
| `ProjectAction`           | see the matrix                                          | shared constant, used by the server and the app                                |
| `NotificationType` (+2)   | `PROJECT_TEAM_INVITE`, `PROJECT_TEAM_JOINED`            | `ALTER TYPE ... ADD VALUE`                                                     |

Constants: `PROJECT_TEAM_MAX = 20` (members + `PENDING` invites per project; an expired invite still counts
until it is revoked or replaced, so a resend never changes the count),
`PROJECT_INVITE_TTL_DAYS = 14` (from the last send), `PROJECT_INVITE_RESEND_COOLDOWN_SECONDS = 600`,
`PROJECT_INVITE_MAX_SENDS = 5` (per invite), `PROJECT_INVITES_PER_DAY = 30` (new invites per inviter,
rolling 24 hours), `PROJECT_INVITE_EMAILS_PER_ADDRESS_PER_DAY = 3` (invite emails one address receives per
24 hours, from every inviter together).

New table `ProjectInviteEmailQuota` (`emailHash` = SHA-256 of the lower-cased address, `count`,
`windowStart`): the per-address email counter. It holds no address; rows older than a day are
swept on the next send.

New column `ApplicationNote.teamVisible` (boolean): the migration sets it to false on every note that
exists when it runs, and new notes default to true (section 7).

## 3. Permission matrix

Y = allowed. A **member** without the permission gets **403 `PROJECT_PERMISSION_DENIED`**
(`params: { permission, action }`). A producer with **no access** to the project (not owner, not
member, or removed) gets the same **404** a stranger gets today (`NOT_FOUND`, "Project / Role /
Application / Booking / Client link / Thread not found"). A talent or admin token on a PRODUCER route
gets **403 `FORBIDDEN`** (role guard, unchanged); no token **401 `UNAUTHORIZED`**.

**The owner's standing.** While the project owner's account is suspended, or their company is hidden by
moderation, a member keeps `PROJECT_VIEW`, `APPLICANT_VIEW`, `NOTE_VIEW`, `BOOKING_VIEW`, `TEAM_VIEW` and
`TEAM_LEAVE`; any other action answers **403 `PROJECT_OWNER_UNAVAILABLE`** (`params: { action }`),
including reading a thread (`MESSAGE`) and managing client links. The member's own permission is checked
first, so an action their permission never allowed still answers `PROJECT_PERMISSION_DENIED`. Opening an
applicant still stamps it seen, as the owner's own read does. The read lists (`GET /v1/projects/me`,
`GET /v1/projects/me/stats`, `GET /v1/bookings`) keep such projects; `GET /v1/invitations/sent` and
`GET /v1/invitations/roles` leave them out. Once the owner's account or company is deleted, members get
the stranger's 404 and the project leaves their lists.

| action (`ProjectAction`) | endpoints                                                                                                                                                                                                       | OWNER | EDITOR | REVIEWER | VIEWER |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---: | :----: | :------: | :----: |
| `PROJECT_VIEW`           | `GET /v1/projects/me`, `GET /v1/projects/me/stats` (rows for every project I can open), `GET /v1/projects/:id`, `GET /v1/projects/:id/stats`                                                                    |   Y   |   Y    |    Y     |   Y    |
| `APPLICATIONS_MARK_SEEN` | `POST /v1/projects/:id/applications/seen`; opening `GET /v1/applications/:id` stamps "seen" too                                                                                                                 |   Y   |   Y    |    Y     |   Y    |
| `PROJECT_EDIT`           | `PATCH /v1/projects/:id`, `POST /v1/projects/:id/cover-url`, `POST /v1/projects/:id/reopen-applications`                                                                                                        |   Y   |   Y    |    –     |   –    |
| `PROJECT_SUBMIT`         | `POST /v1/projects/:id/submit` (a draft the owner archived: owner only, see below)                                                                                                                              |   Y   |   Y    |    –     |   –    |
| `PROJECT_CLOSE`          | `POST /v1/projects/:id/close` (finish), `POST /v1/projects/:id/archive`                                                                                                                                         |   Y   |   –    |    –     |   –    |
| `PROJECT_DELETE`         | `DELETE /v1/projects/:id`                                                                                                                                                                                       |   Y   |   –    |    –     |   –    |
| `ROLE_EDIT`              | `POST /v1/projects/:id/roles`, `PATCH /v1/roles/:id`, `DELETE /v1/roles/:id`, `POST /v1/roles/:id/close`, `POST /v1/roles/:id/reopen`                                                                           |   Y   |   Y    |    –     |   –    |
| `APPLICANT_VIEW`         | `GET /v1/projects/:id/applications`, `GET /v1/applications/:id`                                                                                                                                                 |   Y   |   Y    |    Y     |   Y    |
| `APPLICANT_SHORTLIST`    | `POST /v1/applications/:id/shortlist`                                                                                                                                                                           |   Y   |   Y    |    Y     |   –    |
| `APPLICANT_DECIDE`       | `POST /v1/applications/:id/unshortlist`, `POST /v1/applications/:id/reject`, `POST /v1/applications/reject` (bulk)                                                                                              |   Y   |   Y    |    –     |   –    |
| `NOTE_VIEW`              | `GET /v1/applications/:id/notes` (team notes, plus the reader's own notes from before teams)                                                                                                                    |   Y   |   Y    |    Y     |   Y    |
| `NOTE_WRITE`             | `POST /v1/applications/:id/notes`, `DELETE .../notes/:noteId` on **own** notes                                                                                                                                  |   Y   |   Y    |    Y     |   –    |
| `NOTE_DELETE_ANY`        | `DELETE .../notes/:noteId` on **anyone's** note the owner can see                                                                                                                                               |   Y   |   –    |    –     |   –    |
| `BOOKING_VIEW`           | `GET /v1/bookings` (rows of every project I can open), `GET /v1/bookings/:id`                                                                                                                                   |   Y   |   Y    |    Y     |   Y    |
| `OFFER_SEND`             | `POST /v1/applications/:id/book`                                                                                                                                                                                |   Y   |   Y    |    –     |   –    |
| `BOOKING_MANAGE`         | `POST /v1/bookings/:id/cancel`, `POST /v1/bookings/:id/complete`; the talent's allergies on `GET /v1/bookings/:id` (ACCEPTED only, as today, and not when the talent blocked the reader's own producer profile) |   Y   |   Y    |    –     |   –    |
| `TALENT_INVITE`          | `POST /v1/invitations` (a role of this project), `GET /v1/invitations/sent`, `GET /v1/invitations/roles` (roles of projects where I may invite)                                                                 |   Y   |   Y    |    –     |   –    |
| `CLIENT_LINK_MANAGE`     | `GET` / `POST /v1/projects/:id/client-links`, `GET` / `PATCH /v1/client-links/:id`                                                                                                                              |   Y   |   Y    |    –     |   –    |
| `MESSAGE`                | `GET /v1/threads/:id`, `GET /v1/threads/:id/messages`, `POST /v1/threads/:id/messages`, `POST /v1/threads/:id/read` on the project's threads                                                                    |   Y   |   Y    |    –     |   –    |
| `TEAM_VIEW`              | `GET /v1/projects/:id/team`                                                                                                                                                                                     |   Y   |   Y    |    Y     |   Y    |
| `TEAM_MANAGE`            | invite, resend, revoke, change a permission, remove a member                                                                                                                                                    |   Y   |   –    |    –     |   –    |
| `TEAM_LEAVE`             | `DELETE /v1/projects/:id/team/members/me`                                                                                                                                                                       |   –   |   Y    |    Y     |   Y    |

Archived drafts (with B3b, decided 2026-12-22): finishing and archiving are the owner's (`PROJECT_CLOSE`), and so is
bringing an archived draft back. An editor's `POST /v1/projects/:id/submit` on a draft the owner archived
answers **403 `PROJECT_PERMISSION_DENIED`** (`params: { permission: "EDITOR", action: "PROJECT_SUBMIT" }`)
and changes nothing; an editor still submits drafts that were never archived, and may still edit an
archived draft. If the owner archives while an editor's submit is in flight, the submit answers 409
`PROJECT_INVALID_TRANSITION`.

Owner only and unchanged (no member path at all, 404 for members as for strangers): rating a talent
(`/v1/bookings/:id/rating(s)`: booking participants only), plan / billing, account and producer
profile, project transfer (not offered).

Not project actions, so not widened: talent search, saved talent and `GET /v1/talents/:id` keep the
member's **own** account rules (search lock, visibility, blocks). The applicant screen's data
(`ApplicationView`: talent preview, attached media, notes) is project-scoped and works for every member.

Blocks:

- A talent's block of the **project's** producer applies as today, to the owner and every member alike:
  the application, booking and thread stay readable and turn read-only (changes answer
  `403 APPLICATION_CLOSED` / `403 BOOKING_CLOSED`, a message `409 THREAD_CLOSED`).
- A talent's block of a **member's own** producer profile hides that talent from that member, as from a
  stranger: their application, its notes, their booking and their thread answer `404 NOT_FOUND`
  ("Application / Booking / Thread not found"); they are left out of the member's applicant list,
  `GET /v1/bookings` and `GET /v1/invitations/sent`; a bulk reject that names one answers 404 for the
  whole batch; an invite-to-apply answers `404 NOT_FOUND` ("Talent not found"). The owner and the other
  members are not affected. The project's folder counts (`GET /v1/projects/:id/stats`,
  `GET /v1/projects/me/stats`) are not filtered per member.
- Client links: creating one refuses (400 `CLIENT_LINK_APPLICATIONS_INVALID`, the answer for any unusable
  id) an applicant whose talent blocked the project's producer or the caller's own producer profile. The
  public link page leaves out applicants whose talent blocked the project's producer or the producer
  profile of the link's creator.
- Producer-side `MessageView` carries `fromProducerId` on a person's message, so a talent can block the
  teammate who wrote (section 5).

## 4. New endpoints

All PRODUCER scope (`@RoleScope("PRODUCER")`, `@Roles("PRODUCER")`). Suspended accounts: the usual
403 `ACCOUNT_SUSPENDED` on writes.

### `GET /v1/projects/:projectId/team` (TEAM_VIEW)

```jsonc
{
  "projectId": "ck_project",
  "myPermission": "OWNER",                  // ProjectPermission of the caller
  "maxTeamSize": 20,
  "owner": { "userId": "ck_u1", "name": "Studio One", "logoUrl": null, "permission": "OWNER" },
  "members": [
    {
      "userId": "ck_u2", "name": "Studio Two", "logoUrl": "https://…", "permission": "EDITOR",
      "joinedAt": "2026-12-21T10:00:00.000Z",
      "email": "member@example.com"      // OWNER's view only; key absent for members
    }
  ],
  "invites": [ ProjectInviteView ]       // OWNER's view only; null for members
}
```

`name` is the member's producer company name (public on their producer page), never their contact
name or legal name. Members are ordered by `joinedAt`. `invites` lists `PENDING` (live or `EXPIRED`)
and `DECLINED` invites, newest first, at most 50.

`ProjectInviteView`:

```jsonc
{
  "id": "ck_invite",
  "projectId": "ck_project",
  "email": "new@example.com",
  "permission": "REVIEWER",
  "status": "PENDING", // PENDING | ACCEPTED | DECLINED | REVOKED | EXPIRED
  "expiresAt": "2027-01-04T10:00:00.000Z",
  "lastSentAt": "2026-12-21T10:00:00.000Z",
  "sendCount": 1,
  "respondedAt": null,
  "createdAt": "2026-12-21T10:00:00.000Z",
}
```

### `POST /v1/projects/:projectId/team/invites` (TEAM_MANAGE) → 201 `ProjectInviteView`

Body `{ "email": "new@example.com", "permission": "EDITOR" | "REVIEWER" | "VIEWER" }` (email trimmed
and lower-cased, max 254).

- The answer is the same whether or not the address has an ON-SET account (no enumeration). An email is
  sent to the address (no link, nothing to sign in with; in the account's language when the address
  has an open account, else the owner's). A bell notification `PROJECT_TEAM_INVITE` is added only when the
  address belongs to a producer account with a verified email; the answer does not wait for it. Email
  delivery is best effort: a provider failure is logged and the invite stands (the owner can resend).
- The email names the project only once the project has passed moderation (published at least once and
  not hidden); before that it names the company alone. Control, bidi and invisible characters are removed
  from the company name and the title before they go into the email.
- One address receives at most 3 invite emails per 24 hours, from all inviters together. Past that the
  invite is still created and the answer is the same 201; only the email is skipped (the bell row, when
  due, is still added).
- `403 PROJECT_INVITE_EMAIL_UNVERIFIED` until the owner has proven their own sign-in email (a sign-in code
  sent to it, a reset, or Apple / Google). Checked after the access check and before the other refusals.
- `409 PROJECT_MEMBER_EXISTS` (`params.permission`) when the email is the owner's own or a current
  member's (the owner already sees both).
- `409 PROJECT_INVITE_EXISTS` (`params.inviteId`) when a live `PENDING` invite exists for the email
  (resend it instead). An expired `PENDING` invite is marked `EXPIRED` and a new one is created.
- `409 PROJECT_TEAM_FULL` (`params.max`) when members + pending invites would pass 20.
- `429 PROJECT_INVITE_SEND_LIMIT` (`params: { reason: "DAILY", max: 30 }`) past 30 new invites by this
  owner in 24 hours (on any of their projects; revoked ones count).
- 400 `VALIDATION_FAILED` for a bad email or permission.
- Concurrency: the owner's account row is locked for the checks and the insert (only the owner invites),
  so two invites cannot both pass the cap or the daily count; two invites to one email leave one `PENDING`
  row (the loser answers `PROJECT_INVITE_EXISTS`; a partial unique index backs this up, and in that rare
  case `params` has no `inviteId`).

### `POST /v1/projects/:projectId/team/invites/:inviteId/resend` (TEAM_MANAGE) → 200 `ProjectInviteView`

A `PENDING` invite (live or expired): new `expiresAt` (14 days from now), `sendCount + 1`, email (and
bell row) sent again under the same rules as a new invite (title after moderation, the per-address cap,
403 `PROJECT_INVITE_EMAIL_UNVERIFIED` for an unproven owner).

- `409 PROJECT_INVITE_NOT_PENDING` (`params.status`) for ACCEPTED, DECLINED or REVOKED.
- `429 PROJECT_INVITE_SEND_LIMIT` `{ reason: "COOLDOWN", retryAfterSeconds }` within 10 minutes of the
  last send; `{ reason: "MAX_SENDS", max: 5 }` once it was sent 5 times.
- 404 for an invite id of another project.

### `DELETE /v1/projects/:projectId/team/invites/:inviteId` (TEAM_MANAGE) → 204

Revokes a `PENDING` invite (live or expired); repeat on a REVOKED one is 204. `409
PROJECT_INVITE_NOT_PENDING` for ACCEPTED or DECLINED. The invite row is locked, so revoke and accept
cannot both win.

### `PATCH /v1/projects/:projectId/team/members/:userId` (TEAM_MANAGE) → 200 `ProjectTeamMemberView`

Body `{ "permission": "EDITOR" | "REVIEWER" | "VIEWER" }`. 404 when the user is not a member. Takes
effect on the member's next request.

### `DELETE /v1/projects/:projectId/team/members/:userId` → 204

The owner removes any member (TEAM_MANAGE); a member removes themselves with `:userId` = `me` or their
own id (TEAM_LEAVE). 404 when the target is not a member, or the caller has no access. The owner calling it
with `me` or their own id gets 403 `PROJECT_PERMISSION_DENIED` (`action: "TEAM_LEAVE"`: an owner cannot
leave). A member removing someone else gets 403 `PROJECT_PERMISSION_DENIED` (`action: "TEAM_MANAGE"`).
Their notes and messages stay. The client links they made on the project are turned off in the same
transaction (the link page then answers 410, as for an expired link).

### `GET /v1/project-invites/me` → 200

Pending, unexpired invites to the caller's email, newest first:

```jsonc
{
  "emailVerified": true, // false: items is [] until the address is verified
  "items": [
    {
      "id": "ck_invite",
      "projectId": "ck_project",
      "projectTitle": "Summer campaign",
      "ownerName": "Studio One",
      "ownerLogoUrl": null,
      "permission": "EDITOR",
      "invitedAt": "2026-12-21T10:00:00.000Z",
      "expiresAt": "2027-01-04T10:00:00.000Z",
    },
  ],
}
```

A person invited before they had an account sees the invite here after signing up as a producer and
proving the email (login code, reset, Apple / Google); accepting also needs the producer profile.
`invitedAt` is when the invite was created (a resend moves `expiresAt` only).

### `POST /v1/project-invites/:inviteId/accept` → 200 `ProjectView` (with `myPermission`)

- 404 `NOT_FOUND` ("Invite not found") unless the invite's email is the caller's verified email (a
  wrong account, an unverified address, an unknown id all answer the same).
- 403 `PRODUCER_PROFILE_REQUIRED` without a producer profile.
- `409 PROJECT_INVITE_NOT_PENDING` (`params.status`: ACCEPTED, DECLINED, REVOKED or EXPIRED).
- `409 PROJECT_MEMBER_EXISTS` (`params.permission`) when the caller already has access (owner or
  member), also when the same person accepts two invites to one project at once; the invite stays pending.
- The owner gets a `PROJECT_TEAM_JOINED` bell row.
- Concurrency: the invite row is locked (`FOR UPDATE`): two accepts give one member and one 409;
  accept racing revoke gives exactly one winner.

### `POST /v1/project-invites/:inviteId/decline` → 204

Same matching and 404 as accept. `409 PROJECT_INVITE_NOT_PENDING` when not pending (or expired). No
notification.

## 5. Changed responses (all new keys optional in the shared schemas)

- `ProjectView` gains `myPermission?: ProjectPermission` and `ownerName?: string` (the project's
  company name) on `GET /v1/projects/me`, `GET /v1/projects/:id` and the invite accept answer. Other
  project responses (writes, admin reads) leave both out, as today.
- `GET /v1/projects/me` lists owned **and** member projects (newest first, same `?status=`), each with
  `myPermission`. `GET /v1/projects/me/stats` covers the same set.
- `GET /v1/bookings` lists bookings of every project the caller can open (owned or member). `?projectId=`
  unchanged.
- `ApplicationNoteView` gains `authorUserId?: string`, `authorName?: string | null` (the author's company
  name), `mine?: boolean` and `teamVisible?: boolean` (false on a note from before teams, which only its
  author sees). `GET .../notes` returns the **team's** notes on the applicant (every author) and the
  reader's own notes from before teams, newest first. The per-author cap (100 per applicant) is unchanged
  and counts every note of the author.
- `ApplicationView.noteCount` (producer reads only) counts the notes that reader can see: the team's notes
  on the applicant plus their own notes from before teams.
- `MessageView` gains `fromSide?: "TALENT" | "PRODUCER" | null` (null on SYSTEM lines). Place a bubble on
  the team's side when `fromSide` is the viewer's side, even when `fromId` is a teammate's.
- `MessageView` gains `fromProducerId?: string | null`: on a person's message written from the producer
  side, the writer's own producer profile id (a teammate's, not always the project's); null otherwise. The
  talent app can pass it to `POST /v1/talents/me/block`.
- Notifications: `PROJECT_TEAM_INVITE` (to the invitee; `subjectType: "project"`, `subjectId`: project id,
  `actionRoute: "/project-invites"`, params `producer` = the project's company, `project`, STANDARD) and
  `PROJECT_TEAM_JOINED` (to the owner; same subject, `actionRoute: "/projects/<projectId>/team"`, params
  `producer` = the new member's company, `project`, STANDARD). Titles and bodies exist in `en` and `ar`.

## 6. Messages

- Members with `MESSAGE` (owner, editor) read and write in the project's threads. They reach a thread
  from `ApplicationView.threadId` or the booking; their own inbox (`GET /v1/threads/me`) and badges stay
  their own (the project's threads stay in the owner's inbox only).
- A member's message is stored with `fromId` = the member; the talent's push / bell names the project's
  company (as for the owner); the bubble's `fromDisplayName` is the sender's company name.
- Read state stays the owner's: a member's `POST /threads/:id/read` writes nothing, and the member's
  thread view reports `unreadCount: 0`.
- Pins (B2) are the owner's inbox state too (decided 2026-12-22): a member's `POST` / `DELETE
/v1/threads/:id/pin` answers 200 and writes nothing, and the member's thread view shows no pin. The
  app hides Pin for members.
- Unread is decided by the writer's side, not by "not me": a teammate's message is never unread for the
  owner. The app-icon badge (`GET /v1/notifications/me/unread-count`, push badges) and the Messages tab
  (`GET /v1/threads/me` `totalUnreadCount`) use the same rule, so they agree.
- Redaction, blocks and closed threads apply to members exactly as to the owner. Reviewers and viewers
  get 403 `PROJECT_PERMISSION_DENIED` on the thread routes.
- Talent-facing views do not change.

## 7. Team notes

- Shared within the project only: owner and members read every team note on an applicant of that
  project; never in a talent payload, event, notification or audit row (unchanged rule).
- Notes written before this release stay private to their author (`teamVisible: false`). Back then only
  a project's owner could write notes, so in practice these are the owner's own: the owner sees them as
  before, and members never see them, never count them in `noteCount`, and get `404 NOT_FOUND` ("Note not
  found") when they try to delete one, as for a missing note. The owner may still delete them.
- Every note written from this release on is a team note (`teamVisible: true`), whoever writes it.
  There is no way to make a note private, or to share a private one.
- A client link with `includeNotes` still shows only the link creator's own notes.
- A client's picks on a link notify the link's creator only while they may still manage the project's
  client links (owner, or a current editor whose owner is in good standing).

## 8. Errors (new codes)

| code                              | status | params                                                                    | when                                                                                        |
| --------------------------------- | ------ | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `PROJECT_PERMISSION_DENIED`       | 403    | `permission`, `action`                                                    | a member's permission does not allow the action                                             |
| `PROJECT_TEAM_FULL`               | 409    | `max`                                                                     | members + pending invites would pass 20                                                     |
| `PROJECT_INVITE_EXISTS`           | 409    | `inviteId` (absent only in a lost insert race)                            | a live pending invite already exists for the email                                          |
| `PROJECT_MEMBER_EXISTS`           | 409    | `permission`                                                              | the email / caller already has access                                                       |
| `PROJECT_INVITE_NOT_PENDING`      | 409    | `status`                                                                  | resend / revoke / accept / decline on a non-pending (or expired, for accept/decline) invite |
| `PROJECT_INVITE_SEND_LIMIT`       | 429    | `reason` (`DAILY`, `COOLDOWN`, `MAX_SENDS`), `max?`, `retryAfterSeconds?` | invite email volume caps                                                                    |
| `PROJECT_OWNER_UNAVAILABLE`       | 403    | `action`                                                                  | the owner is suspended or hidden by moderation; members may only read and leave             |
| `PROJECT_INVITE_EMAIL_UNVERIFIED` | 403    | –                                                                         | the owner has not proven their own sign-in email, so cannot invite or resend                |

## 9. What the old app build sees

- Nothing changes for a producer with no team: same lists, same errors.
- Old builds have no team screens, so nobody becomes a member through them. A member who opens an old
  build sees member projects in its lists; actions they may not take answer 403
  `PROJECT_PERMISSION_DENIED` (shown as a generic error).
- An owner on an old build sees teammates' notes in the notes list (and may delete them) and teammates'
  messages on the counterparty side of the thread (old builds do not read `fromSide`). Their own notes
  from before teams look as they always did; old builds cannot tell that teammates do not see them.
- New notification types render from the stored title and body like any other row.

## 10. Account closure

Closing an account (`DELETE /v1/me`) removes its memberships, the memberships of its projects, and
revokes the pending invites of its projects, in the same transaction as the rest of the closure. The
client links it made on other producers' projects are turned off in the same transaction.

## 11. With the other UX steps

Rules that exist once B6 is merged with the earlier steps (all tested on the merged code):

- B3b finish and archive: owner only (`PROJECT_CLOSE`); re-publishing an archived draft: owner only
  (section 3).
- B2 pins: the owner's state; a member's pin or unpin is a no-op (section 6).
- B3a client links a member makes: an applicant shows only where the talent is listed for both the
  project's producer and the link's creator; a block of either hides them; "verified producers only"
  needs both verified.
- B3a invites a member sends: the talent must be listed for both the member and the project's producer.
- B5 ticks on an offer a member makes: recorded for the member, who ticked.
- B3b `producerPhone` on the talent's booking views: always the project owner's phone.
