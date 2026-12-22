export const UserRoleValues = ["TALENT", "PRODUCER", "ADMIN"] as const;
export type UserRole = (typeof UserRoleValues)[number];
export const Roles = {
  TALENT: "TALENT",
  PRODUCER: "PRODUCER",
  ADMIN: "ADMIN",
} as const satisfies Record<string, UserRole>;

export const GenderValues = ["MALE", "FEMALE", "OTHER"] as const;
export type Gender = (typeof GenderValues)[number];

// =============================================================================
// UX phase B3a — the new gender list (docs/ux-phase/B3a-value-lists.md).
// -----------------------------------------------------------------------------
// The `gender` key keeps GenderValues: shipped app builds send it back on
// every profile save and check it against that list, so it never carries a
// value they do not know. The new list travels in its own key,
// `genderIdentity` (GenderIdentityValues). The column holds either list
// (StoredGenderValues): an old build's OTHER stays OTHER until the separate
// value-mapping migration runs.
// =============================================================================
export const GenderIdentityValues = [
  "MALE",
  "FEMALE",
  "NON_BINARY",
  "PREFER_NOT_TO_SAY",
] as const;
export type GenderIdentity = (typeof GenderIdentityValues)[number];

/** Every value TalentProfile.gender and Role.gender can hold. */
export const StoredGenderValues = [
  ...GenderValues,
  "NON_BINARY",
  "PREFER_NOT_TO_SAY",
] as const;
export type StoredGender = (typeof StoredGenderValues)[number];

/** The `gender` key: NON_BINARY and PREFER_NOT_TO_SAY read OTHER. */
export function genderOf(stored: StoredGender): Gender {
  return stored === "NON_BINARY" || stored === "PREFER_NOT_TO_SAY"
    ? "OTHER"
    : stored;
}

/**
 * The `genderIdentity` key. OTHER never said which identity, so it reads
 * PREFER_NOT_TO_SAY: NON_BINARY would state a fact the talent never gave.
 */
export function genderIdentityOf(stored: StoredGender): GenderIdentity {
  return stored === "OTHER" ? "PREFER_NOT_TO_SAY" : stored;
}

/**
 * The stored talent genders a search filter finds. OTHER (an old build's
 * filter) finds everyone the `gender` key shows as OTHER; a value of the new
 * list finds the talents whose `genderIdentity` reads it, so
 * PREFER_NOT_TO_SAY also finds a stored OTHER.
 */
export function talentGendersFound(filter: StoredGender): StoredGender[] {
  return StoredGenderValues.filter((stored) =>
    filter === "OTHER"
      ? genderOf(stored) === "OTHER"
      : genderIdentityOf(stored) === filter,
  );
}

/**
 * Does a role's gender take this talent? Compared on the `gender` list, so
 * every pairing keeps the answer it had before the new values: a role for
 * OTHER (a row from before production round 1) takes a talent stored OTHER,
 * and anyone neither male nor female. Null takes everyone.
 */
export function roleGenderTakes(
  role: StoredGender | null,
  talent: StoredGender,
): boolean {
  return role === null || genderOf(role) === genderOf(talent);
}

/** The stored role genders a role-feed gender filter finds (same rule). */
export function roleGendersFound(filter: StoredGender): StoredGender[] {
  return StoredGenderValues.filter(
    (stored) => genderOf(stored) === genderOf(filter),
  );
}

// Production round 1 (decision 4) — what a ROLE can ask for. A casting call
// targets men or women; the talent-side Gender enum (with OTHER) is untouched.
export const RoleGenderValues = [
  "MALE",
  "FEMALE",
] as const satisfies readonly Gender[];
export type RoleGender = (typeof RoleGenderValues)[number];

export const VerificationStatusValues = [
  "PENDING",
  "APPROVED",
  "REJECTED",
  "EXPIRED",
] as const;
export type VerificationStatus = (typeof VerificationStatusValues)[number];

export const VerificationKindValues = [
  "FILM_SYNDICATE", // Egyptian Film Syndicate license
  "COMMERCIAL_REGISTRY", // Egyptian Commercial Registry number / scan
  "PORTFOLIO_URL", // IMDb, company website, Behance, etc.
  "REFERENCE", // Referral by an existing verified producer
  // ON-SET Phase 6 — talent identity. These two are the only kinds that
  // put a government identity document in our storage, and the reason the
  // private pipeline exists at all.
  "NATIONAL_ID",
  "PASSPORT",
  // Round 4 set 2 — producer business verification (see
  // PRODUCER_REQUIRED_KINDS / PRODUCER_OPTIONAL_KINDS below for who files
  // which, and which of them verify).
  "TAX_ID", // tax card scan + the tax registration number (taxIdNumber)
  "REPRESENTATIVE_ID", // the company representative's national ID, front AND back
  "BUSINESS_LICENSE", // optional, any company
  "AGENCY_CREDENTIALS", // optional, meant for agencies
] as const;
export type VerificationKind = (typeof VerificationKindValues)[number];

// --- ON-SET Phase 6: verification kind taxonomy ------------------------------
// Every kind answers "what evidence did the user hand us", and there are
// exactly two answers. Getting this split wrong is how an identity document
// ends up in a public URL column, so the taxonomy is data, not convention.

/**
 * Evidence is a link the user already publishes to the world — an IMDb page,
 * a company site. Nothing is uploaded and nothing is ours to delete.
 */
export const VERIFICATION_LINK_KINDS = ["PORTFOLIO_URL", "REFERENCE"] as const;

/**
 * Evidence is a scan we store privately, show to one reviewer, and destroy.
 * These kinds must NEVER carry a `documentUrl`.
 */
export const VERIFICATION_DOCUMENT_KINDS = [
  "FILM_SYNDICATE",
  "COMMERCIAL_REGISTRY",
  "NATIONAL_ID",
  "PASSPORT",
  "TAX_ID",
  "REPRESENTATIVE_ID",
  "BUSINESS_LICENSE",
  "AGENCY_CREDENTIALS",
] as const;

/**
 * Kinds a talent may file. Since round 4 set 2 an INDIVIDUAL producer files
 * the same two (NATIONAL_ID required, PASSPORT optional: see
 * PRODUCER_REQUIRED_KINDS), so "talent kind" no longer means "filed by a
 * talent" — ask who filed the row, not what kind it is. Either still
 * verifies a talent.
 */
export const VERIFICATION_TALENT_KINDS = ["NATIONAL_ID", "PASSPORT"] as const;

/**
 * Producer kinds from before round 4 set 2 that are NOT part of the business
 * verification. Still accepted, so older builds keep working, but an
 * approval of one no longer counts toward the producer's approval.
 */
export const VERIFICATION_PRODUCER_LEGACY_KINDS = [
  "FILM_SYNDICATE",
  "PORTFOLIO_URL",
  "REFERENCE",
] as const satisfies readonly VerificationKind[];

/**
 * Every kind a producer may file, whatever the entity type. Which of them
 * a given producer may file is `producerKindsFor(entityType)`.
 */
export const VERIFICATION_PRODUCER_KINDS = [
  "FILM_SYNDICATE",
  "COMMERCIAL_REGISTRY",
  "PORTFOLIO_URL",
  "REFERENCE",
  "TAX_ID",
  "REPRESENTATIVE_ID",
  "BUSINESS_LICENSE",
  "AGENCY_CREDENTIALS",
  "NATIONAL_ID",
  "PASSPORT",
] as const satisfies readonly VerificationKind[];

/** Kinds whose document has a reverse side (sent as `backKey`). */
export const VERIFICATION_TWO_SIDED_KINDS = [
  "NATIONAL_ID",
  "REPRESENTATIVE_ID",
] as const satisfies readonly VerificationKind[];

/**
 * Two-sided kinds whose back is REQUIRED by the input schema. A talent's
 * NATIONAL_ID keeps an optional back (older builds send the front only); a
 * producer's NATIONAL_ID needs both sides, which the server checks because
 * the schema cannot see who is filing.
 */
export const VERIFICATION_BACK_REQUIRED_KINDS = [
  "REPRESENTATIVE_ID",
] as const satisfies readonly VerificationKind[];

