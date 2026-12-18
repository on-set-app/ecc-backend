import type { INestApplication } from "@nestjs/common";
import request from "supertest";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";

// =============================================================================
// Seeding for the round 4 set 3 blocking specs (test/integration/talent-block*).
// Rows go in through Prisma; the block itself goes through HTTP so guards,
// pipes, the transaction and the listeners all run for real. Every user gets
// a phone under the spec's own prefix, and `cleanup` removes them (profiles,
// projects, applications, reports and notifications cascade from the user).
// =============================================================================

export interface BlockParty {
  userId: string;
  profileId: string;
  token: string;
}

type ApplicationSeedStatus = "SUBMITTED" | "SHORTLISTED" | "BOOKED";

const PAY_EGP = 5000;

/** A shoot long over: a block leaves its ACCEPTED booking alone. */
export const ENDED_SHOOT = {
  start: new Date("2025-03-01T00:00:00.000Z"),
  end: new Date("2025-03-03T00:00:00.000Z"),
};

export class TalentBlockFixtures {
  private seq = 0;
  private readonly prisma: PrismaService;
  private readonly tokens: TokenService;

  constructor(
    private readonly app: INestApplication,
    private readonly phonePrefix: string,
  ) {
    this.prisma = app.get(PrismaService);
    this.tokens = app.get(TokenService);
  }

  cleanup() {
    return this.prisma.user.deleteMany({
      where: { phone: { startsWith: this.phonePrefix } },
    });
  }

  block(talent: BlockParty, body: Record<string, unknown>) {
    return request(this.app.getHttpServer())
      .post("/v1/talents/me/block")
      .set("Authorization", `Bearer ${talent.token}`)
      .send(body);
  }

  async user(role: "TALENT" | "PRODUCER" | "ADMIN") {
    this.seq += 1;
    const user = await this.prisma.user.create({
      data: {
        phone: `${this.phonePrefix}${String(this.seq).padStart(2, "0")}`,
        role,
        roleConfirmedAt: new Date(),
        locale: "en",
      },
    });
    const pair = await this.tokens.issuePair({ userId: user.id, role });
    return { userId: user.id, token: pair.accessToken };
  }

  async adminToken(): Promise<string> {
    return (await this.user("ADMIN")).token;
  }

  async producer(companyName = "Mizan Studios"): Promise<BlockParty> {
    const user = await this.user("PRODUCER");
    const profile = await this.prisma.producerProfile.create({
      data: {
        userId: user.userId,
        companyName,
        companyType: "PRODUCTION_HOUSE",
        city: "Cairo",
        governorate: "Cairo",
        verified: true,
      },
    });
    return { ...user, profileId: profile.id };
  }

  async talent(displayName = "Sara Test"): Promise<BlockParty> {
    const user = await this.user("TALENT");
    const profile = await this.prisma.talentProfile.create({
      data: {
        userId: user.userId,
        displayName,
        dob: new Date("1995-06-15T00:00:00.000Z"),
        gender: "FEMALE",
        city: "Cairo",
        governorate: "Cairo",
        categories: ["ACTOR"],
        languages: ["ARABIC"],
        skills: [],
        dialects: [],
        openToTravel: false,
      },
    });
    return { ...user, profileId: profile.id };
  }

  /** A published project with one role, and shoot dates when given. */
  async project(
    producerId: string,
    title: string,
    shoot?: { start: Date; end: Date | null },
  ) {
    const project = await this.prisma.project.create({
      data: {
        producerId,
        title,
        type: "FILM",
        description: "A long enough description to satisfy the schema.",
        city: "Cairo",
        governorate: "Cairo",
        status: "PUBLISHED",
        ...(shoot && { shootStart: shoot.start, shootEnd: shoot.end }),
      },
    });
    return this.role(project.id);
  }

  async role(projectId: string) {
    const role = await this.prisma.role.create({
      data: {
        projectId,
        title: "Lead",
        category: "ACTOR",
        requiredSkills: [],
        dialects: [],
        payStatus: "PAID",
        payAmountEgp: PAY_EGP,
        description: "A meaty lead role with several primary scenes.",
      },
    });
    return { projectId, roleId: role.id };
  }

