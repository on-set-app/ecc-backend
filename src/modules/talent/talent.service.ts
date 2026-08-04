import { Injectable } from '@nestjs/common';
import type { TalentProfile } from '@prisma/client';

import type {
  CreateTalentProfileInput,
  TalentPublicView,
  TalentSearchQuery,
  TalentSearchResult,
  UpdateTalentPrivacyInput,
  UpdateTalentProfileInput,
} from '@shared';

import {
  ForbiddenError,
  NotFoundError,
} from '../../common/errors/app-error';
import {
  ProducerNotApprovedForSearchError,
  ProducerProfileRequiredError,
  TalentProfileExistsError,
} from '../../common/errors/domain-errors';
import { decodeCursor, encodeCursor } from '../../common/pagination/cursor';
import { ProducerRepository } from '../producer/producer.repository';

import { computeCompleteness } from './helpers/completeness';
import { isMinor } from './helpers/age';
import {
  toTalentPublicView,
  toTalentSearchRow,
  type TalentWithMedia,
} from './talent.mapper';
import { TalentRepository } from './talent.repository';

@Injectable()
export class TalentService {
  constructor(
    private readonly repo: TalentRepository,
    // Producer repo is needed for the canSearchTalent gate on search().
    // Cross-module dependency mirrors ProjectService → ProducerRepository.
    private readonly producers: ProducerRepository,
  ) {}

  async createForUser(userId: string, input: CreateTalentProfileInput): Promise<TalentProfile> {
    const existing = await this.repo.findByUserId(userId);
    if (existing) {
      throw new TalentProfileExistsError('Talent profile already exists for this user');
    }

    const dob = new Date(input.dob);
    const minor = isMinor(dob);

    // skillsDetailed is the source of truth when provided: bare skill
    // values are mirrored into the legacy skills column in the same write
    // so search/matching keep reading one column.
    const skills =
      input.skillsDetailed !== undefined
        ? input.skillsDetailed.map((pick) => pick.skill)
        : input.skills;

    const completeness = computeCompleteness({
      displayName: input.displayName,
      bio: input.bio,
      categories: input.categories,
      skills,
      languages: input.languages,
      heightCm: input.heightCm,
      mediaCount: 0,
      primaryPhotoPresent: false,
    });

    return this.repo.create({
      user: { connect: { id: userId } },
      displayName: input.displayName,
      dob,
      gender: input.gender,
      // Phase 3 wizard asks governorate only; the column stays NOT NULL,
      // so an omitted city is stored as '' (views render it as-is and
      // clients hide empty cities).
      city: input.city ?? '',
      governorate: input.governorate,
      categories: input.categories,
      heightCm: input.heightCm,
      languages: input.languages,
      dialects: input.dialects,
      skills,
      ...(input.skillsDetailed !== undefined && { skillsDetailed: input.skillsDetailed }),
      ...(input.stageName !== undefined && { stageName: input.stageName }),
      ...(input.weightKg !== undefined && { weightKg: input.weightKg }),
      openToTravel: input.openToTravel,
      bio: input.bio,
      ...(input.socialLinks !== undefined && { socialLinks: input.socialLinks }),
      isMinor: minor,
      completeness,
    });
  }

  async updateOwn(userId: string, input: UpdateTalentProfileInput): Promise<TalentProfile> {
    const current = await this.repo.findByUserId(userId);
    if (!current) throw new NotFoundError('Talent profile not found');

    // Same mirror rule as createForUser: a skillsDetailed write also
    // rewrites the legacy skills column.
    const skills =
      input.skillsDetailed !== undefined
        ? input.skillsDetailed.map((pick) => pick.skill)
        : input.skills;

    const merged: TalentWithMedia = {
      ...current,
      ...(input.displayName !== undefined && { displayName: input.displayName }),
      ...(input.bio !== undefined && { bio: input.bio ?? null }),
      ...(input.categories !== undefined && { categories: input.categories }),
      ...(skills !== undefined && { skills }),
      ...(input.languages !== undefined && { languages: input.languages }),
      ...(input.dialects !== undefined && { dialects: input.dialects }),
      ...(input.heightCm !== undefined && { heightCm: input.heightCm ?? null }),
    };

    const mediaCount = merged.mediaAssets?.length ?? 0;
    const primaryPhotoPresent = (merged.mediaAssets ?? []).some(
      (m) => m.isPrimary && m.kind === 'IMAGE',
    );

    const completeness = computeCompleteness({
      displayName: merged.displayName,
      bio: merged.bio,
      categories: merged.categories,
      skills: merged.skills,
      languages: merged.languages,
      heightCm: merged.heightCm,
      mediaCount,
      primaryPhotoPresent,
    });

    return this.repo.update(current.id, {
      ...(input.displayName !== undefined && { displayName: input.displayName }),
      ...(input.bio !== undefined && { bio: input.bio }),
      ...(input.categories !== undefined && { categories: input.categories }),
      ...(skills !== undefined && { skills }),
      ...(input.skillsDetailed !== undefined && { skillsDetailed: input.skillsDetailed }),
      ...(input.stageName !== undefined && { stageName: input.stageName }),
      ...(input.weightKg !== undefined && { weightKg: input.weightKg }),
      ...(input.languages !== undefined && { languages: input.languages }),
      ...(input.dialects !== undefined && { dialects: input.dialects }),
      ...(input.heightCm !== undefined && { heightCm: input.heightCm }),
      ...(input.city !== undefined && { city: input.city }),
      ...(input.governorate !== undefined && { governorate: input.governorate }),
      ...(input.gender !== undefined && { gender: input.gender }),
      ...(input.openToTravel !== undefined && { openToTravel: input.openToTravel }),
      // Full-array replace, same semantics as skills/languages.
      ...(input.socialLinks !== undefined && { socialLinks: input.socialLinks }),
      completeness,
    });
  }

