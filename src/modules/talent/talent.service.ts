import { Injectable } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import type { Prisma, TalentProfile } from "@prisma/client";

import type {
  BlockedProducerList,
  CreateTalentProfileInput,
  ExternalCreditInput,
  ExternalCreditView,
  TalentCountQuery,
  TalentCountResult,
  TalentPublicView,
  TalentSearchQuery,
  TalentSearchResult,
  UpdateTalentPrivacyInput,
  UpdateTalentProfileInput,
} from "@shared";
import {
  BLOCKED_PRODUCERS_LIST_MAX,
  keepStoredExtra,
  coerceProfileVisibility,
  EXTERNAL_CREDITS_MAX,
  Events,
  READINESS_SECTION_KEYS,
  SKILL_LEVEL_CRITERIA,
  SkillLevelCriterionValues,
  skillLevelsAtLeast,
  TALENT_COUNT_SUGGESTIONS_MAX,
  type ProfileUpdatedPayload,
  type ReadinessSectionKey,
} from "@shared";

import type { AuthUser } from "../../common/decorators/current-user.decorator";
import { redactContactDetails } from "../../common/anti-leakage/anti-leakage";
import { NotFoundError } from "../../common/errors/app-error";
import {
  ContentHiddenByModerationError,
  ProducerNotApprovedForSearchError,
  ProducerNotVerifiedError,
  ProducerProfileRequiredError,
  TalentExternalCreditLimitError,
  TalentProfileExistsError,
  TalentProfileUnavailableError,
} from "../../common/errors/domain-errors";
import { GuardianMinors } from "../guardian/guardian-minors";
import { minorReachable, producerVerifiedNow } from "../guardian/minor-reach";
import { ProducerRepository } from "../producer/producer.repository";
import { SkillPickValidator } from "../skill-taxonomy/skill-picks";

import { computeCompleteness } from "./helpers/completeness";
import { isMinor } from "./helpers/age";
import { answeredTalentPrompts } from "./helpers/pending-prompts";
import {
  assertProfileDates,
  genderColumn,
  profileDataColumns,
  travelGovernoratesColumn,
} from "./helpers/profile-data";
import { isListedFor, isVerifiedProducer } from "./helpers/visibility";
import { sectionStamps } from "./helpers/readiness";
import {
  decodeTalentSearchCursor,
  encodeTalentSearchCursor,
} from "./helpers/search-cursor";
import { missingDetails, searchOrderOf } from "./search/search-plan";
import {
  droppableFilters,
  orderKeys,
  searchConditions,
  type OrderPosition,
  type TalentSearchCriteria,
} from "./search/search-sql";
import { slugBaseFromDisplayName } from "./helpers/slug";
import {
  toBlockedProducerView,
  toExternalCreditView,
  toTalentPublicView,
  toTalentSearchRow,
  type TalentWithMedia,
} from "./talent.mapper";
import { TalentRepository } from "./talent.repository";
import { ProjectTypeTaxonomyService } from "../project-type-taxonomy/project-type-taxonomy.service";
import { emitSettled } from "../../common/events/emit-settled";

// Comp-card write of travelReadiness also derives the legacy boolean so
// old clients filtering on openToTravel keep working (schema comment
// mandates Phase 4 wires this).
const TRAVEL_READINESS_HOME_ONLY = "OWN_GOVERNORATE";

/**
 * Talent profile phase (B4): the "can be none" sections a profile write
 * carries. Carrying the key is the answer, so [] (none), null (erase, stored
 * as []) and an unchanged list all count.
 */
function sectionsCarried(
  input: Partial<Record<ReadinessSectionKey, unknown>>,
): ReadinessSectionKey[] {
  return READINESS_SECTION_KEYS.filter((key) => input[key] !== undefined);
}

/** How a single profile was looked up: by its cuid, or by the share slug. */
type TalentLookup = "ID" | "SLUG";

@Injectable()
export class TalentService {
  constructor(
    private readonly repo: TalentRepository,
    // Producer repo is needed for the canSearchTalent gate on search().
    // Cross-module dependency mirrors ProjectService → ProducerRepository.
    private readonly producers: ProducerRepository,
    private readonly events: EventEmitter2,
    // Round 3: skill picks are checked against the live (admin-managed)
    // taxonomy, not a static list.
    private readonly skillPicks: SkillPickValidator,
    // UX phase B7: who may reach a minor's profile depends on the switch.
    private readonly guardianMinors: GuardianMinors,
    // Design profile fields: a credit's format is a live project type key.
    private readonly projectTypes: ProjectTypeTaxonomyService,
  ) {}