/**
 * Kinds whose document is a person's ID. Its number is personal data: an
 * admin may not enter it as a `referenceNumber` on approve (400), and it is
 * never shown on the producer trust card.
 */
export const VERIFICATION_PERSONAL_ID_KINDS = [
  "NATIONAL_ID",
  "PASSPORT",
  "REPRESENTATIVE_ID",
] as const satisfies readonly VerificationKind[];

/**
 * Licence kinds: the only rows whose reviewer-entered `referenceNumber` the
 * public producer trust card shows ("Film Syndicate licence #4471"). The tax
 * card (TAX_ID) is deliberately not one — its number is never published.
 */
export const VERIFICATION_LICENCE_KINDS = [
  "COMMERCIAL_REGISTRY",
  "FILM_SYNDICATE",
  "BUSINESS_LICENSE",
] as const satisfies readonly VerificationKind[];

export function isVerificationLinkKind(kind: VerificationKind): boolean {
  return (VERIFICATION_LINK_KINDS as readonly string[]).includes(kind);
}

export function isVerificationTalentKind(kind: VerificationKind): boolean {
  return (VERIFICATION_TALENT_KINDS as readonly string[]).includes(kind);
}

export function isVerificationTwoSidedKind(kind: VerificationKind): boolean {
  return (VERIFICATION_TWO_SIDED_KINDS as readonly string[]).includes(kind);
}

export function isVerificationBackRequiredKind(
  kind: VerificationKind,
): boolean {
  return (VERIFICATION_BACK_REQUIRED_KINDS as readonly string[]).includes(kind);
}

export function isVerificationPersonalIdKind(kind: VerificationKind): boolean {
  return (VERIFICATION_PERSONAL_ID_KINDS as readonly string[]).includes(kind);
}

// --- Round 4 set 2: producer business verification ----------------------------

/**
 * Does the producer verify as a company or as a person? Drives which
 * documents are required. Mirrors Prisma's ProducerEntityType.
 */
export const ProducerEntityTypeValues = ["COMPANY", "INDIVIDUAL"] as const;
export type ProducerEntityType = (typeof ProducerEntityTypeValues)[number];
export const ProducerEntityTypes = {
  Company: "COMPANY",
  Individual: "INDIVIDUAL",
} as const satisfies Record<string, ProducerEntityType>;

/**
 * Round 4 set 3: the producer's account group. A fixed code list, because it
 * decides entityType and the companyType set-2 builds read (the table is
 * PRODUCER_ACCOUNT_GROUPS); the account TYPES inside a group are
 * admin-managed. Mirrors Prisma's ProducerAccountGroup.
 */
export const ProducerAccountGroupValues = [
  "AGENCY",
  "PRODUCTION_COMPANY",
  "INDEPENDENT",
  "BRAND",
] as const;
export type ProducerAccountGroup = (typeof ProducerAccountGroupValues)[number];
export const ProducerAccountGroups = {
  Agency: "AGENCY",
  ProductionCompany: "PRODUCTION_COMPANY",
  Independent: "INDEPENDENT",
  Brand: "BRAND",
} as const satisfies Record<string, ProducerAccountGroup>;

/**
 * What a producer must have approved, per entity type. Each inner list is ONE
 * requirement, and any one kind in it satisfies that requirement. Owner
 * decision 2026-12-17: a producer needs its national ID only — a company its
 * representative's Egyptian national ID (REPRESENTATIVE_ID, both sides), an
 * individual its NATIONAL_ID (a passport no longer meets it).
 */
export const PRODUCER_REQUIRED_KINDS = {
  COMPANY: [["REPRESENTATIVE_ID"]],
  INDIVIDUAL: [["NATIONAL_ID"]],
} as const satisfies Record<
  ProducerEntityType,
  readonly (readonly VerificationKind[])[]
>;

/**
 * Kinds a producer may add to the case. Reviewed like the rest, but they
 * never grant, renew or move the approval dates. A company's registry and
 * tax card (TAX_ID still needs its taxIdNumber), and an individual's
 * passport, were required before 2026-12-17.
 */
export const PRODUCER_OPTIONAL_KINDS = {
  COMPANY: [
    "COMMERCIAL_REGISTRY",
    "TAX_ID",
    "BUSINESS_LICENSE",
    "AGENCY_CREDENTIALS",
  ],
  INDIVIDUAL: ["PASSPORT"],
} as const satisfies Record<ProducerEntityType, readonly VerificationKind[]>;

/** The producer's verification state, as GET /v1/verifications/me/summary says it. */
export const ProducerVerificationStateValues = [
  "NOT_SUBMITTED",
  "PENDING",
  "APPROVED",
  "REJECTED",
  "EXPIRED",
] as const;
export type ProducerVerificationState =
  (typeof ProducerVerificationStateValues)[number];
export const ProducerVerificationStates = {
  NotSubmitted: "NOT_SUBMITTED",
  Pending: "PENDING",
  Approved: "APPROVED",
  Rejected: "REJECTED",
  Expired: "EXPIRED",
} as const satisfies Record<string, ProducerVerificationState>;

/**
 * Kinds this producer may file: the required and optional kinds for its
 * entity type (in that order), plus legacy kinds.
 */
export function producerKindsFor(
  entityType: ProducerEntityType,
): readonly VerificationKind[] {
  return [
    ...PRODUCER_REQUIRED_KINDS[entityType].flat(),
    ...PRODUCER_OPTIONAL_KINDS[entityType],
    ...VERIFICATION_PRODUCER_LEGACY_KINDS,
  ];
}

/** The requirement (list of kinds) `kind` satisfies for this entity type, if any. */
export function producerRequirementOf(
  entityType: ProducerEntityType,
  kind: VerificationKind,
): readonly VerificationKind[] | undefined {
  return PRODUCER_REQUIRED_KINDS[entityType].find((kinds) =>
    (kinds as readonly string[]).includes(kind),
  );
}

export const ProjectStatusValues = [
  "DRAFT",
  "PENDING_REVIEW",
  "PUBLISHED",
  "CLOSED",
  "REJECTED",
] as const;
export type ProjectStatus = (typeof ProjectStatusValues)[number];

/**
 * Named lookup for the same values. Mirrors `BookingStatuses` — every
 * `=== 'PUBLISHED'` comparison in the codebase is a typo away from silently
 * never matching, and tsc cannot catch a string literal.
 */
export const ProjectStatuses = {
  DRAFT: "DRAFT",
  PENDING_REVIEW: "PENDING_REVIEW",
  PUBLISHED: "PUBLISHED",
  CLOSED: "CLOSED",
  REJECTED: "REJECTED",
} as const satisfies Record<string, ProjectStatus>;

export const ApplicationStatusValues = [
  "SUBMITTED",
  "SHORTLISTED",
  "REJECTED",
  "BOOKED",
  "WITHDRAWN",
] as const;
export type ApplicationStatus = (typeof ApplicationStatusValues)[number];

/**
 * Named lookup for the same values. There is no VIEWED — a Phase 8 smoke run
 * lost a probe to that phantom, and a named map is how you find that out at
 * compile time instead of from Postgres.
 */
export const ApplicationStatuses = {
  SUBMITTED: "SUBMITTED",
  SHORTLISTED: "SHORTLISTED",
  REJECTED: "REJECTED",
  BOOKED: "BOOKED",
  WITHDRAWN: "WITHDRAWN",
} as const satisfies Record<string, ApplicationStatus>;

// --- ON-SET Phase 2: canonical talent categories -----------------------------
// The ON-SET taxonomy collapsed the original eight categories to six,
// production round 3 retired VOICE_OVER, and round 4 set 3 (decisions 1 and
// 5) grew the list to nine types: VOICE_OVER is canonical again and the
// four modeling kinds are new. MODEL stays a live value meaning "model, kind
// not said yet": set-2 builds still offer it, it is stored as sent, and it
// matches the whole modeling family (shared/matching/categories-match.ts).
// These are the ONLY values the API emits and the only values new writes may
// persist. The legacy values below survive in the PG enum and in shipped
// mobile clients, so every INPUT boundary must accept them and coerce via
// coerceTalentCategory/normalizeTalentCategories — never add a legacy value
// back to this list. Order is the picker order, with MODEL last.
export const TalentCategoryValues = [
  "ACTOR",
  "COMMERCIAL_TALENT",
  "FASHION_MODEL",
  "BEAUTY_MODEL",
  "FITNESS_MODEL",
  "PARTS_MODEL",
  "CONTENT_CREATOR",
  "VOICE_OVER",
  "EXTRA",
  "MODEL",
] as const;
export type TalentCategory = (typeof TalentCategoryValues)[number];

