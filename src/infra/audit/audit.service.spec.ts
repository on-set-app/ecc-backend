import { AuditService } from "./audit.service";
import type { PrismaService } from "../prisma/prisma.service";

type PrismaMock = {
  auditLog: { create: jest.Mock };
};

function makePrisma(): PrismaMock {
  return { auditLog: { create: jest.fn().mockResolvedValue({}) } };
}

function makeService(prisma: PrismaMock): AuditService {
  return new AuditService(prisma as unknown as PrismaService);
}

describe("AuditService.log", () => {
  it("writes an AuditLog row with actor, action, subject and params", async () => {
    const prisma = makePrisma();
    const svc = makeService(prisma);

    await svc.log("admin-1", "admin.project_reject", "project", "p1", {
      reason: "scam language",
    });

    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: {
        actorId: "admin-1",
        action: "admin.project_reject",
        subjectType: "project",
        subjectId: "p1",
        params: { reason: "scam language" },
      },
    });
  });

  it("writes no params field when none are given", async () => {
    const prisma = makePrisma();
    const svc = makeService(prisma);

    await svc.log("admin-1", "admin.project_approve", "project", "p1");

    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: {
        actorId: "admin-1",
        action: "admin.project_approve",
        subjectType: "project",
        subjectId: "p1",
        params: undefined,
      },
    });
  });

  it("records the caller ip and user agent when request context is given", async () => {
    const prisma = makePrisma();
    const svc = makeService(prisma);

    await svc.log(
      "admin-1",
      "admin.project_approve",
      "project",
      "p1",
      undefined,
      {
        ip: "41.35.0.1",
        userAgent: "Mozilla/5.0",
      },
    );

    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: {
        actorId: "admin-1",
        action: "admin.project_approve",
        subjectType: "project",
        subjectId: "p1",
        params: undefined,
        ip: "41.35.0.1",
        userAgent: "Mozilla/5.0",
      },
    });
  });

  it("swallows a failed write — audit is observability, not a business invariant", async () => {
    const prisma = makePrisma();
    prisma.auditLog.create.mockRejectedValue(new Error("db down"));
    const svc = makeService(prisma);

    await expect(
      svc.log("admin-1", "admin.verification_approve", "verification", "v1"),
    ).resolves.toBeUndefined();
  });

  it("warns (but does not throw) when the write fails, so a broken audit pipe is visible", async () => {
    const prisma = makePrisma();
    prisma.auditLog.create.mockRejectedValue(new Error("db down"));
    const svc = makeService(prisma);
    const warn = jest
      .spyOn(
        (svc as unknown as { logger: { warn: (msg: string) => void } }).logger,
        "warn",
      )
      .mockImplementation(() => undefined);

    await svc.log("admin-1", "admin.project_approve", "project", "p1");

    expect(warn).toHaveBeenCalled();
  });
});
