import { ReportAdminController } from "./report-admin.controller";
import type { ReportService } from "./report.service";
import type { AuditService } from "../../infra/audit/audit.service";
import type { AuthUser } from "../../common/decorators/current-user.decorator";

// The moderation services inject PushService for DI, which imports the
// ESM-only expo-server-sdk; jest's CommonJS transform cannot load it.
jest.mock("expo-server-sdk", () => ({ Expo: class {} }));

const admin: AuthUser = { userId: "admin-1", role: "ADMIN" } as AuthUser;
const ctx = { ip: "41.35.0.1", userAgent: "AdminWeb/1.0" };

function makeController() {
  const reports = {
    markReviewing: jest.fn().mockResolvedValue({ id: "r1" }),
    resolve: jest.fn().mockResolvedValue({ id: "r1" }),
  };
  const audit = { log: jest.fn().mockResolvedValue(undefined) };
  const controller = new ReportAdminController(
    reports as unknown as ReportService,
    audit as unknown as AuditService,
  );
  return { controller, reports, audit };
}

describe("ReportAdminController audit trail", () => {
  it("writes report.reviewing with request context when a report moves to review", async () => {
    const { controller, audit } = makeController();

    await controller.review("r1", admin, ctx);

    expect(audit.log).toHaveBeenCalledWith(
      "admin-1",
      "report.reviewing",
      "report",
      "r1",
      undefined,
      ctx,
    );
  });

  it("writes report.<action> with resolution params and request context", async () => {
    const { controller, audit } = makeController();

    await controller.resolve(
      "r1",
      admin,
      { action: "DISMISS", resolutionNote: "ok" },
      ctx,
    );

    expect(audit.log).toHaveBeenCalledWith(
      "admin-1",
      "report.dismiss",
      "report",
      "r1",
      { action: "DISMISS", reason: null, resolutionNote: "ok" },
      ctx,
    );
  });
});
