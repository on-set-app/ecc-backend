import { ProjectAdminController } from "./project-admin.controller";
import type { ProjectReviewService } from "./project-review.service";
import type { ProjectModerationService } from "./project-moderation.service";
import type { AuditService } from "../../infra/audit/audit.service";
import type { AuthUser } from "../../common/decorators/current-user.decorator";

// The moderation services inject PushService for DI, which imports the
// ESM-only expo-server-sdk; jest's CommonJS transform cannot load it.
jest.mock("expo-server-sdk", () => ({ Expo: class {} }));

const admin: AuthUser = { userId: "admin-1", role: "ADMIN" } as AuthUser;
const ctx = { ip: "41.35.0.1", userAgent: "AdminWeb/1.0" };

function makeController() {
  const projects = {
    approve: jest.fn().mockResolvedValue({ id: "p1" }),
    reject: jest.fn().mockResolvedValue({ id: "p1" }),
  };
  const audit = { log: jest.fn().mockResolvedValue(undefined) };
  const review = { getForAdminReview: jest.fn() };
  const controller = new ProjectAdminController(
    projects as unknown as ProjectModerationService,
    audit as unknown as AuditService,
    review as unknown as ProjectReviewService,
  );
  return { controller, projects, audit, review };
}

describe("ProjectAdminController audit trail", () => {
  it("writes admin.project_approve when a project is approved", async () => {
    const { controller, audit } = makeController();

    await controller.approve("p1", admin, ctx);

    expect(audit.log).toHaveBeenCalledWith(
      "admin-1",
      "admin.project_approve",
      "project",
      "p1",
      undefined,
      ctx,
    );
  });

  it("writes admin.project_reject with the reason when a project is rejected", async () => {
    const { controller, audit } = makeController();

    await controller.reject(
      "p1",
      admin,
      { reason: "payment-request language" },
      ctx,
    );

    expect(audit.log).toHaveBeenCalledWith(
      "admin-1",
      "admin.project_reject",
      "project",
      "p1",
      { reason: "payment-request language" },
      ctx,
    );
  });

  it("does not audit when the approve itself fails", async () => {
    const { controller, projects, audit } = makeController();
    projects.approve.mockRejectedValue(new Error("not pending"));

    await expect(controller.approve("p1", admin, ctx)).rejects.toThrow(
      "not pending",
    );
    expect(audit.log).not.toHaveBeenCalled();
  });
});
