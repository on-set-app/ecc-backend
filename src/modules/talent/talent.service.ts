import { Injectable } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import type { TalentProfile } from "@prisma/client";

import type {
  BlockedProducerList,
  CreateTalentProfileInput,
  ExternalCreditInput,
  ExternalCreditView,
  TalentPublicView,
  TalentSearchQuery,
  TalentSearchResult,
  UpdateTalentPrivacyInput,
  UpdateTalentProfileInput,
} from "@shared";
import {
  BLOCKED_PRODUCERS_LIST_MAX,
  EXTERNAL_CREDITS_MAX,
  Events,
  type ProfileUpdatedPayload,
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
import { decodeCursor, encodeCursor } from "../../common/pagination/cursor";
import { ProducerRepository } from "../producer/producer.repository";
import { SkillPickValidator } from "../skill-taxonomy/skill-picks";

import { computeCompleteness } from "./helpers/completeness";
import { isMinor } from "./helpers/age";
import { answeredTalentPrompts } from "./helpers/pending-prompts";
import { slugBaseFromDisplayName } from "./helpers/slug";
import {
  toBlockedProducerView,
  toExternalCreditView,
  toTalentPublicView,
  toTalentSearchRow,
  type TalentWithMedia,
} from "./talent.mapper";
import { TalentRepository } from "./talent.repository";
import { emitSettled } from "../../common/events/emit-settled";

// Comp-card write of travelReadiness also derives the legacy boolean so
// old clients filtering on openToTravel keep working (schema comment
// mandates Phase 4 wires this).
const TRAVEL_READINESS_HOME_ONLY = "OWN_GOVERNORATE";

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

    return this.repo.create(
      {
        user: { connect: { id: userId } },
        // QA 2026-11-02: names are public text — same redaction as the bio.
        displayName: redactContactDetails(input.displayName),
        dob,
        gender: input.gender,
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
      ...(input.categories !== undefined && { categories: input.categories }),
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
      input.categories !== undefined
        ? answeredTalentPrompts(current, input.categories)
        : [];

    const updated = await this.repo.update(current.id, {
      ...(input.displayName !== undefined && {
        displayName: redactContactDetails(input.displayName),
      }),
      ...(input.bio !== undefined && { bio: redactContactDetails(input.bio) }),
      ...(input.categories !== undefined && { categories: input.categories }),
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
      ...(input.gender !== undefined && { gender: input.gender }),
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
      // travelReadiness last so its derived openToTravel wins over any
      // stale legacy boolean the same PATCH may carry.
      ...(input.travelReadiness !== undefined && {
        travelReadiness: input.travelReadiness,
        openToTravel: input.travelReadiness !== TRAVEL_READINESS_HOME_ONLY,
      }),
      completeness,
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
      input.visibility !== current.visibility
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

    const created = await this.repo.createExternalCredit(
      current.id,
      {
        // QA 2026-11-02: public text, so the same redaction as the bio.
        title: redactContactDetails(input.title),
        url: input.url ?? null,
        year: input.year ?? null,
        client: redactContactDetails(input.client) ?? null,
        note: redactContactDetails(input.note) ?? null,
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
    if (this.withheldFromEveryone(talent) || talent.visibility !== "PUBLIC") {
      throw new NotFoundError("Talent profile not found");
    }
  }

  /**
   * The predicates no relationship lifts: a soft-deleted account, a
   * moderation hide, and a minor without approved guardian consent.
   */
  private withheldFromEveryone(talent: TalentWithMedia): boolean {
    return (
      talent.deletedAt !== null ||
      talent.hiddenAt !== null ||
      (talent.isMinor && talent.guardianConsentStatus !== "APPROVED")
    );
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
    if (isOwner) return toTalentPublicView(talent, { audience: "OWNER" });
    if (viewer?.role === "PRODUCER") {
      // Visibility for a producer depends on the two of them (the matrix in
      // docs/mvp-plan.md), so it is decided in assertProducerMayView.
      const producer = await this.assertProducerMayView(
        talent,
        viewer.userId,
        lookup,
        withSaved,
      );
      const view = toTalentPublicView(talent, {
        audience: "CASTING",
        // Contact stays hidden until a booking is confirmed (product rule).
        revealContact: producer.booked,
        // Wardrobe and casting need weight; an unverified producer only
        // reaches a profile through their own applicants (N-6). Round 4
        // set 2: "verified" here means verified at some point — a producer
        // whose 12-month approval lapsed keeps casting its live projects.
        revealWeight: producer.verified,
      });
      // B5: the viewing producer's own bookmark. Producer views only; every
      // other audience leaves the key out.
      return producer.saved === undefined
        ? view
        : { ...view, saved: producer.saved };
    }
    this.assertReadableByViewer(talent);
    if (viewer?.role === "ADMIN") {
      return toTalentPublicView(talent, {
        audience: "CASTING",
        revealContact: true,
        revealWeight: true,
      });
    }
    // QA 2026-11-02: anonymous (share links — and any producer who drops
    // their token to dodge a block or the search lock) and other talents get
    // the public subset only.
    return toTalentPublicView(talent, { audience: "PUBLIC" });
  }

  /**
   * Returns the viewing producer once every gate has passed. In order:
   *   1. a soft-deleted account: 404 NOT_FOUND;
   *   2. a moderation hide, a minor without approved guardian consent, or a
   *      block of this producer: unavailable, whatever else holds;
   *   3. visibility (docs/mvp-plan.md, "Visibility Matrix"): PUBLIC shows.
   *      APPLICATIONS_ONLY and HIDDEN show to a producer the talent has an
   *      application with that it has not withdrawn (it opted in by
   *      applying; hiding later does not take back an application it left
   *      in place, 2026-12-17) or an accepted booking. Otherwise unavailable;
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
    if (!(await this.visibleToProducer(talent, producer.id, booked))) {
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
    booked: boolean,
  ): Promise<boolean> {
    if (talent.visibility === "PUBLIC" || booked) return true;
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
   * Returns a cursor-paginated list of public views. The repo returns
   * `limit + 1` rows so we can compute `nextCursor` without a count query;
   * if fewer than `limit + 1` rows came back, we're at the end.
   */
  async search(
    userId: string,
    query: TalentSearchQuery,
  ): Promise<TalentSearchResult> {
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
    const cursorPayload = decodeCursor(query.cursor);
    // Age → dob bounds (year resolution is fine here; off-by-a-day on the
    // boundary is an accepted UX trade for not introducing a clock-skew
    // surface). dobMin = oldest allowed dob (= now - ageMax years), dobMax
    // = youngest allowed dob (= now - ageMin years).
    const now = new Date();
    const dobMin =
      query.ageMax !== undefined
        ? new Date(
            now.getFullYear() - query.ageMax - 1,
            now.getMonth(),
            now.getDate(),
          )
        : undefined;
    const dobMax =
      query.ageMin !== undefined
        ? new Date(
            now.getFullYear() - query.ageMin,
            now.getMonth(),
            now.getDate(),
          )
        : undefined;
    const rows = await this.repo.search({
      category: query.category,
      gender: query.gender,
      governorate: query.governorate,
      dobMin,
      dobMax,
      openToTravel: query.openToTravel,
      nameQuery: query.q,
      cursorId: cursorPayload?.id,
      limit: query.limit,
      requestingProducerId: producer.id,
    });
    const hasMore = rows.length > query.limit;
    const items = (
      hasMore ? rows.slice(0, query.limit) : rows
    ) as TalentWithMedia[];
    const nextCursor =
      hasMore && items.length > 0
        ? encodeCursor({ id: items[items.length - 1].id })
        : null;
    return {
      items: items.map((t) => toTalentSearchRow(t)),
      nextCursor,
    };
  }
}