/** "Modeling, any kind": the transitional value old builds still send. */
export const ANY_MODELING_CATEGORY = "MODEL" as const satisfies TalentCategory;

/** The four modeling kinds, in picker order. */
export const MODELING_TALENT_CATEGORIES = [
  "FASHION_MODEL",
  "BEAUTY_MODEL",
  "FITNESS_MODEL",
  "PARTS_MODEL",
] as const satisfies readonly TalentCategory[];
export type ModelingTalentCategory =
  (typeof MODELING_TALENT_CATEGORIES)[number];

/**
 * The nine types a picker in builds up to 21.1 offers, in picker order: every
 * value but MODEL. Pickers that follow the new design offer the five
 * (DESIGN_TALENT_TYPES, below).
 */
export const PICKABLE_TALENT_CATEGORIES = [
  "ACTOR",
  "COMMERCIAL_TALENT",
  "FASHION_MODEL",
  "BEAUTY_MODEL",
  "FITNESS_MODEL",
  "PARTS_MODEL",
  "CONTENT_CREATOR",
  "VOICE_OVER",
  "EXTRA",
] as const satisfies readonly Exclude<
  TalentCategory,
  typeof ANY_MODELING_CATEGORY
>[];
export type PickableTalentCategory =
  (typeof PICKABLE_TALENT_CATEGORIES)[number];

// --- The design's five talent types (decision 2026-12-22) ---------------------
// The new design offers five types. The stored values are not rewritten: a
// stored value is folded into one of the five wherever it is read, matched
// or filtered (shared/matching/categories-match.ts):
//   - the four modeling kinds and MODEL read as MODEL, the kind kept as a
//     detail (modelingKindsOf);
//   - EXTRA reads as ACTOR, on talents and on roles. It is never offered
//     again; a talent's stored EXTRA is kept while they keep Actor
//     (keepStoredExtra), so the old answer can come back.
// Builds that know the nine still send and read them: every one is still
// accepted and returned as stored.

/** The five types the new pickers offer, in picker order. */
export const DESIGN_TALENT_TYPES = [
  "ACTOR",
  "COMMERCIAL_TALENT",
  "MODEL",
  "CONTENT_CREATOR",
  "VOICE_OVER",
] as const satisfies readonly TalentCategory[];
export type DesignTalentType = (typeof DESIGN_TALENT_TYPES)[number];

/** Which of the five each stored value reads as. */
export const DESIGN_TALENT_TYPE_OF = {
  ACTOR: "ACTOR",
  COMMERCIAL_TALENT: "COMMERCIAL_TALENT",
  FASHION_MODEL: "MODEL",
  BEAUTY_MODEL: "MODEL",
  FITNESS_MODEL: "MODEL",
  PARTS_MODEL: "MODEL",
  CONTENT_CREATOR: "CONTENT_CREATOR",
  VOICE_OVER: "VOICE_OVER",
  EXTRA: "ACTOR",
  MODEL: "MODEL",
} as const satisfies Record<TalentCategory, DesignTalentType>;

/**
 * The five-type reading of a stored value. Undefined for a value outside
 * the canonical list (a legacy value a row might still hold).
 */
export function designTalentTypeOf(
  category: string,
): DesignTalentType | undefined {
  return (DESIGN_TALENT_TYPE_OF as Record<string, DesignTalentType>)[category];
}

/** The five-type reading of stored values: deduped, in picker order. */
export function designTalentTypes(
  categories: readonly string[],
): DesignTalentType[] {
  const held = new Set(categories.map(designTalentTypeOf));
  return DESIGN_TALENT_TYPES.filter((type) => held.has(type));
}

/** The modeling kinds held: the detail shown with Model, in picker order. */
export function modelingKindsOf(
  categories: readonly string[],
): ModelingTalentCategory[] {
  return MODELING_TALENT_CATEGORIES.filter((kind) => categories.includes(kind));
}

/**
 * A talent's categories write, keeping a stored EXTRA the writer could not
 * see: a build that shows the five sends ACTOR back for a talent stored as
 * EXTRA, and the old answer stays (unseen) as long as Actor does. A write
 * without ACTOR drops it with Actor. A write that names EXTRA (a build that
 * knows the nine) is stored as sent.
 */
export function keepStoredExtra(
  stored: readonly string[],
  next: readonly TalentCategory[],
): TalentCategory[] {
  return stored.includes("EXTRA") &&
    next.includes("ACTOR") &&
    !next.includes("EXTRA")
    ? [...next, "EXTRA"]
    : [...next];
}

// Retired categories. Locked mapping (user decision 2026-08-02):
// DANCER/SINGER → COMMERCIAL_TALENT, PRESENTER/PROMOTER → CONTENT_CREATOR;
// the Phase 2 migration preserved the old identity as a skill tag (see
// taxonomy/skills.ts LEGACY_CATEGORY_SKILL_TAGS). VOICE_OVER was retired to
// ACTOR in round 3 and is canonical again since round 4 set 3; the round-3
// remap (migration 20261124150000_retire_voice_over) is NOT reversed,
// because nothing recorded who had it.
export const LegacyTalentCategoryValues = [
  "DANCER",
  "SINGER",
  "PRESENTER",
  "PROMOTER",
] as const;
export type LegacyTalentCategory = (typeof LegacyTalentCategoryValues)[number];

export const LEGACY_TALENT_CATEGORY_MAP = {
  DANCER: "COMMERCIAL_TALENT",
  SINGER: "COMMERCIAL_TALENT",
  PRESENTER: "CONTENT_CREATOR",
  PROMOTER: "CONTENT_CREATOR",
} as const satisfies Record<LegacyTalentCategory, TalentCategory>;

// Union accepted at input boundaries (zod: z.enum(TalentCategoryInputValues)).
export const TalentCategoryInputValues = [
  ...TalentCategoryValues,
  ...LegacyTalentCategoryValues,
] as const;
export type TalentCategoryInput = (typeof TalentCategoryInputValues)[number];

export function coerceTalentCategory(
  value: string,
): TalentCategory | undefined {
  if ((TalentCategoryValues as readonly string[]).includes(value)) {
    return value as TalentCategory;
  }
  if ((LegacyTalentCategoryValues as readonly string[]).includes(value)) {
    return LEGACY_TALENT_CATEGORY_MAP[value as LegacyTalentCategory];
  }
  return undefined;
}

/** Coerce + drop unknowns + dedupe, preserving first-seen order. */
export function normalizeTalentCategories(
  values: readonly string[],
): TalentCategory[] {
  const out: TalentCategory[] = [];
  for (const value of values) {
    const canonical = coerceTalentCategory(value);
    if (canonical && !out.includes(canonical)) out.push(canonical);
  }
  return out;
}

// Round 4 set 3 (decision 5): one-time in-app prompts on the talent's own
// profile (TalentPublicView.pendingPrompts, owner only). MODELING_KIND asks a
// talent still holding MODEL which kind of modeling they do; VOICE_ACTING_BACK
// tells a talent who held a voice skill when voice acting was retired that it
// is back. Dismissed with POST /v1/talents/me/prompts/:prompt/dismiss.
export const TalentPromptValues = [
  "MODELING_KIND",
  "VOICE_ACTING_BACK",
] as const;
export type TalentPrompt = (typeof TalentPromptValues)[number];