  async createForUser(
    userId: string,
    input: CreateTalentProfileInput,
  ): Promise<TalentProfile> {
    const existing = await this.repo.findByUserId(userId);
    if (existing) {
      throw new TalentProfileExistsError(
        "Talent profile already exists for this user",
      );
    }

    // Talent profile phase (B1): the exact Cairo-day re-check of the day and
    // month rules the shared schema reads leniently.
    assertProfileDates(input);

    // Validated against the live taxonomy; what gets stored (round 4 set 3:
    // never a null level).
    const skillsDetailed =
      input.skillsDetailed !== undefined
        ? await this.skillPicks.resolve(input.skillsDetailed, null)
        : undefined;

    const dob = new Date(input.dob);
    const minor = isMinor(dob);

    // skillsDetailed is the source of truth when provided: bare skill
    // values are mirrored into the legacy skills column in the same write
    // so search/matching keep reading one column.
    const skills =
      skillsDetailed !== undefined
        ? skillsDetailed.map((pick) => pick.skill)
        : input.skills;

    // A profile is created with zero media, so only profile-side items can
    // score. The computed `skills` mirror (not input.skills) is what gets
    // stored — score it, too.
    const { score: completeness } = computeCompleteness(
      { ...input, skills },
      [],
    );

    // travelReadiness is the new source of truth for travel intent; the
    // legacy boolean is derived on every write of it.
    const openToTravel =
      input.travelReadiness !== undefined
        ? input.travelReadiness !== TRAVEL_READINESS_HOME_ONLY
        : input.openToTravel;

    // B4: the sections this write answers (see sectionsCarried).
    const stamped = sectionsCarried(input);

    return this.repo.create(
      {
        user: { connect: { id: userId } },
        // QA 2026-11-02: names are public text — same redaction as the bio.
        displayName: redactContactDetails(input.displayName),
        dob,
        // UX phase B3a: genderIdentity (the new list) wins; the two agree.
        gender: input.genderIdentity ?? input.gender,
        // Phase 3 wizard asks governorate only; the column stays NOT NULL,
        // so an omitted city is stored as '' (views render it as-is and
        // clients hide empty cities).
        city: input.city ?? "",
        governorate: input.governorate,
        categories: input.categories,
        heightCm: input.heightCm,
        languages: input.languages,
        dialects: input.dialects,
        skills,
        ...(skillsDetailed !== undefined && { skillsDetailed }),
        ...(input.stageName !== undefined && {
          stageName: redactContactDetails(input.stageName),
        }),
        ...(input.weightKg !== undefined && { weightKg: input.weightKg }),
        openToTravel,
        // Q1.3: a public bio must not carry contact details (same rule as chat).
        bio: redactContactDetails(input.bio),
        ...(input.socialLinks !== undefined && {
          socialLinks: input.socialLinks,
        }),
        // Comp-card attributes (Phase 4) — explicit spreads, never a blind
        // spread of the input.
        ...(input.skinTone !== undefined && { skinTone: input.skinTone }),
        ...(input.clothingSize !== undefined && {
          clothingSize: input.clothingSize,
        }),
        ...(input.shoeSizeEu !== undefined && { shoeSizeEu: input.shoeSizeEu }),
        ...(input.hairColor !== undefined && { hairColor: input.hairColor }),
        ...(input.hairTexture !== undefined && {
          hairTexture: input.hairTexture,
        }),
        ...(input.hairLength !== undefined && { hairLength: input.hairLength }),
        ...(input.eyeColor !== undefined && { eyeColor: input.eyeColor }),
        ...(input.hasTattoo !== undefined && { hasTattoo: input.hasTattoo }),
        ...(input.hasTattoo === false
          ? { tattooLocation: null }
          : input.tattooLocation !== undefined && {
              tattooLocation: input.tattooLocation,
            }),
        ...(input.eyewear !== undefined && { eyewear: input.eyewear }),
        ...(input.hasBraces !== undefined && { hasBraces: input.hasBraces }),
        ...(input.isUnionMember !== undefined && {
          isUnionMember: input.isUnionMember,
        }),
        ...(input.hasPassport !== undefined && {
          hasPassport: input.hasPassport,
        }),
        ...(input.travelReadiness !== undefined && {
          travelReadiness: input.travelReadiness,
        }),
        // UX phase B3a.
        ...travelGovernoratesColumn(
          input.travelReadiness,
          input.travelGovernorates,
          [],
        ),
        ...(input.build !== undefined && { build: input.build }),
        ...(input.fears !== undefined && { fears: input.fears ?? [] }),
        ...(input.lookChanges !== undefined && {
          lookChanges: input.lookChanges ?? [],
        }),
        ...(input.bloodType !== undefined && { bloodType: input.bloodType }),
        ...(input.maritalStatus !== undefined && {
          maritalStatus: input.maritalStatus,
        }),
        ...(input.educationLevel !== undefined && {
          educationLevel: input.educationLevel,
        }),
        ...(input.allergies !== undefined && { allergies: input.allergies }),
        ...(input.scars !== undefined && { scars: input.scars }),
        // Talent profile phase (B1): explicit columns (helpers/profile-data).
        ...profileDataColumns(input),
        ...(stamped.length > 0 && {
          sectionsSavedAt: sectionStamps(stamped, new Date()),
        }),
        isMinor: minor,
        completeness,
      },
      slugBaseFromDisplayName(redactContactDetails(input.displayName)),
    );
  }

