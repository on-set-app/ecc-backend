# UX phase B4: plans (FREE / PRO), no payment

Backend branch `feat/ux-b4-plans`, stacked on B5 (`feat/ux-b5-consents`, stored ticks). Errors use
the usual problem+json envelope (`code`, `status`, `title`, `params`). Shared types:
`src/shared/dto/plan.ts` (exported from `@shared`).

What changes:
- Every account has a plan, `FREE` (default) or `PRO`, and the time it last changed
  (migration `20261221140000_ux_b4_plans`, additive only).
- New `GET /v1/me/plan` and `PUT /v1/me/plan`, TALENT and PRODUCER.
- `TokenPair.user` gains optional `plan` and `planChangedAt` on every mobile token answer.
- A change is kept in a `PlanChange` history row and carries the `PLAN_CONFIRMATION` tick (B5).

**Nothing is paid or bought**: no price, charge, receipt, trial or expiry. **Nothing reads the plan
yet**: no feature, limit or ranking depends on it in this step. It is stored, returned and
changed, nothing more.

> **Changed 2026-12-22: an account can no longer make itself PRO.** PRO will be managed through
> RevenueCat and the app stores, so the plan will move to PRO only on a store's confirmed
> purchase (not built yet). `PUT /v1/me/plan` with `"plan": "PRO"` is now **403
> `PLAN_PRO_STORE_ONLY`** and writes nothing, whatever the account's current plan. `FREE` is still
> taken, so an account that switched itself to PRO before this change can go back. `GET
> /v1/me/plan`, the `plan` fields on `TokenPair.user`, the `PlanChange` history and the locked
> write below are unchanged; the store purchase will use the same write. Accounts already on PRO
> are left as they are.

## Data

```prisma
enum AccountPlan { FREE PRO }

model User {
  // …
  plan          AccountPlan @default(FREE)
  planChangedAt DateTime?   // NULL until the first change
}

model PlanChange {           // one row per change, append-only
  id        String      @id @default(cuid())
  userId    String      // → User, ON DELETE CASCADE
  fromPlan  AccountPlan
  toPlan    AccountPlan   // CHECK: differs from fromPlan
  createdAt DateTime    @default(now())   // equals User.planChangedAt for the latest row

  @@index([userId, createdAt])
}
```

- Mapping: every existing account becomes `FREE` with `planChangedAt` NULL (the column default;
  Postgres adds it without rewriting the table). No other value is touched.
- An admin row also has the column (it is on `User`), but no route reads or writes an admin's plan.
- `ConsentContextType` gains `PLAN_CHANGE` (the context of the plan confirmation tick).
- The history is stored for audit; no endpoint reads it in this step.

## Who can call

Both routes are `AUTH` scope (TALENT or PRODUCER):

| caller | answer |
|---|---|
| no token | 401 `UNAUTHORIZED` |
| an ADMIN token | 403 `FORBIDDEN` |
| a suspended account | `GET` works; `PUT` 403 `ACCOUNT_SUSPENDED` (the usual write rule) |

## `GET /v1/me/plan`

```jsonc
200 { "plan": "FREE", "planChangedAt": null }
```

## `PUT /v1/me/plan`

```jsonc
{
  "plan": "PRO",                                                          // FREE | PRO
  "consents": [{ "kind": "PLAN_CONFIRMATION", "version": "2026-12-21" }]  // optional
}
```

Answers 200 with the plan after the call, the GET's shape.

- **PRO → FREE** is allowed. **FREE → PRO is not** (403 `PLAN_PRO_STORE_ONLY`, see above). Until
  2026-12-22 both directions were allowed, any number of times.
- **Idempotent**: asking for the current plan writes nothing (no history row, no tick) and
  answers the current state with its `planChangedAt` unchanged.
- **A change**, in one transaction: `User.plan` and `planChangedAt` (the database clock, read
  after the row lock below, so one account's change times never run backwards), a `PlanChange`
  row, and the tick if sent (`UserConsent` with context `PLAN_CHANGE` = that row's id). If the tick
  cannot be stored the change rolls back.
- **Races**: the transaction first takes a row lock on the user (`SELECT … FOR NO KEY UPDATE`), so
  one account's calls run one after another. Each change is recorded once and the history chains
  (`fromPlan` is always the plan the previous row moved to).
- `consents` follows B5's rules (`actionConsentsInput("PLAN_CHANGE")`): only `PLAN_CONFIRMATION`
  is taken.

| problem | status | code |
|---|---|---|
| `plan` missing or not `FREE` / `PRO` | 400 | `VALIDATION_FAILED` |
| `plan` is `PRO` (2026-12-22) | 403 | `PLAN_PRO_STORE_ONLY` |
| a tick kind other than `PLAN_CONFIRMATION`, or unknown | 400 | `CONSENT_KIND_NOT_ALLOWED` |
| an unknown `PLAN_CONFIRMATION` version | 400 | `CONSENT_VERSION_UNKNOWN` |
| the tick twice, a malformed list | 400 | `VALIDATION_FAILED` |

## `TokenPair.user`

Every mobile token answer (`/v1/auth/otp/verify`, `/v1/auth/password/*`, `/v1/auth/apple`,
`/v1/auth/google`, `/v1/auth/role`, `/v1/auth/refresh`) adds:

```jsonc
"plan": "PRO",
"planChangedAt": "2026-12-21T10:00:00.000Z"   // null if never changed
```

Both keys are optional in the shared schema: older readers ignore them, and admin sign-in
(`/v1/admin/auth/*`), which builds its own answer, has neither.

## Old app builds

They see two extra keys on `TokenPair.user` and nothing else; they never call the plan routes.

Build 21.1 calls `PUT /v1/me/plan`. Its switch to PRO now gets the 403, which it shows as an
error; its switch back to FREE still works.