  async updatePrivacy(userId: string, input: UpdateTalentPrivacyInput): Promise<TalentProfile> {
    const current = await this.repo.findByUserId(userId);
    if (!current) throw new NotFoundError('Talent profile not found');
    return this.repo.update(current.id, {
      ...(input.visibility !== undefined && { visibility: input.visibility }),
      ...(input.hideAge !== undefined && { hideAge: input.hideAge }),
      ...(input.locationPrecision !== undefined && {
        locationPrecision: input.locationPrecision,
      }),
    });
  }

  async blockProducer(userId: string, producerId: string): Promise<TalentProfile> {
    const current = await this.repo.findByUserId(userId);
    if (!current) throw new NotFoundError('Talent profile not found');
    if (current.blockedProducers.includes(producerId)) return current;
    return this.repo.update(current.id, {
      blockedProducers: { set: [...current.blockedProducers, producerId] },
    });
  }

  async unblockProducer(userId: string, producerId: string): Promise<TalentProfile> {
    const current = await this.repo.findByUserId(userId);
    if (!current) throw new NotFoundError('Talent profile not found');
    const next = current.blockedProducers.filter((id) => id !== producerId);
    if (next.length === current.blockedProducers.length) return current;
    return this.repo.update(current.id, { blockedProducers: { set: next } });
  }

  async getOwn(userId: string): Promise<TalentProfile> {
    const profile = await this.repo.findByUserId(userId);
    if (!profile) throw new NotFoundError('Talent profile not found');
    return profile;
  }

  /**
   * Recompute and persist the completeness score for a talent. Called after
   * media-side changes (media registered or removed) so the home-screen
   * progress ring and completenessHint reflect the new state without
   * requiring an unrelated PATCH /talents/me from the client.
   */
  async recomputeCompletenessForTalent(talentId: string): Promise<TalentProfile> {
    const talent = (await this.repo.findById(talentId)) as TalentWithMedia | null;
    if (!talent) throw new NotFoundError('Talent profile not found');

    // Filter out soft-deleted assets — they should not contribute to
    // completeness or count as a primary photo.
    const activeAssets = (talent.mediaAssets ?? []).filter((m) => m.deletedAt === null);
    const completeness = computeCompleteness({
      displayName: talent.displayName,
      bio: talent.bio,
      categories: talent.categories,
      skills: talent.skills,
      languages: talent.languages,
      heightCm: talent.heightCm,
      mediaCount: activeAssets.length,
      primaryPhotoPresent: activeAssets.some((m) => m.isPrimary && m.kind === 'IMAGE'),
    });

    return this.repo.update(talent.id, { completeness });
  }

  async getPublicView(id: string, viewerUserId?: string): Promise<TalentPublicView> {
    const talent = (await this.repo.findById(id)) as TalentWithMedia | null;
    if (!talent) throw new NotFoundError('Talent profile not found');

    const isOwner = viewerUserId === talent.userId;
    if (!isOwner && talent.visibility === 'HIDDEN') {
      throw new ForbiddenError('Profile is hidden');
    }

    return toTalentPublicView(talent);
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
  async search(userId: string, query: TalentSearchQuery): Promise<TalentSearchResult> {
    const producer = await this.producers.findByUserId(userId);
    if (!producer) {
      throw new ProducerProfileRequiredError('Producer profile required to search talent');
    }
    if (!producer.canSearchTalent) {
      throw new ProducerNotApprovedForSearchError(
        'Publish your first project to unlock talent search',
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
        ? new Date(now.getFullYear() - query.ageMax - 1, now.getMonth(), now.getDate())
        : undefined;
    const dobMax =
      query.ageMin !== undefined
        ? new Date(now.getFullYear() - query.ageMin, now.getMonth(), now.getDate())
        : undefined;
    const rows = await this.repo.search({
      category: query.category,
      gender: query.gender,
      governorate: query.governorate,
      dobMin,
      dobMax,
      openToTravel: query.openToTravel,
      cursorId: cursorPayload?.id,
      limit: query.limit,
      requestingProducerId: producer.id,
    });
    const hasMore = rows.length > query.limit;
    const items = (hasMore ? rows.slice(0, query.limit) : rows) as TalentWithMedia[];
    const nextCursor = hasMore && items.length > 0
      ? encodeCursor({ id: items[items.length - 1].id })
      : null;
    return {
      items: items.map((t) => toTalentSearchRow(t)),
      nextCursor,
    };
  }
}