  async updateOwn(
    userId: string,
    input: UpdateTalentProfileInput,
  ): Promise<TalentProfile> {
    const current = await this.repo.findByUserId(userId);
    if (!current) throw new NotFoundError("Talent profile not found");

    // The five types (decision 2026-12-22): a stored EXTRA the writer could
    // not see stays while the talent keeps Actor.
    const categories =
      input.categories !== undefined
        ? keepStoredExtra(current.categories, input.categories)
        : undefined;

    // Talent profile phase (B1): same exact re-check as createForUser.
    assertProfileDates(input);
    // UX phase B3a: refused before any other work when it cannot be stored.
    const travelGovernorates = travelGovernoratesColumn(
      input.travelReadiness,
      input.travelGovernorates,
      current.travelGovernorates ?? [],
    );

    // Held picks stay valid; an omitted BACKGROUND / LICENCE level is kept.
    const skillsDetailed =
      input.skillsDetailed !== undefined
        ? await this.skillPicks.resolve(input.skillsDetailed, current)
        : undefined;

    // Same mirror rule as createForUser: a skillsDetailed write also
    // rewrites the legacy skills column.
    const skills =
      skillsDetailed !== undefined
        ? skillsDetailed.map((pick) => pick.skill)
        : input.skills;

    // Merge the incoming patch over the stored row so completeness v2 sees
    // the post-write state — including every comp-card attribute it counts.
    const merged: TalentWithMedia = {
      ...current,
      ...(input.displayName !== undefined && {
        displayName: redactContactDetails(input.displayName),
      }),
      ...(input.bio !== undefined && {
        bio: redactContactDetails(input.bio) ?? null,
      }),
      ...(categories !== undefined && { categories }),
      ...(skills !== undefined && { skills }),
      ...(input.languages !== undefined && { languages: input.languages }),
      ...(input.dialects !== undefined && { dialects: input.dialects }),
      ...(input.heightCm !== undefined && { heightCm: input.heightCm ?? null }),
      ...(input.socialLinks !== undefined && {
        socialLinks: input.socialLinks,
      }),
      ...(input.skinTone !== undefined && { skinTone: input.skinTone }),
      ...(input.clothingSize !== undefined && {
        clothingSize: input.clothingSize,
      }),
      ...(input.shoeSizeEu !== undefined && { shoeSizeEu: input.shoeSizeEu }),
      ...(input.hairColor !== undefined && { hairColor: input.hairColor }),
      ...(input.hairTexture !== undefined && {
        hairTexture: input.hairTexture,
      }),
      ...(input.hairLength !== undefined && { hairLength: input.hairLength }),
      ...(input.eyeColor !== undefined && { eyeColor: input.eyeColor }),
      ...(input.hasTattoo !== undefined && { hasTattoo: input.hasTattoo }),
      ...(input.eyewear !== undefined && { eyewear: input.eyewear }),
      ...(input.hasBraces !== undefined && { hasBraces: input.hasBraces }),
      ...(input.isUnionMember !== undefined && {
        isUnionMember: input.isUnionMember,
      }),
      ...(input.hasPassport !== undefined && {
        hasPassport: input.hasPassport,
      }),
      ...(input.travelReadiness !== undefined && {
        travelReadiness: input.travelReadiness,
      }),
      ...(input.bloodType !== undefined && { bloodType: input.bloodType }),
      ...(input.maritalStatus !== undefined && {
        maritalStatus: input.maritalStatus,
      }),
      ...(input.educationLevel !== undefined && {
        educationLevel: input.educationLevel,
      }),
      ...(input.allergies !== undefined && { allergies: input.allergies }),
      ...(input.scars !== undefined && { scars: input.scars }),
    };

    const { score: completeness } = computeCompleteness(
      merged,
      merged.mediaAssets ?? [],
    );

    // Round 4 set 3 (decision 5): a categories write that answers a one-time
    // prompt records it as handled in the same write, so it never comes back
    // (helpers/pending-prompts.ts).
    const answeredPrompts =
      categories !== undefined
        ? answeredTalentPrompts(current, categories)
        : [];

    const data: Prisma.TalentProfileUpdateInput = {
      ...(input.displayName !== undefined && {
        displayName: redactContactDetails(input.displayName),
      }),
      ...(input.bio !== undefined && { bio: redactContactDetails(input.bio) }),
      ...(categories !== undefined && { categories }),
      ...(answeredPrompts.length > 0 && {
        dismissedPrompts: { push: answeredPrompts },
      }),
      ...(skills !== undefined && { skills }),
      ...(skillsDetailed !== undefined && { skillsDetailed }),
      ...(input.stageName !== undefined && {
        stageName: redactContactDetails(input.stageName),
      }),
      ...(input.weightKg !== undefined && { weightKg: input.weightKg }),
      ...(input.languages !== undefined && { languages: input.languages }),
      ...(input.dialects !== undefined && { dialects: input.dialects }),
      ...(input.heightCm !== undefined && { heightCm: input.heightCm }),
      ...(input.city !== undefined && { city: input.city }),
      ...(input.governorate !== undefined && {
        governorate: input.governorate,
      }),
      // UX phase B3a: an old build's OTHER keeps a stored new value.
      ...genderColumn(input, current.gender),
      ...(input.openToTravel !== undefined && {
        openToTravel: input.openToTravel,
      }),
      // Full-array replace, same semantics as skills/languages.
      ...(input.socialLinks !== undefined && {
        socialLinks: input.socialLinks,
      }),
      // Comp-card attributes (Phase 4) — explicit spreads, never a blind
      // spread of the input.
      ...(input.skinTone !== undefined && { skinTone: input.skinTone }),
      ...(input.clothingSize !== undefined && {
        clothingSize: input.clothingSize,
      }),
      ...(input.shoeSizeEu !== undefined && { shoeSizeEu: input.shoeSizeEu }),
      ...(input.hairColor !== undefined && { hairColor: input.hairColor }),
      ...(input.hairTexture !== undefined && {
        hairTexture: input.hairTexture,
      }),
      ...(input.hairLength !== undefined && { hairLength: input.hairLength }),
      ...(input.eyeColor !== undefined && { eyeColor: input.eyeColor }),
      ...(input.hasTattoo !== undefined && { hasTattoo: input.hasTattoo }),
      ...(input.hasTattoo === false
        ? { tattooLocation: null }
        : input.tattooLocation !== undefined && {
            tattooLocation: input.tattooLocation,
          }),
      ...(input.eyewear !== undefined && { eyewear: input.eyewear }),
      ...(input.hasBraces !== undefined && { hasBraces: input.hasBraces }),
      ...(input.isUnionMember !== undefined && {
        isUnionMember: input.isUnionMember,
      }),
      ...(input.hasPassport !== undefined && {
        hasPassport: input.hasPassport,
      }),
      // UX phase B3a.
      ...(input.build !== undefined && { build: input.build }),
      ...(input.fears !== undefined && { fears: input.fears ?? [] }),
      ...(input.lookChanges !== undefined && {
        lookChanges: input.lookChanges ?? [],
      }),
      ...(input.bloodType !== undefined && { bloodType: input.bloodType }),
      ...(input.maritalStatus !== undefined && {
        maritalStatus: input.maritalStatus,
      }),
      ...(input.educationLevel !== undefined && {
        educationLevel: input.educationLevel,
      }),
      ...(input.allergies !== undefined && { allergies: input.allergies }),
      ...(input.scars !== undefined && { scars: input.scars }),
      // Talent profile phase (B1): explicit columns (helpers/profile-data).
      // availabilityStatus writes busyUntil (BUSY) and availableFrom (UX
      // phase B3a: LIMITED / NOT_AVAILABLE) with it.
      ...profileDataColumns(input),
      // travelReadiness last so its derived openToTravel wins over any
      // stale legacy boolean the same PATCH may carry.
      ...(input.travelReadiness !== undefined && {
        travelReadiness: input.travelReadiness,
        openToTravel: input.travelReadiness !== TRAVEL_READINESS_HOME_ONLY,
      }),
      // UX phase B3a: written with travelReadiness.
      ...travelGovernorates,
      completeness,
    };
    // B4: the section stamps go in the same transaction, which also
    // recomputes the ready tabs from the written row.
    const updated = await this.repo.update(current.id, data, {
      stampSections: sectionsCarried(input),
    });

    // ON-SET Phase 9: a skill change invalidates the denormalised ranking
    // keys on every application this talent has already sent. The event
    // carries the post-write list so the listener cannot race a later edit
    // and write back a stale ranking; the application module owns what to do
    // with it, so neither module imports the other.
    if (skills !== undefined) {
      const payload: ProfileUpdatedPayload = {
        userId,
        talentId: updated.id,
        skills: updated.skills,
      };
      await emitSettled(this.events, Events.ProfileUpdated, payload);
    }

    return updated;
  }

