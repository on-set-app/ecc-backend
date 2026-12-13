import { Injectable } from "@nestjs/common";
import type { ProducerProfile } from "@prisma/client";

import {
  defaultEntityTypeFor,
  producerAccountGroup,
  PRODUCER_LOGO_KEY_SEGMENT,
  PRODUCER_PLAN_FEATURE_KEYS,
  type CreateProducerLogoUrlInput,
  type CreateProducerProfileInput,
  type ProducerLifetimeStats,
  type ProducerLogoUrlView,
  type ProducerPlanView,
  type ProducerOwnView,
  type ProducerPublicProfile,
  type ProducerEntityType,
  type ProducerPublicView,
  type UpdateProducerProfileInput,
} from "@shared";
import { ulid } from "ulid";

import { redactContactDetails } from "../../common/anti-leakage/anti-leakage";
import { NotFoundError, ValidationError } from "../../common/errors/app-error";
import {
  ProducerLogoKeyInvalidError,
  ProducerProfileExistsError,
} from "../../common/errors/domain-errors";
import { AppConfigService } from "../../config/config.service";
import { R2Service } from "../../infra/media/r2.service";
import { ProducerVerificationService } from "../verification/producer-verification.service";

import { toProducerPublicView } from "./producer.mapper";
import { ProducerRepository } from "./producer.repository";

/** Mirrors MEDIA_ALLOWED_IMAGE_TYPES, which the logo input already enums. */
const LOGO_EXTENSIONS: Record<
  CreateProducerLogoUrlInput["contentType"],
  string
> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

/**
 * Round 4 set 2 (owner Q2): the entity type follows the account group — a
 * production company, brand or agency verifies as COMPANY, an independent
 * professional (freelance) as INDIVIDUAL. An entityType the client sends
 * must match the group (400 VALIDATION_FAILED otherwise), so a production
 * company cannot verify on a personal ID. A companyType outside the four
 * groups (older rows) leaves entityType free: the given one, else
 * `fallback`.
 */
function entityTypeFor(
  companyType: string,
  given: ProducerEntityType | undefined,
  fallback: ProducerEntityType,
): ProducerEntityType {
  const group = producerAccountGroup(companyType);
  if (!group) return given ?? fallback;
  if (given !== undefined && given !== group.entityType) {
    throw new ValidationError(
      "Validation failed",
      `entityType ${given} does not match companyType "${companyType}" (${group.label.en}), which verifies as ${group.entityType}. Production companies, brands and agencies verify as COMPANY; independent professionals (freelance) as INDIVIDUAL.`,
    );
  }
  return group.entityType;
}

// Base shape for the public profile screen — bare view enriched with the
// fields that aren't on ProducerPublicView (city, memberSince). The
// productions[] + productionsTotal are added by the public controller.
export type ProducerPublicProfileBase = Omit<
  ProducerPublicProfile,
  "productions" | "productionsTotal"
>;

@Injectable()
export class ProducerService {
  constructor(
    private readonly repo: ProducerRepository,
    private readonly r2: R2Service,
    private readonly config: AppConfigService,
    private readonly producerVerification: ProducerVerificationService,
  ) {}

  async createForUser(
    userId: string,
    input: CreateProducerProfileInput,
  ): Promise<ProducerProfile> {
    const existing = await this.repo.findByUserId(userId);
    if (existing) {
      throw new ProducerProfileExistsError(
        "Producer profile already exists for this user",
      );
    }
    return this.repo.create({
      user: { connect: { id: userId } },
      companyName: redactContactDetails(input.companyName),
      companyType: input.companyType,
      city: input.city,
      governorate: input.governorate,
      website: input.website,
      foundedYear: input.foundedYear ?? null,
      // Round 4 set 2: decides which documents the verification needs.
      entityType: entityTypeFor(
        input.companyType,
        input.entityType,
        defaultEntityTypeFor(input.companyType),
      ),
    });
  }

  async updateOwn(
    userId: string,
    input: UpdateProducerProfileInput,
  ): Promise<ProducerProfile> {
    const current = await this.repo.findByUserId(userId);
    if (!current) throw new NotFoundError("Producer profile not found");
    // Round 4 set 2: entityType follows the account group (companyType);
    // a given entityType must match it.
    const entityType =
      input.companyType === undefined && input.entityType === undefined
        ? current.entityType
        : entityTypeFor(
            input.companyType ?? current.companyType,
            input.entityType,
            current.entityType,
          );
    const entityTypeChanged = entityType !== current.entityType;
    const updated = await this.repo.update(current.id, {
      ...(entityTypeChanged && { entityType }),
      // An approval the previous build granted carries no type yet: it was
      // granted for the type in force until now.
      ...(entityTypeChanged &&
        current.verified &&
        current.verifiedEntityType === null && {
          verifiedEntityType: current.entityType,
        }),
      ...(input.companyName !== undefined && {
        companyName: redactContactDetails(input.companyName),
      }),
      ...(input.companyType !== undefined && {
        companyType: input.companyType,
      }),
      ...(input.city !== undefined && { city: input.city }),
      ...(input.governorate !== undefined && {
        governorate: input.governorate,
      }),
      ...(input.website !== undefined && { website: input.website }),
      ...(input.foundedYear !== undefined && {
        foundedYear: input.foundedYear,
      }),
      ...(input.logoKey !== undefined && {
        logoUrl:
          input.logoKey === null
            ? null
            : this.logoUrlFromKey(current.id, input.logoKey),
      }),
    });
    if (!entityTypeChanged) return updated;
    // A different entityType needs a different set of documents. The badge
    // goes unless the approval covers the new type (it was granted for it,
    // or recent approvals cover it), and comes back on a change back while
    // that approval is still running.
    await this.producerVerification.recompute(userId, "ENTITY_TYPE_CHANGED");
    return this.getOwn(userId);
  }

