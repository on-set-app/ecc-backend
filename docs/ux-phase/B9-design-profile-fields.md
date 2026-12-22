# UX phase — B9: design profile fields

The new design's talent profile shows fields the API did not have. This step adds them, reusing what exists:

- look and level lists from B3a;
- the measurements from B3b;
- the modeling kind as a model's specialization;
- the voice skills as a voice talent's specialization;
- the project type list as a credit's format.

**Compatibility:**

- Every new request key is optional and every new response key is optional on the wire.
- No response key is removed or renamed.
- No stored value is rewritten.
- No new error code: an unknown or archived project type on a credit answers the existing `PROJECT_TYPE_INVALID`.

Builds in use (21.1) neither send nor read these keys. A whole-profile save from them leaves the new fields as they are.

**Not here:**

- **The privacy page's "Contact details" setting.** Left out by decision. Contact stays automatic: social links reach only a producer with a booking.
- **Runway and labelled performance samples.** Media needs a title and a tab first, so that is its own step.

## Database (migration `20261222150000_design_profile_fields`)

The migration is additive only:

- ten new value types;
- nullable columns, or lists with a constant `{}` default, so it is a catalog change with no table rewrite;
- `lock_timeout = '5s'` first.

| Table          | Column                                                           | Type                             | Default |
| -------------- | ---------------------------------------------------------------- | -------------------------------- | ------- |
| TalentProfile  | `nationality`                                                    | text, nullable                   | null    |
| TalentProfile  | `facialHair`                                                     | enum `FacialHair`, nullable      | null    |
| TalentProfile  | `remoteWork`                                                     | boolean, nullable                | null    |
| TalentProfile  | `workSchedule`                                                   | enum `WorkSchedule`, nullable    | null    |
| TalentProfile  | `actingExperience`, `commercialExperience`, `modelingExperience` | enum `ExperienceLevel`, nullable | null    |
| TalentProfile  | `specializations`                                                | `TalentSpecialization[]`         | `{}`    |
| TalentProfile  | `actingGenres`                                                   | `ActingGenre[]`                  | `{}`    |
| TalentProfile  | `rolePreferences`                                                | `RolePreference[]`               | `{}`    |
| TalentProfile  | `modelingPreferences`                                            | `ModelingPreference[]`           | `{}`    |
| TalentProfile  | `onCameraSpeaking`                                               | boolean, nullable                | null    |
| TalentProfile  | `preferredIndustries`                                            | `Industry[]`                     | `{}`    |
| TalentProfile  | `contentTypes`                                                   | `ContentType[]`                  | `{}`    |
| ExternalCredit | `projectTypeKey`                                                 | text, nullable                   | null    |
| ExternalCredit | `billing`                                                        | enum `CreditBilling`, nullable   | null    |

One constraint Prisma does not model, added `NOT VALID` and then validated: `TalentProfile_nationality_format`. It requires null or two upper-case letters; the list itself is checked by the API.

**If the deploy stops on the lock timeout:**

- Postgres rolls the whole file back.
- Prisma still records the migration as failed. To clear it, run `prisma migrate resolve --rolled-back 20261222150000_design_profile_fields`, then deploy again.

## Value lists (shared `src/shared/enums`)

| List                         | Values                                                                                                            |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `FacialHairValues`           | NONE, STUBBLE, SHORT_BEARD, FULL_BEARD, MOUSTACHE, GOATEE                                                         |
| `WorkScheduleValues`         | FLEXIBLE, WEEKDAYS, WEEKENDS, EVENINGS                                                                            |
| `ExperienceLevelValues`      | BEGINNER, INTERMEDIATE, ADVANCED                                                                                  |
| `TalentSpecializationValues` | actor: FILM_TV, THEATRE, COMEDY; commercial: COMMERCIAL_ACTING, PRODUCT_DEMO, TESTIMONIAL, PRESENTING             |
| `ActingGenreValues`          | DRAMA, COMEDY, THRILLER, ACTION, ROMANCE, HORROR, HISTORICAL, FAMILY                                              |
| `RolePreferenceValues`       | LEAD, SUPPORTING, SPEAKING, NON_SPEAKING, BACKGROUND                                                              |
| `ModelingPreferenceValues`   | ECOMMERCE, LOOKBOOK, STREETWEAR, FASHION_CAMPAIGN, EDITORIAL                                                      |
| `IndustryValues`             | the brand categories (FOOD_DRINKS, TELECOM, BANKING, CARS, BEAUTY, FASHION, TECH, OTHER) plus RETAIL, HOSPITALITY |
| `ContentTypeValues`          | UGC, PRODUCT_PRESENTATION, LIFESTYLE, REVIEW, TUTORIAL, LIVE                                                      |
| `CreditBillingValues`        | LEAD, SUPPORTING, FEATURED, BACKGROUND                                                                            |