  async updatePrivacy(
    userId: string,
    input: UpdateTalentPrivacyInput,
  ): Promise<TalentProfile> {
    const current = await this.repo.findByUserId(userId);
    if (!current) throw new NotFoundError("Talent profile not found");
    // QA 2026-11-02: a hide is lifted by an admin, never by the owner
    // flipping visibility. The other privacy settings stay editable.
    if (
      current.hiddenAt !== null &&
      input.visibility !== undefined &&
      // UX phase B3a: compared as the rules read them (APPLICATIONS_ONLY is
      // HIDDEN).
      coerceProfileVisibility(input.visibility) !==
        coerceProfileVisibility(current.visibility)
    ) {
      throw new ContentHiddenByModerationError(
        "An admin hid this profile; contact support to restore it",
      );
    }
    return this.repo.update(current.id, {
      ...(input.visibility !== undefined && { visibility: input.visibility }),
      ...(input.hideAge !== undefined && { hideAge: input.hideAge }),
      ...(input.locationPrecision !== undefined && {
        locationPrecision: input.locationPrecision,
      }),
    });
  }

  /**
   * N-07 Blocked accounts: the talent's own blocks, newest first. Blocking
   * is capped at BLOCKED_PRODUCERS_MAX (= the list cap), so every block in
   * force is listed. Deleted producers are dropped BEFORE the cap applies,
   * so they never take a slot from a live one. The list is read from the
   * caller's profile only, so no talent can see another's blocks.
   */
  async listBlockedProducers(userId: string): Promise<BlockedProducerList> {
    const ids = await this.repo.findBlockedProducerIds(userId);
    if (ids === null) throw new NotFoundError("Talent profile not found");
    if (ids.length === 0) return { items: [] };
    const rows = await this.repo.findBlockedProducers(ids);
    const byId = new Map(rows.map((row) => [row.id, row]));
    // array_append stores the newest block last.
    const items = [...ids]
      .reverse()
      .flatMap((id) => {
        const row = byId.get(id);
        return row ? [toBlockedProducerView(row)] : [];
      })
      .slice(0, BLOCKED_PRODUCERS_LIST_MAX);
    return { items };
  }

