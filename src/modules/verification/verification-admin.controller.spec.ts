import { VerificationAdminController } from "./verification-admin.controller";
import type { VerificationService } from "./verification.service";
import type { AuditService } from "../../infra/audit/audit.service";
import type { AuthUser } from "../../common/decorators/current-user.decorator";

const admin: AuthUser = { userId: "admin-1", role: "ADMIN" } as AuthUser;
const ctx = { ip: "41.35.0.1", userAgent: "AdminWeb/1.0" };

function makeController() {
  const verifications = {
    approve: jest.fn().mockResolvedValue({ id: "v1" }),
    reject: jest.fn().mockResolvedValue({ id: "v1" }),
    readDocument: jest.fn().mockResolvedValue({ url: "signed" }),
  };
  const audit = { log: jest.fn().mockResolvedValue(undefined) };
  const controller = new VerificationAdminController(
    verifications as unknown as VerificationService,
    audit as unknown as AuditService,
  );
  return { controller, verifications, audit };
}

describe("VerificationAdminController audit trail", () => {
  it("writes admin.verification_approve with the reference number", async () => {
    const { controller, audit } = makeController();

    await controller.approve("v1", admin, { referenceNumber: "REF-9" }, ctx);

    expect(audit.log).toHaveBeenCalledWith(
      "admin-1",
      "admin.verification_approve",
      "verification",
      "v1",
      { referenceNumber: "REF-9" },
      ctx,
    );
  });

  it("writes admin.verification_reject with the reason", async () => {
    const { controller, audit } = makeController();

    await controller.reject(
      "v1",
      admin,
      { reason: "document unreadable" },
      ctx,
    );

    expect(audit.log).toHaveBeenCalledWith(
      "admin-1",
      "admin.verification_reject",
      "verification",
      "v1",
      { reason: "document unreadable" },
      ctx,
    );
  });

  it("writes admin.verification_document_read when a signed document URL is issued", async () => {
    const { controller, audit } = makeController();

    await controller.readDocument("v1", { side: "back" }, admin, ctx);

    expect(audit.log).toHaveBeenCalledWith(
      "admin-1",
      "admin.verification_document_read",
      "verification",
      "v1",
      { side: "back" },
      ctx,
    );
  });

  it("does not audit a document read that failed (e.g. 410 after retention)", async () => {
    const { controller, verifications, audit } = makeController();
    verifications.readDocument.mockRejectedValue(new Error("gone"));

    await expect(
      controller.readDocument("v1", { side: "front" }, admin, ctx),
    ).rejects.toThrow("gone");
    expect(audit.log).not.toHaveBeenCalled();
  });
});