// Production round 2 (decision 12): fourteen dialects, listed here in picker
// order (Egyptian group, Arabic group, OTHER last). The Postgres enum only
// ever grows by ADD VALUE, so its own order differs — nothing sorts on it.
// EGYPTIAN is the Cairene / general Egyptian dialect.
export const DialectValues = [
  "EGYPTIAN",
  "SAIDI",
  "ALEXANDRIAN",
  "CANAL",
  "FELLAHI",
  "BEDOUIN",
  "NUBIAN",
  "KHALEEJI",
  "LEVANTINE",
  "IRAQI",
  "MAGHREBI",
  "SUDANESE",
  "MSA",
  "OTHER",
] as const;
export type Dialect = (typeof DialectValues)[number];

/** Egyptian dialects, Cairene first — the pickers' first group. */
export const EGYPTIAN_DIALECTS = [
  "EGYPTIAN",
  "SAIDI",
  "ALEXANDRIAN",
  "CANAL",
  "FELLAHI",
  "BEDOUIN",
  "NUBIAN",
] as const satisfies readonly Dialect[];

/** Other Arabic dialects, MSA last — the pickers' second group. */
export const ARABIC_DIALECTS = [
  "KHALEEJI",
  "LEVANTINE",
  "IRAQI",
  "MAGHREBI",
  "SUDANESE",
  "MSA",
] as const satisfies readonly Dialect[];

/** Outside both groups; every picker lists it last. */
export const DIALECT_OTHER = "OTHER" as const satisfies Dialect;

export const DialectGroupIds = {
  Egyptian: "EGYPTIAN",
  Arabic: "ARABIC",
} as const satisfies Record<string, string>;
export type DialectGroupId =
  (typeof DialectGroupIds)[keyof typeof DialectGroupIds];

/** The grouped picker (decision 12). Clients label the group ids. */
export const DIALECT_GROUPS: readonly {
  readonly id: DialectGroupId;
  readonly dialects: readonly Dialect[];
}[] = [
  { id: DialectGroupIds.Egyptian, dialects: EGYPTIAN_DIALECTS },
  { id: DialectGroupIds.Arabic, dialects: ARABIC_DIALECTS },
];

/** Every dialect once, in picker order: the two groups, then OTHER. */
export const DIALECT_PICKER_ORDER: readonly Dialect[] = [
  ...EGYPTIAN_DIALECTS,
  ...ARABIC_DIALECTS,
  DIALECT_OTHER,
];

export const ProjectTypeValues = [
  "FILM",
  "TV",
  "COMMERCIAL",
  "SOCIAL",
  "EVENT",
  "MUSIC_VIDEO",
  "WEB",
  // Production round 1.
  "SHORT_FILM",
] as const;
export type ProjectType = (typeof ProjectTypeValues)[number];

// Production round 1 (decision 3) — RANGE: every day from shootStart to
// shootEnd. DAYS: only Project.shootDays; shootStart/shootEnd are derived =
// first/last day so every window-based sweep keeps working.
export const ShootModeValues = ["RANGE", "DAYS"] as const;
export type ShootMode = (typeof ShootModeValues)[number];
export const ShootModes = {
  Range: "RANGE",
  Days: "DAYS",
} as const satisfies Record<string, ShootMode>;

// ON-SET Phase 7 adds BARTER (goods/services in lieu of cash — extremely
// common on Egyptian commercial shoots). Every rule that keys off "is this
// paid" already tests `!== 'PAID'`, so BARTER inherits the correct
// behaviour: payAmountEgp must be null.
export const PayStatusValues = [
  "PAID",
  "UNPAID",
  "DEFERRED",
  "BARTER",
] as const;
export type PayStatus = (typeof PayStatusValues)[number];

// Production round 1 (decision 6) — what a producer can WRITE on a role.
// DEFERRED/BARTER stay in PayStatusValues because views still read the full
// enum (legacy rows were migrated to UNPAID, but the PG enum keeps them).
export const RolePayStatusValues = [
  "PAID",
  "UNPAID",
] as const satisfies readonly PayStatus[];
export type RolePayStatus = (typeof RolePayStatusValues)[number];

// ON-SET Phase 7 — discover feed ordering. MATCH ranks by role fit (see
// shared/matching/role-match.ts); NEWEST is the original chronological feed.
// There is deliberately no pay-ordered option: see the header of role-match.ts.
export const DiscoverSortValues = ["MATCH", "NEWEST"] as const;
export type DiscoverSort = (typeof DiscoverSortValues)[number];

// UX phase B3a: the visibility list. VERIFIED_PRODUCERS is new;
// APPLICATIONS_ONLY is a legacy value: still accepted, stored as sent and
// carried by the `visibility` key (shipped builds know it), and every rule
// treats it as HIDDEN (coerceProfileVisibility), the one value that does not
// widen who sees the talent.
export const ProfileVisibilityValues = [
  "PUBLIC",
  "VERIFIED_PRODUCERS",
  "HIDDEN",
] as const;
export type ProfileVisibility = (typeof ProfileVisibilityValues)[number];

// UX phase B3a: legacy visibility values; *InputValues is every value the
// API accepts, stores and carries.
export const LegacyProfileVisibilityValues = ["APPLICATIONS_ONLY"] as const;
export type LegacyProfileVisibility =
  (typeof LegacyProfileVisibilityValues)[number];
export const ProfileVisibilityInputValues = [
  ...ProfileVisibilityValues,
  ...LegacyProfileVisibilityValues,
] as const;
export type ProfileVisibilityInput =
  (typeof ProfileVisibilityInputValues)[number];

export function coerceProfileVisibility(
  value: ProfileVisibilityInput,
): ProfileVisibility {
  return value === "APPLICATIONS_ONLY" ? "HIDDEN" : value;
}

export const LocationPrecisionValues = ["CITY", "GOVERNORATE"] as const;
export type LocationPrecision = (typeof LocationPrecisionValues)[number];

// Production round 3 retired AUDIO (dialect voice samples). UX phase B3b:
// AUDIO is back as the talent's one voice sample. It never enters the
// gallery (GET /v1/media, TalentPublicView.media): it is read from
// TalentPublicView.voiceSample, so builds that know only IMAGE and VIDEO
// never meet it.
export const MediaKindValues = ["IMAGE", "VIDEO", "AUDIO"] as const;
export type MediaKind = (typeof MediaKindValues)[number];

// Social platforms a talent may link on their public profile. Rendered as
// an icon row; order of THIS array is the canonical display order offered
// in the editor. Adding a platform requires: new value here, a host
// allowlist entry in dto/talent.ts, an icon in the mobile social-icons
// file, and the mobile enums mirror.
export const SocialPlatformValues = [
  "INSTAGRAM",
  "TIKTOK",
  "YOUTUBE",
  "FACEBOOK",
  "X",
  "IMDB",
  // Round 4 set 3: added for producers (talent may use it too).
  "LINKEDIN",
  "WEBSITE",
] as const;
export type SocialPlatform = (typeof SocialPlatformValues)[number];

// --- Sprint 5: Booking aggregate ---------------------------------------------
// State machine documentation lives on the Prisma schema's Booking block;
// the values are mirrored here so the DTO layer + mobile copy stay in sync
// with Prisma. Adding a new status requires:
//   1. add to enum BookingStatus in prisma/schema.prisma
//   2. add to BookingStatusValues here
//   3. mirror in ecc-mobile/src/shared/enums (manual sync)
//   4. update isLegalBookingTransition + handlers in BookingService
export const BookingStatusValues = [
  "ISSUED",
  "ACCEPTED",
  "DECLINED",
  "CANCELLED",
  "COMPLETED",
] as const;
export type BookingStatus = (typeof BookingStatusValues)[number];

export const BookingStatuses = {
  ISSUED: "ISSUED",
  ACCEPTED: "ACCEPTED",
  DECLINED: "DECLINED",
  CANCELLED: "CANCELLED",
  COMPLETED: "COMPLETED",
} as const satisfies Record<string, BookingStatus>;

export function isBookingStatus(value: unknown): value is BookingStatus {
  return (
    typeof value === "string" &&
    (BookingStatusValues as readonly string[]).includes(value)
  );
}