  async getOwn(userId: string): Promise<TalentProfile> {
    const profile = await this.repo.findByUserId(userId);
    if (!profile) throw new NotFoundError("Talent profile not found");
    return profile;
  }

  /**
   * The talent's own view of a profile row read with its media and external
   * credits. Talent profile phase (B4): carries the live `readiness`, which
   * needs the credit count (On-Set credits are COMPLETED bookings, not on
   * the row).
   */
  async ownerView(profile: TalentProfile): Promise<TalentPublicView> {
    const creditCount = await this.repo.countReadinessCredits(profile.id);
    return toTalentPublicView(profile as TalentWithMedia, {
      audience: "OWNER",
      creditCount,
    });
  }

  /**
   * Recompute and persist the completeness score for a talent. Called after
   * media-side changes (media registered or removed) so the home-screen
   * progress ring and completenessHint reflect the new state without
   * requiring an unrelated PATCH /talents/me from the client.
   */
  async recomputeCompletenessForTalent(
    talentId: string,
  ): Promise<TalentProfile> {
    const talent = (await this.repo.findById(
      talentId,
    )) as TalentWithMedia | null;
    if (!talent) throw new NotFoundError("Talent profile not found");

    // The v2 helper filters soft-deleted assets itself — pass the raw rows.
    const { score: completeness } = computeCompleteness(
      talent,
      talent.mediaAssets ?? [],
    );

    return this.repo.update(talent.id, { completeness });
  }

  /** Cap-guarded add; emitted newest-first on TalentPublicView.externalCredits. */
  async addExternalCredit(
    userId: string,
    input: ExternalCreditInput,
  ): Promise<ExternalCreditView> {
    const current = await this.repo.findByUserId(userId);
    if (!current) throw new NotFoundError("Talent profile not found");
    // Design profile fields: 400 PROJECT_TYPE_INVALID for an unknown or
    // archived type, as on a project.
    if (input.projectTypeKey !== undefined) {
      await this.projectTypes.settable(input.projectTypeKey);
    }

    const created = await this.repo.createExternalCredit(
      current.id,
      {
        // QA 2026-11-02: public text, so the same redaction as the bio.
        title: redactContactDetails(input.title),
        url: input.url ?? null,
        year: input.year ?? null,
        client: redactContactDetails(input.client) ?? null,
        note: redactContactDetails(input.note) ?? null,
        projectTypeKey: input.projectTypeKey ?? null,
        billing: input.billing ?? null,
      },
      EXTERNAL_CREDITS_MAX,
    );
    if (!created) {
      throw new TalentExternalCreditLimitError(
        "External credit limit reached",
        `Maximum ${EXTERNAL_CREDITS_MAX} external credits per talent.`,
      );
    }
    return toExternalCreditView(created);
  }

  /** 404 on both "not found" and "not owned" — no ownership leak. */
  async deleteExternalCredit(userId: string, creditId: string): Promise<void> {
    const current = await this.repo.findByUserId(userId);
    if (!current) throw new NotFoundError("Talent profile not found");
    const deleted = await this.repo.deleteExternalCredit(current.id, creditId);
    if (deleted === 0) throw new NotFoundError("External credit not found");
  }

  /**
   * Gate a single-profile read for a reader with no relationship to the
   * talent: anonymous, another talent, an admin. Mirrors the four predicates
   * producer search already enforces (talent.repository.ts search()) — before
   * Phase 4 these reads only checked HIDDEN, so a soft-deleted account, an
   * APPLICATIONS_ONLY profile, or a minor without approved guardian consent
   * was fully readable to anyone holding the id. The share slug turns that
   * id into a human-readable URL people paste into chats, so the two paths
   * have to agree.
   *
   * These readers always get a plain 404 NOT_FOUND, never 403: a
   * distinguishable "hidden" status is an existence oracle that confirms
   * "this person had an account here". A producer is gated in
   * assertProducerMayView instead.
   */
  private assertReadableByViewer(talent: TalentWithMedia): void {
    if (!this.readableByAnyone(talent)) {
      throw new NotFoundError("Talent profile not found");
    }
  }

