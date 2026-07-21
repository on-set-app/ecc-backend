import { Injectable } from '@nestjs/common';
import type { Gender, Prisma, TalentCategory, TalentProfile } from '@prisma/client';

import { PrismaService } from '../../infra/prisma/prisma.service';

export interface TalentSearchFilter {
  readonly category?: TalentCategory;
  readonly gender?: Gender;
  readonly governorate?: string;
  // Inclusive age range. Service converts to dob bounds before passing in.
  readonly dobMin?: Date;
  readonly dobMax?: Date;
  readonly openToTravel?: boolean;
  readonly cursorId?: string;
  readonly limit: number;
  // Producer issuing the search. Used to honor talent's blocked-producer
  // list — talent who has blocked this producer is excluded.
  readonly requestingProducerId: string;
}

@Injectable()
export class TalentRepository {
  constructor(private readonly prisma: PrismaService) {}

  findByUserId(userId: string): Promise<TalentProfile | null> {
    return this.prisma.talentProfile.findUnique({
      where: { userId },
      include: { mediaAssets: true },
    });
  }

  findById(id: string): Promise<TalentProfile | null> {
    return this.prisma.talentProfile.findUnique({
      where: { id },
      include: { mediaAssets: true },
    });
  }

  create(data: Prisma.TalentProfileCreateInput): Promise<TalentProfile> {
    return this.prisma.talentProfile.create({ data });
  }

  update(id: string, data: Prisma.TalentProfileUpdateInput): Promise<TalentProfile> {
    return this.prisma.talentProfile.update({ where: { id }, data });
  }

  /**
   * Producer-facing search. Filters on hard facets (category / gender /
   * governorate) and enforces four visibility rules:
   *   1. visibility = PUBLIC                — APPLICATIONS_ONLY + HIDDEN excluded
   *   2. talent has not blocked this producer
   *   3. minors are hidden unless guardianConsentStatus = APPROVED
   *   4. soft-deleted profiles excluded
   *
   * Sort: createdAt DESC + id DESC for deterministic tie-breaking, which
   * lets cursor pagination resume from the last seen id without duplicate
   * or skipped rows when timestamps collide. Phase 2 of the talent-search
   * sprint switches the primary sort key to lastActiveAt.
   *
   * Returns one extra row beyond `limit` so the caller can derive a stable
   * `nextCursor` without a count query.
   */
  search(filter: TalentSearchFilter): Promise<TalentProfile[]> {
    const where: Prisma.TalentProfileWhereInput = {
      deletedAt: null,
      // Tightened from `not HIDDEN` to strict PUBLIC — APPLICATIONS_ONLY
      // talents are visible to producers they've already engaged with via
      // an application, not to the open producer-search directory.
      visibility: 'PUBLIC',
      // Reciprocal block: talent put this producer on their block list.
      NOT: { blockedProducers: { has: filter.requestingProducerId } },
      // Safety: minors only surface when their guardian consent is on file
      // and approved. Adults are unaffected.
      OR: [
        { isMinor: false },
        { AND: [{ isMinor: true }, { guardianConsentStatus: 'APPROVED' }] },
      ],
      ...(filter.category ? { categories: { has: filter.category } } : {}),
      ...(filter.gender ? { gender: filter.gender } : {}),
      ...(filter.governorate ? { governorate: filter.governorate } : {}),
      ...(filter.openToTravel !== undefined
        ? { openToTravel: filter.openToTravel }
        : {}),
      // Age maps to dob: youngest allowed = (now - ageMin years), oldest
      // allowed = (now - ageMax years). dobMax is the YOUNGER bound and
      // dobMin is the OLDER bound — naming follows date semantics, not
      // age semantics, to keep the query readable.
      ...(filter.dobMin || filter.dobMax
        ? {
            dob: {
              ...(filter.dobMin ? { gte: filter.dobMin } : {}),
              ...(filter.dobMax ? { lte: filter.dobMax } : {}),
            },
          }
        : {}),
    };
    return this.prisma.talentProfile.findMany({
      where,
      take: filter.limit + 1, // +1 to detect "has more"
      ...(filter.cursorId
        ? { cursor: { id: filter.cursorId }, skip: 1 }
        : {}),
      // Recency-of-activity beats chronological for casting — dormant
      // profiles waste producer time. id DESC tie-break keeps cursor
      // pagination stable when many talents share the same lastActiveAt.
      orderBy: [{ lastActiveAt: 'desc' }, { id: 'desc' }],
      // The search row only ever projects the primary headshot — loading
      // the full gallery (every image/video/audio row) per result was the
      // most expensive part of this query at scale.
      include: {
        mediaAssets: {
          where: { deletedAt: null, isPrimary: true, kind: 'IMAGE' },
          take: 1,
        },
      },
    });
  }
}
