# Round 4 simplification 01: invite to apply

Backend branch `feat/simplify-invite-status`. The mobile app builds against this file. The error
envelope is as in `../SET1-CONTRACT.md` (`code`, `status`, `title`, `params`). Shared types live in
`src/shared/dto/invitation.ts`.

What changes:
- New `GET /v1/invitations/roles`: one call for the invite sheet.
- `POST /v1/invitations`: every refusal is now `403 INVITATION_NOT_ALLOWED` with `params.reason`.
  An already-invited pair no longer gets `409 INVITATION_EXISTS`.
- `POST /v1/invitations` now refuses every role a talent could not apply to (before, it checked only
  that the project was PUBLISHED and the role not closed).

Everything else is unchanged, including `GET /v1/invitations/sent` and the `InvitationView` returned
on 201.

## 1. `GET /v1/invitations/roles?talentId=<id>`

Caller: a PRODUCER. `talentId` is the `TalentProfile` id (the `id` from `GET /v1/talents/:id`). It is
trimmed and required.

The response lists every **open role** (§3) of the caller, with this talent's **relation** to each one:

```jsonc
{
  "talentId": "ck_talent",
  "canInvite": true,
  "items": [
    {
      "roleId": "ck_role_1",
      "roleTitle": "Lead",
      "projectId": "ck_proj_new",
      "projectTitle": "Cairo Nights",
      "category": "ACTOR",              // TalentCategory
      "relation": "APPLIED",            // APPLIED | INVITED | NONE
      "applicationId": "ck_app",        // set only when APPLIED
      "invitedAt": null                 // set only when INVITED (ISO datetime)
    },
    {
      "roleId": "ck_role_2", "roleTitle": "Neighbour",
      "projectId": "ck_proj_new", "projectTitle": "Cairo Nights", "category": "ACTOR",
      "relation": "INVITED", "applicationId": null, "invitedAt": "2026-12-18T09:30:00.000Z"
    },
    {
      "roleId": "ck_role_3", "roleTitle": "Driver",
      "projectId": "ck_proj_old", "projectTitle": "Red Sea", "category": "ACTOR",
      "relation": "NONE", "applicationId": null, "invitedAt": null
    }
  ]
}
```

- **`relation`**, decided per role in this order:
  1. `APPLIED`: the talent has an application to the role, in **any** status (withdrawn and rejected
     included). `applicationId` is set and `invitedAt` is `null`. This wins over an invitation:
     applying to an invited role accepts the invitation.
  2. `INVITED`: the pair has an invitation, in **any** status (pending, accepted or declined).
     `invitedAt` is the invitation's `createdAt`, and `applicationId` is `null`.
  3. `NONE`: neither. Both fields are `null`.
- **Order**: projects newest first (project `createdAt`, the producer dashboard's order), then roles in
  creation order. Each item carries `projectId` and `projectTitle` for grouping by project.
- **At most 200 items** (`INVITE_ROLES_MAX`).
- **`items: []`** means the caller has no open role.

### `canInvite`

`canInvite` tells whether `POST /v1/invitations` would accept this talent at all. It is true when the
talent is PUBLIC, has not blocked the caller, is not deleted, and, if a minor, has approved guardian
consent. The gate below can let a producer open a non-PUBLIC talent who applied to one of their roles
(or has an accepted booking with them). Then `canInvite` is `false`, and inviting to a `NONE` role
would fail.

### How the app uses it

- **The invite sheet**: `APPLIED` shows "Applied · View" and opens the application by `applicationId`.
  `INVITED` shows "Invited <day of invitedAt>" and cannot be selected. `NONE` can be selected only
  when `canInvite` is true.
- **Nothing left to invite** (the profile shows "Applied" instead of the invite button): `items` is
  not empty, and either `canInvite` is `false` or every item's `relation` is not `NONE`. When `items`
  is empty, the producer has no open role. That is not "Applied": show the no-open-roles state.

### Errors

The gate is the one a producer meets on `GET /v1/talents/:id`, with the same codes in the same order.

| Status | `code` | When |
|---|---|---|
| 400 | `VALIDATION_FAILED` | `talentId` missing or blank |
| 401 | `UNAUTHORIZED` | no valid access token |
| 403 | `FORBIDDEN` | caller is not a PRODUCER, or has no producer profile |
| 404 | `NOT_FOUND` | no talent with this id, or the account is deleted |
| 404 | `TALENT_PROFILE_UNAVAILABLE` | hidden by moderation, a minor without approved consent, the talent blocked the caller, or a non-PUBLIC talent with no application to the caller's roles (other than a withdrawn one) and no accepted booking with them. The error never says which. |
| 403 | `PRODUCER_NOT_VERIFIED` | the caller has not unlocked talent search, is not verified, and the talent has never applied to them |
| 403 | `PRODUCER_NOT_APPROVED_FOR_SEARCH` | the same, but the caller is verified |

## 2. `POST /v1/invitations` refusals

The request (`{ roleId, talentId, note? }`) and the 201 answer are unchanged. The checks run in this
order:

| # | Status | `code` | `params` | When |
|---|---|---|---|---|
| 1 | 403 | `FORBIDDEN` | – | caller is not a PRODUCER, or has no producer profile |
| 2 | 404 | `NOT_FOUND` | – | role missing or not the caller's |
| 3 | 403 | `INVITATION_NOT_ALLOWED` | `{ "reason": "ROLE_NOT_OPEN" }` | the role is not open (§3) |
| 4 | 404 | `NOT_FOUND` | – | talent missing, or `canInvite` would be false |
| 5 | 403 | `INVITATION_NOT_ALLOWED` | `{ "reason": "ALREADY_APPLIED" }` | the talent has an application to the role (any status) |
| 6 | 403 | `INVITATION_NOT_ALLOWED` | `{ "reason": "ALREADY_INVITED" }` | the pair already has an invitation (any status), including the loser of two parallel invites |

The body is also validated (400 `VALIDATION_FAILED`). Example refusal:

```json
{
  "type": "urn:onset:error:INVITATION_NOT_ALLOWED",
  "code": "INVITATION_NOT_ALLOWED",
  "status": 403,
  "title": "This talent has already been invited to the role.",
  "detail": "This talent has already been invited to the role.",
  "params": { "reason": "ALREADY_INVITED" },
  "requestId": "…",
  "timestamp": "…"
}
```

- `params.reason` is one of `InvitationRefusalReasonValues`: `ROLE_NOT_OPEN | ALREADY_APPLIED |
  ALREADY_INVITED`. The app should branch on `params.reason`, not on `title`.
- **`409 INVITATION_EXISTS` is no longer returned** by `POST /v1/invitations`. The code stays in
  `ErrorCodes`. An older build that handles that 409 now gets `403 INVITATION_NOT_ALLOWED` for a
  repeat invite, and handles it as it handles any other refusal.

## 3. Open role

An open role is a role a talent could apply to right now. The listing, `POST /v1/invitations` and
applying (`POST /v1/roles/:id/applications`) all use the same rule (`roleNotOpenReason` in
`src/modules/application/role-open.ts`). A role is open when all of these hold:

- the project is `PUBLISHED`, not deleted and not hidden by moderation;
- the role is not closed (`closedAt` is null);
- the apply deadline has not passed. The deadline is a Cairo calendar day, so the role stays open
  through that whole day;
- the shoot has not ended (its last Cairo day is not over);
- the producer profile is not deleted or hidden, and its account is not deleted or suspended;
- the role's age range does not go below 18 (legacy roles).

The listing shows only the caller's own roles.