  /**
   * Would the anonymous read (GET /v1/public/talents/:id, the share link)
   * open this profile right now? The rule assertReadableByViewer enforces,
   * so `shareable` on producer and admin views can never disagree with it.
   * UX phase B7: a minor as minorReachableBy allows a reader who is not a
   * producer (never a guardian-managed profile; with the switch on, no
   * minor at all).
   */
  private readableByAnyone(talent: TalentWithMedia): boolean {
    return (
      !this.withheldFromEveryone(talent) &&
      this.minorReachableBy(talent, false) &&
      talent.visibility === "PUBLIC"
    );
  }

  /**
   * The predicates no relationship lifts: a soft-deleted account and a
   * moderation hide. A minor is the third (minorReachableBy), which depends
   * on who is looking.
   */
  private withheldFromEveryone(talent: TalentWithMedia): boolean {
    return talent.deletedAt !== null || talent.hiddenAt !== null;
  }

  /**
   * A minor without approved guardian consent reaches nobody; UX phase B7:
   * a guardian-managed one reaches only producers verified now, with the
   * switch on (minor-reach.ts).
   */
  private minorReachableBy(
    talent: TalentWithMedia,
    verifiedProducer: boolean,
  ): boolean {
    return minorReachable(talent, {
      switchOn: this.guardianMinors.isOn(),
      verifiedProducer,
    });
  }

  /**
   * `withSaved: false` skips the producer's `saved` lookup (the key is then
   * absent), for callers that use the read only as a gate, like the credits
   * drilldown. Access is decided the same either way.
   */
  async getPublicView(
    id: string,
    viewer?: AuthUser,
    opts: { withSaved?: boolean } = {},
  ): Promise<TalentPublicView> {
    const talent = (await this.repo.findById(id)) as TalentWithMedia | null;
    if (!talent) throw new NotFoundError("Talent profile not found");
    return this.viewFor(talent, viewer, "ID", opts.withSaved ?? true);
  }

  /**
   * The gate a producer meets on GET /v1/talents/:id (same errors, same
   * order), without building the view. Returns the profile row for features
   * that act on a profile the producer has open, like the invite sheet.
   */
  async assertProducerMayViewById(
    id: string,
    producerUserId: string,
  ): Promise<TalentProfile> {
    const talent = (await this.repo.findById(id)) as TalentWithMedia | null;
    if (!talent) throw new NotFoundError("Talent profile not found");
    await this.assertProducerMayView(talent, producerUserId, "ID");
    return talent;
  }

  /**
   * Q1.7 (QA F-21 / P-14). The visibility predicates above are about the
   * talent; assertProducerMayView adds the ones about the producer looking:
   *   - a producer the talent has blocked cannot read it, exactly as search
   *     already omits her — and is never told it is a block
   *   - a producer who has not unlocked talent search cannot open full
   *     profiles by deep link either — unless the talent applied to one of
   *     their projects, which is the applicant-review path
   */
  private async viewFor(
    talent: TalentWithMedia,
    viewer: AuthUser | undefined,
    lookup: TalentLookup,
    withSaved: boolean,
  ): Promise<TalentPublicView> {
    const isOwner = viewer?.userId === talent.userId;
    if (isOwner) return this.ownerView(talent);
    if (viewer?.role === "PRODUCER") {
      // Visibility for a producer depends on the two of them (the matrix in
      // docs/mvp-plan.md), so it is decided in assertProducerMayView.
      const producer = await this.assertProducerMayView(
        talent,
        viewer.userId,
        lookup,
        withSaved,
      );
      const view = {
        ...toTalentPublicView(talent, {
          audience: "CASTING",
          // Contact stays hidden until a booking is confirmed (product rule).
          revealContact: producer.booked,
          // Wardrobe and casting need weight; an unverified producer only
          // reaches a profile through their own applicants (N-6). Round 4
          // set 2: "verified" here means verified at some point — a producer
          // whose 12-month approval lapsed keeps casting its live projects.
          revealWeight: producer.verified,
        }),
        // UX phase B3a (app step 4b): may the app offer Share? The answer
        // only, never the visibility behind it.
        shareable: this.readableByAnyone(talent),
      };
      // B5: the viewing producer's own bookmark. Producer views only; every
      // other audience leaves the key out.
      return producer.saved === undefined
        ? view
        : { ...view, saved: producer.saved };
    }
    this.assertReadableByViewer(talent);
    if (viewer?.role === "ADMIN") {
      return {
        ...toTalentPublicView(talent, {
          audience: "CASTING",
          revealContact: true,
          revealWeight: true,
        }),
        // Admins reach this read only past assertReadableByViewer, so the
        // anonymous read opens too.
        shareable: true,
      };
    }
    // QA 2026-11-02: anonymous (share links — and any producer who drops
    // their token to dodge a block or the search lock) and other talents get
    // the public subset only.
    return toTalentPublicView(talent, { audience: "PUBLIC" });
  }

