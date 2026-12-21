import type { UserConsent } from "@prisma/client";

import { encodeCursor } from "../../common/pagination/cursor";

import type { ConsentRepository } from "./consent.repository";
import { ConsentService } from "./consent.service";

// UX phase B5: GET /v1/me/consents.
function row(overrides: Partial<UserConsent> = {}): UserConsent {
  return {
    id: "c1",
    userId: "u1",
    doc: "APPLY_SHARE_PROFILE",
    version: "2026-12-21",
    locale: "ar",
    acceptedAt: new Date("2026-12-21T10:00:00.000Z"),
    contextType: "APPLICATION",
    contextId: "a1",
    ...overrides,
  };
}

function makeService(rows: UserConsent[]) {
  const repo = { listForUser: jest.fn().mockResolvedValue(rows) };
  const svc = new ConsentService(repo as unknown as ConsentRepository);
  return { svc, repo };
}

describe("ConsentService.listMine", () => {
  it("maps a tick with its context and a legal row with none", async () => {
    const { svc, repo } = makeService([
      row(),
      row({
        id: "c0",
        doc: "TERMS",
        version: "2026-07-27-placeholder",
        locale: "en",
        acceptedAt: new Date("2026-11-02T08:00:00.000Z"),
        contextType: null,
        contextId: null,
      }),
    ]);
    const result = await svc.listMine("u1", { limit: 20 });
    expect(repo.listForUser).toHaveBeenCalledWith("u1", 20, undefined);
    expect(result).toEqual({
      items: [
        {
          id: "c1",
          kind: "APPLY_SHARE_PROFILE",
          version: "2026-12-21",
          locale: "ar",
          acceptedAt: "2026-12-21T10:00:00.000Z",
          context: { type: "APPLICATION", id: "a1" },
        },
        {
          id: "c0",
          kind: "TERMS",
          version: "2026-07-27-placeholder",
          locale: "en",
          acceptedAt: "2026-11-02T08:00:00.000Z",
          context: null,
        },
      ],
      nextCursor: null,
    });
  });

  it("returns a cursor on the last row shown when another page follows", async () => {
    const { svc } = makeService([
      row({ id: "c3" }),
      row({ id: "c2" }),
      row({ id: "c1" }),
    ]);
    const result = await svc.listMine("u1", { limit: 2 });
    expect(result.items.map((i) => i.id)).toEqual(["c3", "c2"]);
    expect(result.nextCursor).toBe(
      encodeCursor({ id: "c2", sortValue: "2026-12-21T10:00:00.000Z" }),
    );
  });

  it("reads the page after the cursor's (acceptedAt, id)", async () => {
    const { svc, repo } = makeService([]);
    await svc.listMine("u1", {
      limit: 5,
      cursor: encodeCursor({ id: "c2", sortValue: "2026-12-21T10:00:00.000Z" }),
    });
    expect(repo.listForUser).toHaveBeenCalledWith("u1", 5, {
      id: "c2",
      acceptedAt: new Date("2026-12-21T10:00:00.000Z"),
    });
  });

  it.each([
    ["garbage", "not-a-cursor"],
    ["a cursor without a time", encodeCursor({ id: "c2" })],
    [
      "an extended-year time",
      encodeCursor({ id: "c2", sortValue: "+200000-01-01T00:00:00.000Z" }),
    ],
  ])("refuses %s with VALIDATION_FAILED", async (_label, cursor) => {
    const { svc, repo } = makeService([]);
    await expect(
      svc.listMine("u1", { limit: 5, cursor }),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED", status: 400 });
    expect(repo.listForUser).not.toHaveBeenCalled();
  });
});
