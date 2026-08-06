import { Injectable } from '@nestjs/common';
import type { ProducerProfile } from '@prisma/client';

import type {
  CreateProducerProfileInput,
  ProducerPublicProfile,
  ProducerPublicView,
  UpdateProducerProfileInput,
} from '@shared';

import { NotFoundError } from '../../common/errors/app-error';
import { ProducerProfileExistsError } from '../../common/errors/domain-errors';

import { toProducerPublicView } from './producer.mapper';
import { ProducerRepository } from './producer.repository';

// Base shape for the public profile screen — bare view enriched with the
// fields that aren't on ProducerPublicView (city, memberSince). The
// productions[] + productionsTotal are added by the public controller.
export type ProducerPublicProfileBase = Omit<
  ProducerPublicProfile,
  'productions' | 'productionsTotal'
>;

@Injectable()
export class ProducerService {
  constructor(private readonly repo: ProducerRepository) {}

  async createForUser(
    userId: string,
    input: CreateProducerProfileInput,
  ): Promise<ProducerProfile> {
    const existing = await this.repo.findByUserId(userId);
    if (existing) {
      throw new ProducerProfileExistsError('Producer profile already exists for this user');
    }
    return this.repo.create({
      user: { connect: { id: userId } },
      companyName: input.companyName,
      companyType: input.companyType,
      city: input.city,
      governorate: input.governorate,
      website: input.website,
    });
  }

  async updateOwn(
    userId: string,
    input: UpdateProducerProfileInput,
  ): Promise<ProducerProfile> {
    const current = await this.repo.findByUserId(userId);
    if (!current) throw new NotFoundError('Producer profile not found');
    return this.repo.update(current.id, {
      ...(input.companyName !== undefined && { companyName: input.companyName }),
      ...(input.companyType !== undefined && { companyType: input.companyType }),
      ...(input.city !== undefined && { city: input.city }),
      ...(input.governorate !== undefined && { governorate: input.governorate }),
      ...(input.website !== undefined && { website: input.website }),
    });
  }

  async getOwn(userId: string): Promise<ProducerProfile> {
    const profile = await this.repo.findByUserId(userId);
    if (!profile) throw new NotFoundError('Producer profile not found');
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
  async getOwnPublicView(userId: string): Promise<ProducerPublicView> {
    const profile = await this.getOwn(userId);
    const trust = await this.repo.findTrustFacts(profile);
    return toProducerPublicView(profile, trust);
  }

  async getPublicView(id: string): Promise<ProducerPublicView> {
    const profile = await this.repo.findById(id);
    if (!profile) throw new NotFoundError('Producer profile not found');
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
    if (!profile || profile.deletedAt) throw new NotFoundError('Producer profile not found');
    const trust = await this.repo.findTrustFacts(profile);
    return {
      ...toProducerPublicView(profile, trust),
      city: profile.city,
      memberSince: profile.createdAt.toISOString(),
    };
  }
}