  /**
   * Returns the viewing producer once every gate has passed. In order:
   *   1. a soft-deleted account: 404 NOT_FOUND;
   *   2. a moderation hide, a minor this producer may not reach (UX phase
   *      B7, minorReachableBy), or a block of this producer: unavailable,
   *      whatever else holds;
   *   3. visibility (docs/mvp-plan.md, "Visibility Matrix"): PUBLIC shows;
   *      UX phase B3a: VERIFIED_PRODUCERS shows to a verified producer
   *      (helpers/visibility.ts). Otherwise (APPLICATIONS_ONLY and HIDDEN,
   *      or VERIFIED_PRODUCERS for an unverified producer) it shows to a
   *      producer the talent has an application with that it has not
   *      withdrawn (it opted in by applying; hiding later does not take back
   *      an application it left in place, 2026-12-17) or an accepted
   *      booking. Otherwise unavailable;
   *   4. the search lock (403), unless the talent applied to them.
   * With `withSaved` it also answers whether this producer saved the talent
   * (B5), looked up alongside steps 3 and 4.
   * Unavailable is 404 TALENT_PROFILE_UNAVAILABLE on a read by id, so the app
   * can say "no longer available" rather than "doesn't exist", and never
   * says why. On a share-slug read it is a plain 404 NOT_FOUND: an id is an
   * unguessable cuid a producer holds only from a list it was shown, but a
   * slug comes from the name and can be guessed.
   */
  private async assertProducerMayView(
    talent: TalentWithMedia,
    producerUserId: string,
    lookup: TalentLookup,
    withSaved = false,
  ): Promise<{
    id: string;
    verified: boolean;
    booked: boolean;
    saved?: boolean;
  }> {
    if (talent.deletedAt !== null) {
      throw new NotFoundError("Talent profile not found");
    }
    const unavailable = (): Error =>
      lookup === "ID"
        ? new TalentProfileUnavailableError("This profile is not available")
        : new NotFoundError("Talent profile not found");
    if (this.withheldFromEveryone(talent)) throw unavailable();
    const producer = await this.producers.findByUserId(producerUserId);
    const verifiedNow = producer !== null && producerVerifiedNow(producer);
    if (!this.minorReachableBy(talent, verifiedNow)) throw unavailable();
    if (!producer) {
      // No producer profile to relate to the talent: only PUBLIC exists.
      if (talent.visibility !== "PUBLIC") throw unavailable();
      throw new ProducerNotApprovedForSearchError(
        "Publish your first project to view talent profiles",
      );
    }
    if (talent.blockedProducers.includes(producer.id)) throw unavailable();
    // Started now, awaited once every check has passed, so it runs alongside
    // the lookups below. The no-op catch keeps a refusal from leaving its
    // rejection unhandled; awaiting it still throws.
    const savedLookup = withSaved
      ? this.repo.isSavedByProducer(talent.id, producer.id)
      : undefined;
    savedLookup?.catch(() => undefined);
    const booked = await this.repo.hasAcceptedBookingWithProducer(
      talent.id,
      producer.id,
    );
    if (
      !(await this.visibleToProducer(
        talent,
        producer.id,
        isVerifiedProducer(producer),
        booked,
      ))
    ) {
      throw unavailable();
    }
    if (!producer.canSearchTalent) {
      const applied = await this.repo.hasApplicationToProducer(
        talent.id,
        producer.id,
      );
      if (!applied) {
        // Same gate, more specific code: an unverified producer cannot
        // publish (round 4 set 2: it may submit, but a first approval
        // requires the business verification), so "publish first" is a dead
        // end for them — verifying is the step that unlocks this.
        if (!producer.verified) {
          throw new ProducerNotVerifiedError(
            "Verify your account to view talent profiles",
          );
        }
        throw new ProducerNotApprovedForSearchError(
          "Publish your first project to view talent profiles",
        );
      }
    }
    return {
      id: producer.id,
      verified: producer.verified === true || Boolean(producer.verifiedAt),
      booked,
      ...(savedLookup && { saved: await savedLookup }),
    };
  }

  /** Step 3 of assertProducerMayView: may this producer see the profile at all? */
  private async visibleToProducer(
    talent: TalentWithMedia,
    producerId: string,
    producerVerified: boolean,
    booked: boolean,
  ): Promise<boolean> {
    if (isListedFor(talent.visibility, producerVerified) || booked) return true;
    return this.repo.hasLiveApplicationToProducer(talent.id, producerId);
  }

  /**
   * Share-slug read (Phase 4). Identical payload + visibility branching as
   * getPublicView — only the lookup key differs, and a producer who may not
   * read the profile gets NOT_FOUND rather than TALENT_PROFILE_UNAVAILABLE.
   */
  async getPublicViewBySlug(
    slug: string,
    viewer?: AuthUser,
  ): Promise<TalentPublicView> {
    const talent = (await this.repo.findBySlug(slug)) as TalentWithMedia | null;
    if (!talent) throw new NotFoundError("Talent profile not found");
    return this.viewFor(talent, viewer, "SLUG", true);
  }