  /**
   * Mint a one-shot upload URL for this producer's logo.
   *
   * Its own prefix and its own ownership check rather than a widening of the
   * talent media presign — see the note on ProjectService.createCoverUploadUrl
   * for why two actor classes never share one presign route.
   */
  async createLogoUploadUrl(
    userId: string,
    input: CreateProducerLogoUrlInput,
  ): Promise<ProducerLogoUrlView> {
    const profile = await this.getOwn(userId);
    const ext = LOGO_EXTENSIONS[input.contentType];
    const key = `producer/${profile.id}/${PRODUCER_LOGO_KEY_SEGMENT}/${ulid()}.${ext}`;
    const presigned = await this.r2.createPresignedPut({
      key,
      contentType: input.contentType,
      contentLength: input.sizeBytes,
    });
    // publicUrl deliberately dropped — see ProducerLogoUrlView.
    return {
      key: presigned.key,
      uploadUrl: presigned.uploadUrl,
      headers: presigned.headers,
      expiresAt: presigned.expiresAt.toISOString(),
    };
  }

  private logoUrlFromKey(producerId: string, key: string): string {
    const prefix = `producer/${producerId}/${PRODUCER_LOGO_KEY_SEGMENT}/`;
    const rest = key.startsWith(prefix) ? key.slice(prefix.length) : null;
    if (rest === null || rest.length === 0 || rest.includes("/")) {
      throw new ProducerLogoKeyInvalidError(
        "Logo key does not belong to this producer",
      );
    }
    return this.r2.publicUrlFor(key);
  }

  /** Lifetime numbers for the producer's own account screen. */
  async lifetimeStats(userId: string): Promise<ProducerLifetimeStats> {
    const profile = await this.getOwn(userId);
    return this.repo.lifetimeStats(profile.id);
  }

  /**
   * The plan preview. Nothing here starts a payment.
   *
   * The price is null unless the deployment configures one — a figure
   * rendered as settled when it is not is how a number nobody approved ends
   * up quoted back at you.
   */
  planPreview(): ProducerPlanView {
    return {
      id: "PRO",
      priceEgpPerMonth: this.config.plans.producerProMonthlyEgp,
      featureKeys: [...PRODUCER_PLAN_FEATURE_KEYS],
    };
  }

  async getOwn(userId: string): Promise<ProducerProfile> {
    const profile = await this.repo.findByUserId(userId);
    if (!profile) throw new NotFoundError("Producer profile not found");
    return profile;
  }

  /**
   * The producer's own profile as the wire view, with the same trust facts
   * the public read carries.
   *
   * Without this, `GET /producers/me` returned projectsCount 0 and null
   * licence details while `GET /public/producers/:id` returned the real
   * ones — the same DTO reporting two different truths depending on which
   * route you asked. A producer checking how their trust card looks would
   * have been shown a worse profile than everyone else sees.
   */
  async getOwnPublicView(userId: string): Promise<ProducerOwnView> {
    const profile = await this.getOwn(userId);
    const trust = await this.repo.findTrustFacts(profile);
    return {
      ...toProducerPublicView(profile, trust),
      city: profile.city,
      memberSince: profile.createdAt.toISOString(),
      entityType: profile.entityType,
    };
  }

  async getPublicView(id: string): Promise<ProducerPublicView> {
    const profile = await this.repo.findById(id);
    // QA 2026-11-02: a profile hidden by moderation reads as missing.
    if (!profile || profile.hiddenAt)
      throw new NotFoundError("Producer profile not found");
    const trust = await this.repo.findTrustFacts(profile);
    return toProducerPublicView(profile, trust);
  }

  /**
   * Rich public profile (Phase 1 of the Credits/Productions refactor).
   * Returns the bare ProducerPublicView enriched with the fields the public
   * profile screen needs: casting city + member-since timestamp. The
   * productions[] panel is composed by the public controller from
   * CreditsService — kept out of this layer so producer/credits stay
   * decoupled and the bare view path doesn't pay for a production query.
   */
  async getPublicProfile(id: string): Promise<ProducerPublicProfileBase> {
    const profile = await this.repo.findById(id);
    // Soft-deleted producers should 404 on their own public profile page —
    // unlike the talent-credits side, where a deleted producer's name is
    // still allowed to appear as part of the talent's work history.
    if (!profile || profile.deletedAt || profile.hiddenAt)
      throw new NotFoundError("Producer profile not found");
    const trust = await this.repo.findTrustFacts(profile);
    return {
      ...toProducerPublicView(profile, trust),
      city: profile.city,
      memberSince: profile.createdAt.toISOString(),
    };
  }
}
