import type { ProducerAccountType } from "@prisma/client";

import type { ProducerAccountTypeRepository } from "./producer-account-type.repository";
import { ProducerAccountTypeService } from "./producer-account-type.service";

const T = new Date("2026-12-16T10:00:00.000Z");

function types(revision: number): ProducerAccountType[] {
  return [
    {
      id: "t1",
      key: `TYPE_R${revision}`,
      group: "BRAND",
      labelAr: "براند",
      labelEn: "Brand",
      position: 0,
      archivedAt: null,
      createdAt: T,
      updatedAt: T,
    },
  ];
}

function setup() {
  let revision = 1;
  const repo = {
    readRevision: jest.fn(async () => revision),
    readSnapshot: jest.fn(async () => ({ revision, types: types(revision) })),
  };
  const service = new ProducerAccountTypeService(
    repo as unknown as ProducerAccountTypeRepository,
  );
  return {
    repo,
    service,
    bump: () => {
      revision += 1;
    },
  };
}

describe("ProducerAccountTypeService", () => {
  it("loads the list once per revision and serves it from memory", async () => {
    const { repo, service } = setup();
    const first = await service.snapshot();
    const second = await service.snapshot();
    expect(second).toBe(first);
    expect(repo.readSnapshot).toHaveBeenCalledTimes(1);
    expect(repo.readRevision).toHaveBeenCalledTimes(2);
  });

  it("reloads as soon as the revision moves (another instance wrote)", async () => {
    const { repo, service, bump } = setup();
    await service.view();
    bump();
    const view = await service.view();
    expect(view.revision).toBe(2);
    expect(view.groups.find((g) => g.group === "BRAND")?.types[0].key).toBe(
      "TYPE_R2",
    );
    expect(repo.readSnapshot).toHaveBeenCalledTimes(2);
  });

  it("skips the revision read when the caller already has it", async () => {
    const { repo, service } = setup();
    await service.snapshot(1);
    expect(repo.readRevision).not.toHaveBeenCalled();
  });

  it("indexes types by key with their group", async () => {
    const { service } = setup();
    expect((await service.index()).get("TYPE_R1")).toEqual({
      id: "t1",
      key: "TYPE_R1",
      group: "BRAND",
      archived: false,
    });
  });

  it("shares one read between concurrent callers", async () => {
    const { repo, service } = setup();
    await Promise.all([service.view(), service.view(), service.index()]);
    expect(repo.readSnapshot).toHaveBeenCalledTimes(1);
  });
});