  /**
   * Producer-side talent search (Sprint 3). Gated by `canSearchTalent` —
   * only producers with at least one PUBLISHED project can browse the
   * talent directory. The flag is flipped atomically when ProjectService
   * approves the producer's first project.
   *
   * Talent search phase: the filters, the order and the maybe
   * rows are SQL (search/search-sql.ts); a request without the new keys
   * finds the same people in the same order as before. The repo returns
   * `limit + 1` rows so `nextCursor` needs no count query.
   */
  async search(
    userId: string,
    query: TalentSearchQuery,
  ): Promise<TalentSearchResult> {
    const producer = await this.searchingProducer(userId);
    const criteria = this.searchCriteria(producer, query);
    const order = searchOrderOf(query);
    // The keys' kinds and count depend on the order alone.
    const keys = orderKeys(order, []);
    const start = decodeTalentSearchCursor(query.cursor, order, keys);
    let after: OrderPosition | undefined;
    if (start.kind === "AFTER") {
      after = start.after;
    } else if (start.kind === "AFTER_ID") {
      const position = await this.repo.searchPosition(
        criteria,
        order,
        start.id,
      );
      // A pre-phase `{id}` cursor on a profile that is gone: Prisma's
      // cursor read nothing then, and neither does this.
      if (!position) return { items: [], nextCursor: null };
      after = position;
    }
    const hits = await this.repo.searchPage(
      criteria,
      order,
      after,
      query.limit,
    );
    const hasMore = hits.length > query.limit;
    const page = hasMore ? hits.slice(0, query.limit) : hits;
    const nextCursor =
      hasMore && page.length > 0
        ? encodeTalentSearchCursor(order, keys, page[page.length - 1].position)
        : null;
    return {
      items: page.map((hit) => {
        const row = toTalentSearchRow(hit.talent);
        if (hit.exact) return row;
        const missing = missingDetails(hit.talent, criteria);
        return missing.length > 0 ? { ...row, missing } : row;
      }),
      nextCursor,
    };
  }

  /**
   * Talent search phase: the live count behind the filter sheet, with the
   * search's own access checks. Exact matches and maybe rows,
   * each up to TALENT_COUNT_CAP. With `suggest`, a search that finds no one
   * at all also names up to three filters to drop: each with the exact
   * count it would give, biggest first (ties in TalentCountFilter order),
   * never one that would still give 0.
   */
  async count(
    userId: string,
    query: TalentCountQuery,
  ): Promise<TalentCountResult> {
    const producer = await this.searchingProducer(userId);
    const criteria = this.searchCriteria(producer, query);
    const now = new Date();
    const { exact, maybe } = await this.repo.countMatches(criteria, now);
    if (!query.suggest || exact > 0 || maybe > 0) return { exact, maybe };
    const drops = droppableFilters(searchConditions(criteria, now));
    const counts = await this.repo.countWithout(criteria, drops, now);
    const without = drops
      .map((drop, i) => ({ ...drop, count: counts[i] }))
      .filter((suggestion) => suggestion.count > 0)
      // Array.prototype.sort is stable: ties keep the list's order.
      .sort((a, b) => b.count - a.count)
      .slice(0, TALENT_COUNT_SUGGESTIONS_MAX);
    return { exact, maybe, without };
  }

  /** The producer behind a search or count, past the search gate. */
  private async searchingProducer(userId: string) {
    const producer = await this.producers.findByUserId(userId);
    if (!producer) {
      throw new ProducerProfileRequiredError(
        "Producer profile required to search talent",
      );
    }
    if (!producer.canSearchTalent) {
      throw new ProducerNotApprovedForSearchError(
        "Publish your first project to unlock talent search",
      );
    }
    return producer;
  }

  /** A search's or count's filters, and the rules for this producer. */
  private searchCriteria(
    producer: NonNullable<
      Awaited<ReturnType<ProducerRepository["findByUserId"]>>
    >,
    query: Omit<TalentCountQuery, "suggest">,
  ): TalentSearchCriteria {
    return {
      requestingProducerId: producer.id,
      // UX phase B3a: visibility for a verified producer.
      producerVerified: isVerifiedProducer(producer),
      // UX phase B7: the minor rule for this producer.
      minors: {
        switchOn: this.guardianMinors.isOn(),
        verifiedProducer: producerVerifiedNow(producer),
      },
      nameQuery: query.q,
      categories: query.category,
      gender: query.gender,
      governorates: query.governorate,
      // B3: matched on dob, or on an adult's playing age.
      ageRange: { min: query.ageMin, max: query.ageMax },
      skills: query.skills,
      languages: query.languages,
      dialects: query.dialects,
      height: { min: query.heightMin, max: query.heightMax },
      builds: query.build,
      hairColors: query.hairColor,
      freeFrom: query.freeFrom,
      hasReel: query.hasReel,
      openToTravel: query.openToTravel,
      // UX phase B3a: look and level filters.
      eyeColor: query.eyeColor,
      clothingSize: query.clothingSize,
      skillLevels: SkillLevelCriterionValues.flatMap((criterion) => {
        const min = query[criterion];
        return min === undefined
          ? []
          : [skillLevelsAtLeast(SKILL_LEVEL_CRITERIA[criterion], min)];
      }),
    };
  }
}