// Round 4 simplification 02: who or what cancelled a booking. Mirrors enum
// BookingCancelReason in prisma/schema.prisma (PRODUCER: their cancel, or a
// reject / un-shortlist; TALENT: a withdrawal; BLOCKED: the talent blocked
// the producer before the shoot ended; SYSTEM: an account closure or the
// minor-roles cleanup). Not on the wire as such: BookingView carries
// `cancelledByViewer`, and `cancelReasonCode` "BLOCKED" for the talent only.
export const BookingCancelReasonValues = [
  "PRODUCER",
  "TALENT",
  "BLOCKED",
  "SYSTEM",
] as const;
export type BookingCancelReason = (typeof BookingCancelReasonValues)[number];

// --- Sprint 5: Notification module -------------------------------------------
// Each NotificationType string is a stable wire identifier — it ends up in
// the database AND in mobile push payloads later (Sprint 6), so renames are
// breaking changes. The pattern is `<DOMAIN>_<EVENT>` so the type alone
// makes the source aggregate obvious without joining the subjectType column.
export const NotificationTypeValues = [
  "APPLICATION_SHORTLISTED",
  "APPLICATION_REJECTED",
  "APPLICATION_WITHDRAWN",
  "BOOKING_ISSUED",
  "BOOKING_ACCEPTED",
  "BOOKING_DECLINED",
  "BOOKING_CANCELLED",
  "BOOKING_COMPLETED",
  // Sprint 6: messaging — a single row collapses runs of consecutive
  // messages from the same sender. The notification listener handles
  // the dedup logic, but the wire enum is stable.
  "MESSAGE_RECEIVED",
  // Sprint 8: review received — counterparty submitted a rating on a
  // completed booking shared by the recipient.
  "REVIEW_RECEIVED",
  // Sprint 10: producer invited talent to apply to a role.
  "INVITE_RECEIVED",
  // Sprint 10: a newly-published role matches the talent's categories.
  "ROLE_MATCHED",
  // Decision G: a live project's shoot dates moved.
  "PROJECT_DATES_CHANGED",
  // ON-SET Phase 6: a human reviewer decided an identity/licence check.
  "VERIFICATION_APPROVED",
  "VERIFICATION_REJECTED",
  // ON-SET Phase 7: a role the talent saved to drafts closes today.
  "SAVED_ROLE_DEADLINE",
  // ON-SET Phase 8: the scheduled-notification family. These are the only
  // types written by a cron rather than by a user action, which is why each
  // one needs a dedup stamp on the row it fires from — see the jobs in
  // modules/schedule.
  "SHOOT_REMINDER", // T-2 days before a confirmed shoot
  "SHOOT_TODAY", // shoot-day morning, carries the address
  "RATING_REMINDER", // nudge to review a counterparty after completion
  // QA 2026-11-02: moderation outcomes, written by the admin modules.
  "PROJECT_APPROVED", // params: project
  "PROJECT_REJECTED", // params: project, reason?
  "MODERATION_WARNING", // params: reason?
  "CONTENT_HIDDEN", // params: subjectType (ReportSubjectType), subjectTitle?
  "CONTENT_RESTORED", // params: subjectType (ReportSubjectType), subjectTitle?
  "REPORT_RESOLVED", // to the reporter; no params (never names the subject)
  // ON-SET 2 (T-05): roles went live for a saved search. params: count, search.
  "SAVED_SEARCH_MATCH",
  // ON-SET 2 (R-18/R-19): the producer's client sent picks through a client
  // link. params: role, count (favourites).
  "CLIENT_PICKS_RECEIVED",
  // Round 4 set 2: the producer's business verification. Written by the
  // expiry cron: EXPIRING 30 and 7 days before (params: days), EXPIRED when
  // the approval lapses. Both route to /verify-producer.
  "PRODUCER_VERIFICATION_EXPIRING",
  "PRODUCER_VERIFICATION_EXPIRED",
  // Talent referral program: an invitee was ID-verified and the inviter got
  // a seat back. params: seatsLeft. The app opens Invite friends.
  "REFERRAL_SEAT_EARNED",
  // Round 4 set 3: a talent's block withdrew or declined something on one of
  // the producer's projects. One per affected project, to the producer.
  // Neutral by design: never says "blocked" and never gives the reason.
  // params: talent, project. Routes to /projects/<projectId>.
  "TALENT_UNAVAILABLE",
  // Round 4 simplification 02: a talent's block cancelled one of the
  // producer's bookings (its shoot had not ended). One per booking, to the
  // producer. Neutral: says the booking was cancelled, never why. params:
  // talent, role, project. Routes to /applications/<applicationId>.
  "PRODUCER_BOOKING_CANCELLED",
  // UX phase B6: project team. INVITE to the invitee (a producer account
  // with a verified email; params: producer = the project's company,
  // project; routes to /project-invites). JOINED to the owner when an
  // invite is accepted (params: producer = the new member's company,
  // project; routes to /projects/<projectId>/team).
  "PROJECT_TEAM_INVITE",
  "PROJECT_TEAM_JOINED",
] as const;
export type NotificationType = (typeof NotificationTypeValues)[number];

export const NotificationTypes = {
  ApplicationShortlisted: "APPLICATION_SHORTLISTED",
  ApplicationRejected: "APPLICATION_REJECTED",
  ApplicationWithdrawn: "APPLICATION_WITHDRAWN",
  BookingIssued: "BOOKING_ISSUED",
  BookingAccepted: "BOOKING_ACCEPTED",
  BookingDeclined: "BOOKING_DECLINED",
  BookingCancelled: "BOOKING_CANCELLED",
  BookingCompleted: "BOOKING_COMPLETED",
  MessageReceived: "MESSAGE_RECEIVED",
  ReviewReceived: "REVIEW_RECEIVED",
  InviteReceived: "INVITE_RECEIVED",
  RoleMatched: "ROLE_MATCHED",
  ProjectDatesChanged: "PROJECT_DATES_CHANGED",
  VerificationApproved: "VERIFICATION_APPROVED",
  VerificationRejected: "VERIFICATION_REJECTED",
  SavedRoleDeadline: "SAVED_ROLE_DEADLINE",
  ShootReminder: "SHOOT_REMINDER",
  ShootToday: "SHOOT_TODAY",
  RatingReminder: "RATING_REMINDER",
  ProjectApproved: "PROJECT_APPROVED",
  ProjectRejected: "PROJECT_REJECTED",
  ModerationWarning: "MODERATION_WARNING",
  ContentHidden: "CONTENT_HIDDEN",
  ContentRestored: "CONTENT_RESTORED",
  ReportResolved: "REPORT_RESOLVED",
  SavedSearchMatch: "SAVED_SEARCH_MATCH",
  ClientPicksReceived: "CLIENT_PICKS_RECEIVED",
  ProducerVerificationExpiring: "PRODUCER_VERIFICATION_EXPIRING",
  ProducerVerificationExpired: "PRODUCER_VERIFICATION_EXPIRED",
  ReferralSeatEarned: "REFERRAL_SEAT_EARNED",
  TalentUnavailable: "TALENT_UNAVAILABLE",
  ProducerBookingCancelled: "PRODUCER_BOOKING_CANCELLED",
  // UX phase B6: project team.
  ProjectTeamInvite: "PROJECT_TEAM_INVITE",
  ProjectTeamJoined: "PROJECT_TEAM_JOINED",
} as const satisfies Record<string, NotificationType>;

// --- ON-SET Phase 8: notification priority -----------------------------------
// How urgently a notification reaches the phone. Derived at WRITE time from
// the event, never at read time — the row is the record of what we decided to
// do, and re-deriving it later would let a tier change rewrite history.
//
//   INSTANT   push with sound, high-importance channel. Reserved for outcomes
//             the user is waiting on: booking issued/accepted/declined,
//             application decided, shoot today.
//   STANDARD  push with the default sound. The safe default — anything the
//             classifier does not explicitly recognise lands here.
//   SILENT    bell row only, NO push. Ambient signal the user can find when
//             they look, and which must never wake a phone.
//
// The default matters more than the tiers: mapping something to SILENT by
// accident means a real result never reaches a phone, so `classifyPriority`
// falls back to STANDARD and never to SILENT.
export const NotificationPriorityValues = [
  "INSTANT",
  "STANDARD",
  "SILENT",
] as const;
export type NotificationPriority = (typeof NotificationPriorityValues)[number];

