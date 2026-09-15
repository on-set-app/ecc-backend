import { createUser } from "../fixtures";
import {
  disconnectTestPrisma,
  withRollback,
} from "../helpers/database-test-helper";

describe("integration smoke — database round-trip", () => {
  afterAll(async () => {
    await disconnectTestPrisma();
  });

  it("creates and reads a user inside a rolled-back transaction", async () => {
    await withRollback(async (tx) => {
      const created = await createUser(tx, { role: "PRODUCER" });
      const found = await tx.user.findUnique({ where: { id: created.id } });
      expect(found).not.toBeNull();
      expect(found?.role).toBe("PRODUCER");
      expect(found?.phone).toMatch(/^010\d{8}$/);
    });
  });
});
