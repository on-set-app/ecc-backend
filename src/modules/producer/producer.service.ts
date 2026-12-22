import { Injectable } from "@nestjs/common";
import type { Prisma, ProducerProfile } from "@prisma/client";

import {
  DEFAULT_COUNTRY_CODE,
  producerAccountGroupMeta,
  ProducerHttpsLink,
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
import { ProducerAccountTypeValidator } from "../producer-account-type/producer-account-type.validator";
import { ProducerVerificationService } from "../verification/producer-verification.service";

import {
  accountGroupOf,
  accountTypeKeyOf,
  planProducerAccount,
} from "./producer-account.rules";
import {
  assertLinkKeepsPhoneHidden,
  assertPortfolioKeepsPhoneHidden,
  producerPlaceFields,
} from "./producer-profile.rules";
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

/** Public free text: contact details are redacted, empty reads as none. */
function aboutText(about: string | null | undefined): string | null {
  return about ? redactContactDetails(about) : null;
}

/**
 * Round 4 set 3: contactName / jobTitle belong to organisations. An
 * INDIVIDUAL account clears any stored value (planProducerAccount already
 * refused a non-null one sent with it); an organisation takes what was sent.
 * `groupEntityType` is the entity type of the group the account ends up in —
 * the one planProducerAccount checked against — not the stored entityType,
 * which a verified set-2 row can hold out of step with its group. One source
 * for both steps: a value either saves or is a 400, never silently dropped.
 */
function contactFields(
  input: Pick<UpdateProducerProfileInput, "contactName" | "jobTitle">,
  groupEntityType: ProducerEntityType,
  current: Pick<ProducerProfile, "contactName" | "jobTitle">,
): Pick<Prisma.ProducerProfileUpdateInput, "contactName" | "jobTitle"> {
  const data: Pick<
    Prisma.ProducerProfileUpdateInput,
    "contactName" | "jobTitle"
  > = {};
  for (const field of ["contactName", "jobTitle"] as const) {
    if (groupEntityType === "INDIVIDUAL") {
      if (current[field] !== null) data[field] = null;
    } else if (input[field] !== undefined) {
      data[field] = input[field];
    }
  }
  return data;
}

/**
 * UX phase B3b: the website a PATCH writes. A value equal to the stored one
 * is left as it is: older builds send the stored website back on every save,
 * and it may predate the https rule (or its length limit). Any other value
 * is held to ProducerHttpsLink, a 400 at `website` as the pipe would give,
 * and must not give out a phone number (producer-profile.rules).
 */
function websiteField(
  website: string | null | undefined,
  current: string | null,
): Pick<Prisma.ProducerProfileUpdateInput, "website"> {
  if (website === undefined) return {};
  if (website === null) return { website: null };
  if (website.trim() === current?.trim()) return {};
  const parsed = ProducerHttpsLink.safeParse(website);
  if (parsed.success) {
    assertLinkKeepsPhoneHidden(parsed.data, ["website"]);
    return { website: parsed.data };
  }
  const issues = parsed.error.issues.map((issue) => ({
    ...issue,
    path: ["website", ...issue.path],
  }));
  throw new ValidationError("Request validation failed", issues[0]?.message, {
    issues,
  });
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
    private readonly accountTypes: ProducerAccountTypeValidator,
  ) {}

  async createForUser(
    userId: string,
    input: CreateProducerProfileInput,
  ): Promise<ProducerProfile> {
    // UX phase B3b: the rules the pipe cannot check (producer-profile.rules),
    // first, as the pipe's would be.
    const place = producerPlaceFields(input, null);
    if (input.website !== undefined) {
      assertLinkKeepsPhoneHidden(input.website, ["website"]);
    }
    assertPortfolioKeepsPhoneHidden(input.portfolioLinks);
    const existing = await this.repo.findByUserId(userId);
    if (existing) {
      throw new ProducerProfileExistsError(
        "Producer profile already exists for this user",
      );
    }
    // Round 4 set 3: the group decides companyType and entityType (which
    // documents the verification needs); the type must be one of the group's.
    const account = planProducerAccount(input, null);
    const accountTypeKey = await this.accountTypes.resolveKey(
      account.group,
      input.accountTypeKey,
      null,
    );
    const organisation = account.entityType === "COMPANY";
    return this.repo.create({
      user: { connect: { id: userId } },
      companyName: redactContactDetails(input.companyName),
      companyType: producerAccountGroupMeta(account.group).value,
      city: place.city ?? input.city,
      governorate: place.governorate ?? input.governorate,
      website: input.website,
      foundedYear: input.foundedYear ?? null,
      entityType: account.entityType,
      accountGroup: account.group,
      accountType: { connect: { key: accountTypeKey } },
      ...(organisation && {
        contactName: input.contactName ?? null,
        jobTitle: input.jobTitle ?? null,
      }),
      about: aboutText(input.about),
      ...(input.socialLinks !== undefined && {
        socialLinks: input.socialLinks,
      }),
      // UX phase B3b.
      country: input.country ?? DEFAULT_COUNTRY_CODE,
      ...(input.portfolioLinks !== undefined && {
        portfolioLinks: input.portfolioLinks,
      }),
    });
  }

  async updateOwn(
    userId: string,
    input: UpdateProducerProfileInput,
  ): Promise<ProducerProfile> {
    const current = await this.repo.findByUserId(userId);
    if (!current) throw new NotFoundError("Producer profile not found");
    // Round 4 set 2/3: entityType follows the account group, and changes only
    // when the call names the group (accountGroup, companyType, entityType).
    const account = planProducerAccount(input, current);
    const accountTypeKey = await this.accountTypes.resolveKey(
      account.group,
      input.accountTypeKey,
      accountTypeKeyOf(current, accountGroupOf(current)),
    );
    const entityType = account.groupSent
      ? account.entityType
      : current.entityType;
    const entityTypeChanged = entityType !== current.entityType;
    const website = websiteField(input.website, current.website);
    // UX phase B3b.
    const place = producerPlaceFields(input, current);
    assertPortfolioKeepsPhoneHidden(input.portfolioLinks);
    const updated = await this.repo.update(current.id, {
      ...(entityTypeChanged && { entityType }),
      // An approval the previous build granted carries no type yet: it was
      // granted for the type in force until now.
      ...(entityTypeChanged &&
        current.verified &&
        current.verifiedEntityType === null && {
          verifiedEntityType: current.entityType,
        }),
      // Written when they move — and on a row an older revision left behind.
      ...(account.group !== current.accountGroup && {
        accountGroup: account.group,
      }),
      ...(accountTypeKey !== current.accountTypeKey && {
        accountType: { connect: { key: accountTypeKey } },
      }),
      ...(input.companyName !== undefined && {
        companyName: redactContactDetails(input.companyName),
      }),
      ...((input.companyType !== undefined ||
        input.accountGroup !== undefined) && {
        companyType: producerAccountGroupMeta(account.group).value,
      }),
      // UX phase B3b: as the country has them (producerPlaceFields).
      ...place,
      ...website,
      ...(input.foundedYear !== undefined && {
        foundedYear: input.foundedYear,
      }),
      ...(input.logoKey !== undefined && {
        logoUrl:
          input.logoKey === null
            ? null
            : this.logoUrlFromKey(current.id, input.logoKey),
      }),
      ...contactFields(input, account.entityType, current),
      ...(input.about !== undefined && { about: aboutText(input.about) }),
      ...(input.socialLinks !== undefined && {
        socialLinks: input.socialLinks,
      }),
      // UX phase B3b. A null list clears it.
      ...(input.country !== undefined && { country: input.country }),
      ...(input.portfolioLinks !== undefined && {
        portfolioLinks: input.portfolioLinks ?? [],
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
    const [trust, phone] = await Promise.all([
      this.repo.findTrustFacts(profile),
      this.repo.findAccountPhone(userId),
    ]);
    return {
      ...toProducerPublicView(profile, trust),
      city: profile.city,
      memberSince: profile.createdAt.toISOString(),
      entityType: profile.entityType,
      // Round 4 set 3: the owner's eyes only.
      contactName: profile.contactName ?? null,
      jobTitle: profile.jobTitle ?? null,
      // UX phase B3b: read-only here; PUT /v1/me/phone writes it.
      phone,
    };
  }

  async getPublicView(id: string): Promise<ProducerPublicView> {
    const profile = await this.repo.findById(id);
    // QA 2026-11-02: a profile hidden by moderation reads as missing.
    // UX phase B3b: so does a soft-deleted one, as on the public profile.
    if (!profile || profile.deletedAt || profile.hiddenAt)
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