**Notes on the lists:**

- **Industries** have a list of their own rather than new brand categories. Builds that read `recentBrands` check its category against the brand list, so a new value there would break their parse.
- **Specializations** are kept to actor and commercial values. Other types already have a field for this:
  - A model's specialization is the modeling kind (`FASHION_MODEL`, …).
  - A voice talent's comes from the voice skills.
  - A content creator's comes from `contentTypes`.
- **BACKGROUND** in role preferences is background / crowd work. It is a preference only; the stored Extra type reads as Actor (B10).
- **Labels** live in the app.

## Writes

`POST /v1/talents/me` and `PATCH /v1/talents/me` take, all optional:

| Key                                                                                                                | Rule                                                                            |
| ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| `nationality`                                                                                                      | ISO 3166-1 alpha-2 from the shared country list; any case in, stored upper case |
| `facialHair`, `workSchedule`                                                                                       | one value of the list                                                           |
| `actingExperience`, `commercialExperience`, `modelingExperience`                                                   | one level each                                                                  |
| `remoteWork`, `onCameraSpeaking`                                                                                   | boolean                                                                         |
| `specializations`, `actingGenres`, `rolePreferences`, `modelingPreferences`, `preferredIndustries`, `contentTypes` | values of the list, deduplicated; replaces the stored list                      |

**How a write is read:**

- An absent key leaves the stored value.
- `null` erases it; a list stores `[]`.
- A bad value answers 400 `VALIDATION_FAILED` at the key's path, and nothing in the body is stored.
- No field is tied to a talent type: the app shows each one under its tab. A field outside the talent's types is kept but has no effect.

`POST /v1/talents/me/external-credits` also takes, both optional:

- `projectTypeKey`: a key of the live project type list (`GET /v1/taxonomy/project-types`). An unknown or archived key answers 400 `PROJECT_TYPE_INVALID` and stores nothing.
- `billing`: one value of `CreditBillingValues`.

The key is stored as text, so archiving a type later leaves existing credits as they are.

## Who sees what

| Field                              | Owner | Producers (verified or not) and admins | Public share link, other talents |
| ---------------------------------- | ----- | -------------------------------------- | -------------------------------- |
| `nationality`                      | yes   | yes                                    | null                             |
| every other new field              | yes   | yes                                    | yes                              |
| credit `projectTypeKey`, `billing` | yes   | yes                                    | yes, with the credit             |

**Why the two rules:**

- **Nationality** is personal data that casting needs (work permits, roles that ask for it). It is not needed on an anonymous link, so it follows the casting audience like `tabReady`.
- **The other fields** are casting attributes the talent fills in to be found. They follow `eyeColor`, which goes to every audience.

**What stays as it was:**

- The non-owner views remain an allow-list (`SHARED_KEYS` in `talent.mapper.ts`).
- The B2 owner-only fields and the B1 / B3b measurement rule are unchanged.

## Tests

- **`src/shared/dto/talent.design-fields.spec.ts`:** the schema rules — dedupe, case, null, refusals, nothing required on create, and older views still parse.
- **`src/modules/talent/talent.mapper.spec.ts`:** each audience's fields, and rows from before the migration reading as not said.
- **`src/modules/talent/talent.service.spec.ts`:** a credit's project type is checked against the live list, an archived one is refused with nothing stored, and there is no lookup without one.
- **`test/integration/talent-design-fields.spec.ts`:** end to end —
  - create and patch;
  - absent, null and replace;
  - 400 at each path;
  - an older build's whole-profile save;
  - the five audiences on both public reads;
  - credits with a live key, an unknown key, and none.

The admin repository keeps an identical copy of `src/shared`: the two shared files changed here go to it in a mirror PR.