  apply(roleId: string, talentId: string, status: ApplicationSeedStatus) {
    return this.prisma.application.create({
      data: { roleId, talentId, status, selectedMediaIds: [] },
    });
  }

  thread(
    applicationId: string,
    talentId: string,
    producerId: string,
    conversationStatus: "PENDING" | "CONFIRMED" = "PENDING",
  ) {
    return this.prisma.thread.create({
      data: { applicationId, talentId, producerId, conversationStatus },
    });
  }

  offer(
    app: { id: string; roleId: string; talentId: string },
    producerId: string,
    status: "ISSUED" | "ACCEPTED",
  ) {
    return this.prisma.booking.create({
      data: {
        applicationId: app.id,
        roleId: app.roleId,
        talentId: app.talentId,
        producerId,
        status,
        agreedPayStatus: "PAID",
        agreedPayAmountEgp: PAY_EGP,
        ...(status === "ACCEPTED" && { acceptedAt: new Date() }),
      },
    });
  }

  invite(
    roleId: string,
    talentId: string,
    producerId: string,
    status: "PENDING" | "ACCEPTED" = "PENDING",
  ) {
    return this.prisma.invitation.create({
      data: { roleId, talentId, producerId, status },
    });
  }

  tape(applicationId: string, talentId: string, producerId: string) {
    return this.prisma.tapeRequest.create({
      data: {
        applicationId,
        talentId,
        producerId,
        instructions: "Read the scene to camera.",
      },
    });
  }

  /**
   * Everything a block on `producer` touches, plus what it must not:
   *   Cairo Nights — a1 SUBMITTED (+ REQUESTED tape), a2 SHORTLISTED
   *                  (+ ISSUED offer, open thread t2)
   *   Nile Ad      — a3 BOOKED (+ ACCEPTED booking, CONFIRMED thread t3);
   *                  its shoot has ended, so a block leaves the booking as it
   *                  is (round 4 simplification 02)
   *   Red Sea      — a PENDING and an ACCEPTED invitation
   *   other        — a SUBMITTED application and a PENDING invitation
   */
  async world() {
    const talent = await this.talent();
    const producer = await this.producer();
    const other = await this.producer("Other Studio");
    const T = talent.profileId;
    const P = producer.profileId;

    const nights = await this.project(P, "Cairo Nights");
    const nights2 = await this.role(nights.projectId);
    const nile = await this.project(P, "Nile Ad", ENDED_SHOOT);
    const redSea = await this.project(P, "Red Sea");
    const redSea2 = await this.role(redSea.projectId);
    const elsewhere = await this.project(other.profileId, "Elsewhere");
    const elsewhere2 = await this.role(elsewhere.projectId);

    const a1 = await this.apply(nights.roleId, T, "SUBMITTED");
    const tapeRequest = await this.tape(a1.id, T, P);
    const a2 = await this.apply(nights2.roleId, T, "SHORTLISTED");
    const issued = await this.offer(a2, P, "ISSUED");
    const t2 = await this.thread(a2.id, T, P);
    const a3 = await this.apply(nile.roleId, T, "BOOKED");
    const accepted = await this.offer(a3, P, "ACCEPTED");
    const t3 = await this.thread(a3.id, T, P, "CONFIRMED");
    const pendingInvite = await this.invite(redSea.roleId, T, P);
    const acceptedInvite = await this.invite(redSea2.roleId, T, P, "ACCEPTED");
    const otherApp = await this.apply(elsewhere.roleId, T, "SUBMITTED");
    const otherInvite = await this.invite(
      elsewhere2.roleId,
      T,
      other.profileId,
    );

    return {
      talent,
      producer,
      projects: { nights, nile, redSea },
      a1,
      a2,
      a3,
      tapeRequest,
      issued,
      accepted,
      t2,
      t3,
      pendingInvite,
      acceptedInvite,
      otherApp,
      otherInvite,
    };
  }
}