export const NotificationPriorities = {
  Instant: "INSTANT",
  Standard: "STANDARD",
  Silent: "SILENT",
} as const satisfies Record<string, NotificationPriority>;

// --- Schedule conflicts (deprecated) -------------------------------------------
/**
 * @deprecated Calendar removed in round 4 set 2; always no-conflict; field
 * removed next release.
 *
 * `conflict.status` on the one view that still sends a conflict object (see
 * dto/conflict.ts). The calendar's checker also answered CONFLICT and UNKNOWN,
 * and listed BOOKING / BLOCKED_DAY items; with the checker gone NONE is the
 * only value sent, so it is the only one listed. Builds that still enumerate
 * all three parse it unchanged.
 */
export const ConflictCheckValues = ["NONE"] as const;
export type ConflictCheck = (typeof ConflictCheckValues)[number];

/** @deprecated See ConflictCheckValues. */
export const ConflictChecks = {
  None: "NONE",
} as const satisfies Record<string, ConflictCheck>;

// Subject-type keys for the polymorphic `Notification.subjectType` column.
// Kept narrow to prevent typos at write sites and to enable an exhaustive
// switch over subject kinds when rendering deep-link routes.
export const NotificationSubjectTypeValues = [
  "application",
  "booking",
  "thread",
  "review",
  "invitation",
  // ON-SET Phase 6 — identity / licence review decision.
  "verification",
  // ON-SET Phase 7 — a saved casting call (deep-links to the role detail).
  "role",
  // QA 2026-11-02 — moderation outcomes: a project decision, a hidden or
  // restored piece of content, and a resolved report (to the reporter).
  "project",
  "profile",
  "message",
  "report",
  // ON-SET 2 (T-05) — a saved search's new-roles alert.
  "saved_search",
  // ON-SET 2 (R-18) — a client link's picks (deep-links to the link detail).
  "client_link",
] as const;
export type NotificationSubjectType =
  (typeof NotificationSubjectTypeValues)[number];

export const NotificationSubjectTypes = {
  Application: "application",
  Booking: "booking",
  Thread: "thread",
  Review: "review",
  Invitation: "invitation",
  Verification: "verification",
  Role: "role",
  Project: "project",
  Profile: "profile",
  Message: "message",
  Report: "report",
  SavedSearch: "saved_search",
  ClientLink: "client_link",
} as const satisfies Record<string, NotificationSubjectType>;

// --- Sprint 6: Messaging module ----------------------------------------------
// MessageKind separates user-typed text from system-narrated booking events.
// Mirror this in mobile shared/enums after every change.
export const MessageKindValues = ["USER", "SYSTEM"] as const;
export type MessageKind = (typeof MessageKindValues)[number];

export const MessageKinds = {
  User: "USER",
  System: "SYSTEM",
} as const satisfies Record<string, MessageKind>;

// Thread is a derived "open vs closed" state read off the closedAt column;
// kept as named string union so the mobile UI can switch on it without
// importing Date types into the wire model.
export const ThreadStateValues = ["OPEN", "CLOSED"] as const;
export type ThreadState = (typeof ThreadStateValues)[number];

// UX phase B2: why a reply target was refused (REPLY_TARGET_INVALID's
// params.reason). NOT_IN_THREAD covers an unknown id and a message of
// another thread alike, so other threads' ids are never confirmed.
export const ReplyTargetRefusalReasonValues = [
  "NOT_IN_THREAD",
  "SYSTEM_MESSAGE",
] as const;
export type ReplyTargetRefusalReason =
  (typeof ReplyTargetRefusalReasonValues)[number];

// Anti-leakage classifier — what kind of disallowed content was detected
// in a USER message body. Drives the sanitization label shown to the
// sender ("we removed a phone number / email / external link").
export const LeakageKindValues = ["PHONE", "EMAIL", "URL"] as const;
export type LeakageKind = (typeof LeakageKindValues)[number];

// --- Sprint 7: Push notifications --------------------------------------------
// Mirror Prisma's DevicePlatform enum exactly. Used by both the wire DTO
// for token registration and the PushService when filtering tokens.
export const DevicePlatformValues = ["IOS", "ANDROID", "WEB"] as const;
export type DevicePlatform = (typeof DevicePlatformValues)[number];

export const DevicePlatforms = {
  IOS: "IOS",
  ANDROID: "ANDROID",
  WEB: "WEB",
} as const satisfies Record<string, DevicePlatform>;

// Expo Go vs standalone (EAS) build. Different APNs/FCM credentials are
// used per build type; PushService chunks fan-out per buildType to
// avoid silent delivery failures.
export const DeviceBuildTypeValues = ["EXPO_GO", "STANDALONE"] as const;
export type DeviceBuildType = (typeof DeviceBuildTypeValues)[number];

export const DeviceBuildTypes = {
  ExpoGo: "EXPO_GO",
  Standalone: "STANDALONE",
} as const satisfies Record<string, DeviceBuildType>;

// --- Sprint 8: Reviews + reputation ----------------------------------------
// Direction tells you which side authored the review and which is its
// subject. PRODUCER_RATES_TALENT → producer authored, talent is subject;
// TALENT_RATES_PRODUCER → talent authored, producer is subject. Both
// sides can review independently after a booking COMPLETES.
export const RatingDirectionValues = [
  "PRODUCER_RATES_TALENT",
  "TALENT_RATES_PRODUCER",
] as const;
export type RatingDirection = (typeof RatingDirectionValues)[number];

export const RatingDirections = {
  ProducerRatesTalent: "PRODUCER_RATES_TALENT",
  TalentRatesProducer: "TALENT_RATES_PRODUCER",
} as const satisfies Record<string, RatingDirection>;

// --- Sprint 10: Invite-to-apply ----------------------------------------------
export const InvitationStatusValues = [
  "PENDING",
  "ACCEPTED",
  "DECLINED",
] as const;
export type InvitationStatus = (typeof InvitationStatusValues)[number];

export const InvitationStatuses = {
  Pending: "PENDING",
  Accepted: "ACCEPTED",
  Declined: "DECLINED",
} as const satisfies Record<string, InvitationStatus>;

// --- UX phase B6: project team -----------------------------------------------
// Mirrors the Postgres enums ProjectMemberPermission and ProjectInviteStatus.
// The owner is implicit (the user behind Project.producerId), so OWNER is a
// wire value only: ProjectPermission is what a reader holds on a project,
// ProjectMemberPermission what an invite or a member row can carry.
export const ProjectPermissionValues = [
  "OWNER",
  "EDITOR",
  "REVIEWER",
  "VIEWER",
] as const;
export type ProjectPermission = (typeof ProjectPermissionValues)[number];

export const ProjectMemberPermissionValues = [
  "EDITOR",
  "REVIEWER",
  "VIEWER",
] as const;
export type ProjectMemberPermission =
  (typeof ProjectMemberPermissionValues)[number];

export const ProjectPermissions = {
  Owner: "OWNER",
  Editor: "EDITOR",
  Reviewer: "REVIEWER",
  Viewer: "VIEWER",
} as const satisfies Record<string, ProjectPermission>;

// EXPIRED is also what a PENDING row past its expiresAt reads as.
export const ProjectInviteStatusValues = [
  "PENDING",
  "ACCEPTED",
  "DECLINED",
  "REVOKED",
  "EXPIRED",
] as const;
export type ProjectInviteStatus = (typeof ProjectInviteStatusValues)[number];

export const ProjectInviteStatuses = {
  Pending: "PENDING",
  Accepted: "ACCEPTED",
  Declined: "DECLINED",
  Revoked: "REVOKED",
  Expired: "EXPIRED",
} as const satisfies Record<string, ProjectInviteStatus>;

// --- ON-SET Phase 2: conversation status ---------------------------------------
// Denormalized inbox state stored on Thread and maintained exclusively by
// MessagingListener on booking/application transitions — NEVER derived at
// read time (the inbox list must stay a single index scan, no per-row
// booking join).
//   PENDING   — thread open, no accepted booking yet: anti-leakage redaction ON
//   CONFIRMED — latest booking ACCEPTED: contact details may be exchanged
//   ARCHIVED  — booking completed/cancelled or application terminal:
//               thread is read-only (closedAt set)
export const ConversationStatusValues = [
  "PENDING",
  "CONFIRMED",
  "ARCHIVED",
] as const;
export type ConversationStatus = (typeof ConversationStatusValues)[number];

