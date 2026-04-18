import { Injectable } from '@nestjs/common';
import type { ProducerProfile } from '@prisma/client';

import type {
  CreateProducerProfileInput,
  ProducerPublicView,
  UpdateProducerProfileInput,
} from '@shared';

import { NotFoundError } from '../../common/errors/app-error';
import { ProducerProfileExistsError } from '../../common/errors/domain-errors';

import { toProducerPublicView } from './producer.mapper';
import { ProducerRepository } from './producer.repository';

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

  async getPublicView(id: string): Promise<ProducerPublicView> {
    const profile = await this.repo.findById(id);
    if (!profile) throw new NotFoundError('Producer profile not found');
    return toProducerPublicView(profile);
  }
}
