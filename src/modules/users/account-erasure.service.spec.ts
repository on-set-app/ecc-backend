import type { EventEmitter2 } from "@nestjs/event-emitter";
import { Prisma } from "@prisma/client";

import type { AppConfigService } from "../../config/config.service";
import type { PrismaService } from "../../infra/prisma/prisma.service";
import type { R2Service } from "../../infra/media/r2.service";
import { AccountErasureService, scrubbed } from "./account-erasure.service";

function build(erasureEnabled: boolean) {
  const prisma = {
    user: { findMany: jest.fn().mockResolvedValue([]) },
    $transaction: jest.fn(),
  };
  const config = {
    accountDeletion: { requireReauth: false, erasureEnabled },
  };
  const service = new AccountErasureService(
    prisma as unknown as PrismaService,
    config as unknown as AppConfigService,
    { emit: jest.fn() } as unknown as EventEmitter2,
    {
      deleteObject: jest.fn(),
      publicUrlFor: jest.fn(),
    } as unknown as R2Service,
  );
  return { service, prisma };
}

describe("AccountErasureService.eraseDueAccounts", () => {
  it("does nothing at all while the switch is off", async () => {
    const { service, prisma } = build(false);
    expect(await service.eraseDueAccounts(new Date())).toBe(0);
    expect(prisma.user.findMany).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("looks only for accounts deleted more than 30 days ago, never erased, never admins, oldest first", async () => {
    const { service, prisma } = build(true);
    const now = new Date("2027-01-10T12:00:00.000Z");
    expect(await service.eraseDueAccounts(now, 5)).toBe(0);
    expect(prisma.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          deletedAt: { not: null, lte: new Date("2026-12-11T12:00:00.000Z") },
          erasedAt: null,
          role: { not: "ADMIN" },
        }),
        orderBy: { deletedAt: "asc" },
        take: 5,
      }),
    );
  });
});

describe("scrubbed (tombstone columns)", () => {
  it("User: clears contact, sign-in and personal columns; keeps id, role, plan, moderation and the lock", () => {
    const data = scrubbed("User");
    for (const gone of ["email", "phone", "passwordHash", "fullName"]) {
      expect(data).toHaveProperty(gone, null);
    }
    for (const kept of [
      "id",
      "role",
      "plan",
      "suspendedAt",
      "deletedAt",
      "erasedAt",
      "holdReleasedAt",
      "createdAt",
      "referredByUserId",
    ]) {
      expect(data).not.toHaveProperty(kept);
    }
  });

  it("TalentProfile: required text goes empty, lists empty, optional columns null; moderation and ratings stay", () => {
    const data = scrubbed("TalentProfile");
    expect(data.displayName).toBe("");
    expect(data.bio).toBeNull();
    expect(data.skills).toEqual([]);
    expect(data.categories).toEqual([]);
    for (const kept of [
      "userId",
      "blockedProducers",
      "ratingAvg",
      "hiddenAt",
      "idVerifiedAt",
      "deletedAt",
    ]) {
      expect(data).not.toHaveProperty(kept);
    }
  });

  it("ProducerProfile: company details go, verification verdict and ratings stay", () => {
    const data = scrubbed("ProducerProfile");
    expect(data.companyName).toBe("");
    expect(data.logoUrl).toBeNull();
    for (const kept of ["verified", "verifiedAt", "ratingAvg", "userId"]) {
      expect(data).not.toHaveProperty(kept);
    }
  });

  it("gives every cleared column a value its type accepts", () => {
    for (const model of ["User", "TalentProfile", "ProducerProfile"] as const) {
      const meta = Prisma.dmmf.datamodel.models.find((m) => m.name === model);
      for (const [name, value] of Object.entries(scrubbed(model))) {
        const field = meta?.fields.find((f) => f.name === name);
        expect(field).toBeDefined();
        if (!field) continue;
        if (field.isList) {
          expect(Array.isArray(value)).toBe(true);
        } else if (!field.isRequired) {
          expect(value === null || value === Prisma.DbNull).toBe(true);
        } else {
          expect(value).not.toBeNull();
          expect(value).not.toBeUndefined();
        }
      }
    }
  });
});
