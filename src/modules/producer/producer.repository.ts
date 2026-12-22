import { Injectable } from "@nestjs/common";
import type { Prisma, ProducerProfile } from "@prisma/client";

import { VERIFICATION_LICENCE_KINDS } from "@shared";

import { PrismaService } from "../../infra/prisma/prisma.service";
import { talentHasNotBlocked } from "../booking/booking-closed";

@Injectable()
export class ProducerRepository {
  constructor(private readonly prisma: PrismaService) {}

  findByUserId(userId: string): Promise<ProducerProfile | null> {
    return this.prisma.producerProfile.findUnique({ where: { userId } });
  }

  findById(id: string): Promise<ProducerProfile | null> {
    return this.prisma.producerProfile.findUnique({ where: { id } });
  }

  /** UX phase B3b: the account phone, for the owner's view only. */
  async findAccountPhone(userId: string): Promise<string | null> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { phone: true },
    });
    return user?.phone ?? null;
  }

  create(data: Prisma.ProducerProfileCreateInput): Promise<ProducerProfile> {
    return this.prisma.producerProfile.create({ data });
  }

  update(
    id: string,
    data: Prisma.ProducerProfileUpdateInput,
  ): Promise<ProducerProfile> {
    return this.prisma.producerProfile.update({ where: { id }, data });
  }

  /**
   * ON-SET Phase 6 — the two facts the producer trust card needs that don't
   * live on the profile row: what the platform checked, and how much work
   * this producer has actually published.
   *
   * The verification lookup takes the most recent APPROVED licence row
   * (VERIFICATION_LICENCE_KINDS) for the owning user. A producer may hold
   * several over time (a licence renewal, a second registry); the newest
   * approval is the one worth publishing. Round 4 set 2: only licence kinds —
   * a personal ID's number (NATIONAL_ID, PASSPORT, REPRESENTATIVE_ID) and the
   * tax number are never published here.
   */
  async findTrustFacts(profile: ProducerProfile): Promise<{
    referenceNumber: string | null;
    verifiedAt: Date | null;
    projectsCount: number;
  }> {
    const [verification, projectsCount] = await Promise.all([
      this.prisma.verification.findFirst({
        where: {
          userId: profile.userId,
          status: "APPROVED",
          kind: { in: [...VERIFICATION_LICENCE_KINDS] },
        },
        orderBy: { reviewedAt: "desc" },
        select: { referenceNumber: true, reviewedAt: true },
      }),
      // PUBLISHED and CLOSED. Drafts and rejected submissions are not
      // evidence of anything a talent should weigh, and counting them would
      // let a producer inflate the number with drafts nobody can see — but
      // CLOSED is a project that ran and wrapped. Counting only PUBLISHED
      // meant a producer's track record SHRANK the moment they finished a
      // job, which is the incentive pointing exactly the wrong way.
      // UX phase B3b: every project that was ever live (firstPublishedAt,
      // set once and never cleared) rather than PUBLISHED and CLOSED, so the
      // record does not shrink while a project is archived, back in review
      // or rejected after a live edit, either.
      this.prisma.project.count({
        where: {
          producerId: profile.id,
          firstPublishedAt: { not: null },
          deletedAt: null,
        },
      }),
    ]);

    // Round 4 set 2: one approved document no longer means a verified
    // producer, and an approval ends after 12 months. The public "verified
    // since" and licence number show only while the badge is on.
    if (!profile.verified) {
      return { referenceNumber: null, verifiedAt: null, projectsCount };
    }
    return {
      referenceNumber: verification?.referenceNumber ?? null,
      verifiedAt: profile.verifiedAt ?? verification?.reviewedAt ?? null,
      projectsCount,
    };
  }

  /**
   * ON-SET Phase 9 — lifetime numbers for the producer's own account screen.
   *
   * Four bounded aggregates, no row ever loaded. Everything counted is work
   * that happened: a project once published, a booking once completed.
   * Nothing here can be moved by drafting, spending, or intending.
   *
   * Round 4 simplification 02: a booking with a talent who has blocked the
   * producer does not count as booked (rolesCast, talentBooked) while the
   * block lasts.
   */
  async lifetimeStats(producerId: string): Promise<{
    projectsPublished: number;
    rolesCast: number;
    talentBooked: number;
    applicationsReceived: number;
  }> {
    const [projectsPublished, rolesCast, distinctTalent, applicationsReceived] =
      await Promise.all([
        // UX phase B3b: ever live, as findTrustFacts counts it.
        this.prisma.project.count({
          where: {
            producerId,
            firstPublishedAt: { not: null },
            deletedAt: null,
          },
        }),
        this.prisma.booking.count({
          where: {
            producerId,
            status: "COMPLETED",
            talent: talentHasNotBlocked(producerId),
          },
        }),
        // groupBy rather than a distinct count so the same talent booked on
        // three projects counts once — "talent booked" is people, not jobs.
        this.prisma.booking.groupBy({
          by: ["talentId"],
          where: {
            producerId,
            status: "COMPLETED",
            talent: talentHasNotBlocked(producerId),
          },
        }),
        this.prisma.application.count({
          where: { role: { project: { producerId } } },
        }),
      ]);

    return {
      projectsPublished,
      rolesCast,
      talentBooked: distinctTalent.length,
      applicationsReceived,
    };
  }
}