export const ConversationStatuses = {
  Pending: "PENDING",
  Confirmed: "CONFIRMED",
  Archived: "ARCHIVED",
} as const satisfies Record<string, ConversationStatus>;

// --- ON-SET Phase 2: account types ---------------------------------------------
// Finer-grained than UserRole: distinguishes adult talent, kid talent
// (guardian-managed, Phase 10) and agent/client (producer-side). Backfilled
// from UserRole + TalentProfile.isMinor; ADMIN users stay NULL.
export const AccountTypeValues = [
  "ADULT_TALENT",
  "KID_TALENT",
  "AGENT_CLIENT",
] as const;
export type AccountType = (typeof AccountTypeValues)[number];

export const AccountTypes = {
  AdultTalent: "ADULT_TALENT",
  KidTalent: "KID_TALENT",
  AgentClient: "AGENT_CLIENT",
} as const satisfies Record<string, AccountType>;

// UX phase B1: what POST /v1/auth/account-type takes, the choice offered
// after sign-up. GUARDIAN (a parent or guardian managing a child's profile)
// is refused until that flow opens.
export const AccountTypeChoiceValues = [
  "TALENT",
  "PRODUCER",
  "GUARDIAN",
] as const;
export type AccountTypeChoice = (typeof AccountTypeChoiceValues)[number];

// --- ON-SET Phase 2: typed gallery shots ---------------------------------------
// Industry comp-card slot types. Existing assets backfill to OTHER; the
// typed-slot upload UX arrives in Phase 4. Talent profile phase (B1): NATURAL
// (everyday, unstyled photos for the Commercial tab) is appended; the PG enum
// only grows by ADD VALUE.
export const ShotTypeValues = [
  "HEADSHOT",
  "FULL_BODY",
  "PROFILE",
  "THREE_QUARTER",
  "DIGITALS",
  "OTHER",
  "NATURAL",
] as const;
export type ShotType = (typeof ShotTypeValues)[number];

// --- Talent profile phase (B1): profile tabs, availability, brands ----------
// The profile tabs a talent's categories open, in picker and tab order
// (taxonomy/profile.ts maps categories to tabs).
export const ProfileTabValues = ["ACTING", "COMMERCIAL", "MODELING"] as const;
export type ProfileTab = (typeof ProfileTabValues)[number];

// TalentProfile.availabilityStatus. UX phase B3a: LIMITED and NOT_AVAILABLE
// may carry availableFrom (a calendar day); once that day comes the status
// reads OPEN. BUSY (with busyUntil) and NOT_LOOKING are legacy values: still
// accepted and stored as sent; the `availabilityStatus` key (no shipped
// build reads it) carries them as the new list (effectiveAvailability in
// talent.mapper.ts).
export const AvailabilityStatusValues = [
  "OPEN",
  "LIMITED",
  "NOT_AVAILABLE",
] as const;
export type AvailabilityStatus = (typeof AvailabilityStatusValues)[number];

// UX phase B3a: legacy availability values.
export const LegacyAvailabilityStatusValues = ["BUSY", "NOT_LOOKING"] as const;
export type LegacyAvailabilityStatus =
  (typeof LegacyAvailabilityStatusValues)[number];
export const AvailabilityStatusInputValues = [
  ...AvailabilityStatusValues,
  ...LegacyAvailabilityStatusValues,
] as const;
export type AvailabilityStatusInput =
  (typeof AvailabilityStatusInputValues)[number];

// Category of a recent commercial (TalentProfile.recentBrands). Labels live
// in taxonomy/profile.ts BRAND_CATEGORY_LABELS.
export const BrandCategoryValues = [
  "FOOD_DRINKS",
  "TELECOM",
  "BANKING",
  "CARS",
  "BEAUTY",
  "FASHION",
  "TECH",
  "OTHER",
] as const;
export type BrandCategory = (typeof BrandCategoryValues)[number];

// --- ON-SET Phase 2: comp-card attribute enums ---------------------------------
// Wire identifiers for the ~20 structured profile attributes from the
// ON-SET prototype (dc-source.jsx OPTS). Display strings live in mobile
// i18n — these values are stable API/DB identifiers, not copy.
// UX phase B3a: SELECTED_GOVERNORATES (with TalentProfile.travelGovernorates)
// is new; INTERNATIONAL is a legacy value: still accepted, stored as sent and
// carried by the `travelReadiness` key (shipped builds know it), read as
// ALL_EGYPT by every rule (coerceTravelReadiness).
export const TravelReadinessValues = [
  "OWN_GOVERNORATE",
  "ALL_EGYPT",
  "SELECTED_GOVERNORATES",
] as const;
export type TravelReadiness = (typeof TravelReadinessValues)[number];

// UX phase B3a: legacy travel values and their reading. Abroad is not in the
// list; everyone who would travel abroad also travels across Egypt.
export const LegacyTravelReadinessValues = ["INTERNATIONAL"] as const;
export type LegacyTravelReadiness =
  (typeof LegacyTravelReadinessValues)[number];
export const TravelReadinessInputValues = [
  ...TravelReadinessValues,
  ...LegacyTravelReadinessValues,
] as const;
export type TravelReadinessInput = (typeof TravelReadinessInputValues)[number];

/**
 * UX phase B3a: a stored travelReadiness on the new list, for clients that
 * read the `travelReadiness` key (it carries the stored value).
 */
export function coerceTravelReadiness(
  value: TravelReadinessInput,
): TravelReadiness {
  return value === "INTERNATIONAL" ? "ALL_EGYPT" : value;
}

export const ClothingSizeValues = ["XS", "S", "M", "L", "XL", "XXL"] as const;
export type ClothingSize = (typeof ClothingSizeValues)[number];

export const HairColorValues = [
  "BLACK",
  "BROWN",
  "BLONDE",
  "RED",
  "GREY",
  // UX phase B3a: new values (every older value kept as is).
  "DARK_BROWN",
  "BALD",
] as const;
export type HairColor = (typeof HairColorValues)[number];

export const HairTextureValues = [
  "STRAIGHT",
  "WAVY",
  "CURLY",
  "COARSE",
] as const;
export type HairTexture = (typeof HairTextureValues)[number];

export const HairLengthValues = ["SHORT", "MEDIUM", "LONG"] as const;
export type HairLength = (typeof HairLengthValues)[number];

export const EyeColorValues = [
  "BROWN",
  "HAZEL",
  "GREEN",
  "BLUE",
  "GREY",
  // UX phase B3a: new value (every older value kept as is).
  "BLACK",
] as const;
export type EyeColor = (typeof EyeColorValues)[number];

// --- Design profile fields (docs/ux-phase/B9-design-profile-fields.md) ------
// Wire identifiers for the talent profile fields the new design shows. The
// Prisma enums of the same names hold the same values. Labels live in the app.
export const FacialHairValues = [
  "NONE",
  "STUBBLE",
  "SHORT_BEARD",
  "FULL_BEARD",
  "MOUSTACHE",
  "GOATEE",
] as const;
export type FacialHair = (typeof FacialHairValues)[number];

export const WorkScheduleValues = [
  "FLEXIBLE",
  "WEEKDAYS",
  "WEEKENDS",
  "EVENINGS",
] as const;
export type WorkSchedule = (typeof WorkScheduleValues)[number];

/** The design's Beginner / Intermediate / Advanced, one per profile tab. */
export const ExperienceLevelValues = [
  "BEGINNER",
  "INTERMEDIATE",
  "ADVANCED",
] as const;
export type ExperienceLevel = (typeof ExperienceLevelValues)[number];

/**
 * Actor (FILM_TV … COMEDY) and commercial (COMMERCIAL_ACTING … PRESENTING)
 * specializations. A model's is the modeling kind, a voice talent's comes
 * from the voice skills and a content creator's from contentTypes.
 */
