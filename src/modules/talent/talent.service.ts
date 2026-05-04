import { Injectable } from '@nestjs/common';
import type { TalentProfile } from '@prisma/client';

import type {
  CreateTalentProfileInput,
  TalentPublicView,
  UpdateTalentPrivacyInput,
  UpdateTalentProfileInput,
} from '@shared';

import {
  ForbiddenError,
  NotFoundError,
} from '../../common/errors/app-error';
import { TalentProfileExistsError } from '../../common/errors/domain-errors';

import { computeCompleteness } from './helpers/completeness';
import { isMinor } from './helpers/age';
import { toTalentPublicView, type TalentWithMedia } from './talent.mapper';
import { TalentRepository } from './talent.repository';

@Injectable()
export class TalentService {
  constructor(private readonly repo: TalentRepository) {}

  async createForUser(userId: string, input: CreateTalentProfileInput): Promise<TalentProfile> {
    const existing = await this.repo.findByUserId(userId);
    if (existing) {
      throw new TalentProfileExistsError('Talent profile already exists for this user');
    }

    const dob = new Date(input.dob);
    const minor = isMinor(dob);

    const completeness = computeCompleteness({
      displayName: input.displayName,
      bio: input.bio,
      categories: input.categories,
      skills: input.skills,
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
      city: input.city,
      governorate: input.governorate,
      categories: input.categories,
      heightCm: input.heightCm,
      languages: input.languages,
      dialects: input.dialects,
      skills: input.skills,
      openToTravel: input.openToTravel,
      bio: input.bio,
      isMinor: minor,
      completeness,
    });
  }

  async updateOwn(userId: string, input: UpdateTalentProfileInput): Promise<TalentProfile> {
    const current = await this.repo.findByUserId(userId);
    if (!current) throw new NotFoundError('Talent profile not found');

    const merged: TalentWithMedia = {
      ...current,
      ...(input.displayName !== undefined && { displayName: input.displayName }),
      ...(input.bio !== undefined && { bio: input.bio ?? null }),
      ...(input.categories !== undefined && { categories: input.categories }),
      ...(input.skills !== undefined && { skills: input.skills }),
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
      ...(input.skills !== undefined && { skills: input.skills }),
      ...(input.languages !== undefined && { languages: input.languages }),
      ...(input.dialects !== undefined && { dialects: input.dialects }),
      ...(input.heightCm !== undefined && { heightCm: input.heightCm }),
      ...(input.city !== undefined && { city: input.city }),
      ...(input.governorate !== undefined && { governorate: input.governorate }),
      ...(input.gender !== undefined && { gender: input.gender }),
      ...(input.openToTravel !== undefined && { openToTravel: input.openToTravel }),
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
}