export const TalentSpecializationValues = [
  "FILM_TV",
  "THEATRE",
  "COMEDY",
  "COMMERCIAL_ACTING",
  "PRODUCT_DEMO",
  "TESTIMONIAL",
  "PRESENTING",
] as const;
export type TalentSpecialization = (typeof TalentSpecializationValues)[number];

export const ActingGenreValues = [
  "DRAMA",
  "COMEDY",
  "THRILLER",
  "ACTION",
  "ROMANCE",
  "HORROR",
  "HISTORICAL",
  "FAMILY",
] as const;
export type ActingGenre = (typeof ActingGenreValues)[number];

/** The kinds of part the talent wants (BACKGROUND: background / crowd work). */
export const RolePreferenceValues = [
  "LEAD",
  "SUPPORTING",
  "SPEAKING",
  "NON_SPEAKING",
  "BACKGROUND",
] as const;
export type RolePreference = (typeof RolePreferenceValues)[number];

export const ModelingPreferenceValues = [
  "ECOMMERCE",
  "LOOKBOOK",
  "STREETWEAR",
  "FASHION_CAMPAIGN",
  "EDITORIAL",
] as const;
export type ModelingPreference = (typeof ModelingPreferenceValues)[number];

/**
 * The brand categories plus RETAIL and HOSPITALITY. Its own list, so builds
 * that read recentBrands (BrandCategoryValues) never meet a value they
 * don't know.
 */
export const IndustryValues = [
  "FOOD_DRINKS",
  "TELECOM",
  "BANKING",
  "CARS",
  "BEAUTY",
  "FASHION",
  "TECH",
  "RETAIL",
  "HOSPITALITY",
  "OTHER",
] as const;
export type Industry = (typeof IndustryValues)[number];

export const ContentTypeValues = [
  "UGC",
  "PRODUCT_PRESENTATION",
  "LIFESTYLE",
  "REVIEW",
  "TUTORIAL",
  "LIVE",
] as const;
export type ContentType = (typeof ContentTypeValues)[number];

export const CreditBillingValues = [
  "LEAD",
  "SUPPORTING",
  "FEATURED",
  "BACKGROUND",
] as const;
export type CreditBilling = (typeof CreditBillingValues)[number];

// UX phase B3a: body build (TalentProfile.build, a role criterion and a
// search filter). New attribute: no stored value to map.
export const BodyBuildValues = [
  "SLIM",
  "AVERAGE",
  "ATHLETIC",
  "BROAD",
] as const;
export type BodyBuild = (typeof BodyBuildValues)[number];

// Talent search phase: the producer talent search's sorts. Left out, the
// search keeps the order it always had (ready first for a picked type, then
// last active).
export const TalentSearchSortValues = ["BEST_FIT", "RECENT"] as const;
export type TalentSearchSort = (typeof TalentSearchSortValues)[number];

// Talent search phase: the blank details a maybe row is let in
// on (TalentSearchRow.missing).
export const TalentSearchMissingValues = [
  "HEIGHT",
  "BUILD",
  "HAIR_COLOR",
  "FREE_FROM",
] as const;
export type TalentSearchMissing = (typeof TalentSearchMissingValues)[number];

// Talent search phase: the languages the search's language filter takes,
// as the app stores them in TalentProfile.languages (the English name).
export const TalentSearchLanguageValues = [
  "Arabic",
  "English",
  "French",
  "German",
  "Italian",
  "Spanish",
  "Turkish",
  "Russian",
  "Chinese",
] as const;
export type TalentSearchLanguage = (typeof TalentSearchLanguageValues)[number];

// Talent search phase: the filters a zero count can suggest dropping
// (TalentCountResult.without). "age" is ageMin with ageMax, "height"
// heightMin with heightMax; skills, languages and dialects drop one value.
export const TalentCountFilterValues = [
  "governorate",
  "category",
  "gender",
  "age",
  "skills",
  "languages",
  "dialects",
  "height",
  "build",
  "hairColor",
  "freeFrom",
  "hasReel",
] as const;
export type TalentCountFilter = (typeof TalentCountFilterValues)[number];

export const EyewearValues = ["GLASSES", "LENSES", "NONE"] as const;
export type Eyewear = (typeof EyewearValues)[number];

export const BloodTypeValues = [
  "A_POS",
  "A_NEG",
  "B_POS",
  "B_NEG",
  "AB_POS",
  "AB_NEG",
  "O_POS",
  "O_NEG",
] as const;
export type BloodType = (typeof BloodTypeValues)[number];

export const MaritalStatusValues = ["SINGLE", "MARRIED", "DIVORCED"] as const;
export type MaritalStatus = (typeof MaritalStatusValues)[number];

export const EducationLevelValues = [
  "STUDENT",
  "DIPLOMA",
  "BACHELORS",
  "POSTGRADUATE",
] as const;
export type EducationLevel = (typeof EducationLevelValues)[number];

// ON-SET Phase 4: the prototype's spec grid shows skin tone but its hub
// never collects it — this column closes that gap. Egyptian casting
// register; display strings live in mobile i18n.
export const SkinToneValues = [
  "FAIR",
  "WHEAT",
  "TAN",
  "BROWN",
  "DEEP",
] as const;
export type SkinTone = (typeof SkinToneValues)[number];

// --- ON-SET Phase 2: role targeting --------------------------------------------
// Adult vs kid casting split on roles. KID stays disabled in the composer
// until kid accounts ship (Phase 10) but the column lands now.
export const RoleAgeGroupValues = ["ADULT", "KID"] as const;
export type RoleAgeGroup = (typeof RoleAgeGroupValues)[number];

/**
 * KID is in the database and is deliberately NOT writable through any input
 * schema until kid accounts ship (Phase 10). A casting call for minors that
 * nothing downstream is built to protect is worse than none.
 */
export const RoleAgeGroups = {
  ADULT: "ADULT",
  KID: "KID",
} as const satisfies Record<string, RoleAgeGroup>;

// --- ON-SET Phase 2: legal consent ---------------------------------------------
// Versioned consent records (UserConsent model). One row per acceptance —
// re-accepting a new version appends, never updates.
export const ConsentDocValues = ["TERMS", "PRIVACY"] as const;
export type ConsentDoc = (typeof ConsentDocValues)[number];

// UX phase B5: stored tick boxes. Each kind is one statement the app shows
// next to an action; its known versions live in constants/consents.ts. Stored
// in UserConsent.doc next to the legal documents above.
export const ConsentTickKindValues = [
  // UX phase B1: the sign-up tick (an adult), recorded by sign-up itself.
  "SIGNUP_AGE_CONFIRMATION",
  "APPLY_AVAILABLE_FOR_DATES",
  "APPLY_SHARE_PROFILE",
  "PROJECT_LEGITIMATE_CASTING",
  "OFFER_NO_PAYMENTS_OR_CONTRACTS",
  "REPORT_GOOD_FAITH",
  "PLAN_CONFIRMATION",
  // UX phase B7: the guardian's tick at guardian setup (required there).
  "GUARDIAN_CONSENT",
] as const;
export type ConsentTickKind = (typeof ConsentTickKindValues)[number];

// Every kind a UserConsent row can hold (Prisma enum ConsentDoc).
export const ConsentKindValues = [
  ...ConsentDocValues,
  ...ConsentTickKindValues,
] as const;
export type ConsentKind = (typeof ConsentKindValues)[number];

// What a stored tick was given for (Prisma enum ConsentContextType).
export const ConsentContextTypeValues = [
  "APPLICATION",
  "PROJECT",
  "BOOKING",
  "REPORT",
  // UX phase B4: a plan change (PlanChange row).
  "PLAN_CHANGE",
  // UX phase B7: the guardian consent tick, given for the child's profile.
  "TALENT_PROFILE",
] as const;
export type ConsentContextType = (typeof ConsentContextTypeValues)[number];

// UX phase B4: the account's plan (Prisma enum AccountPlan). Set from the app
// with no payment; no feature depends on it yet.
export const AccountPlanValues = ["FREE", "PRO"] as const;
export type AccountPlan = (typeof AccountPlanValues)[number];
