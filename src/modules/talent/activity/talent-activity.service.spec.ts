import type { PrismaService } from "../../../infra/prisma/prisma.service";

import {
  ACTIVITY_MAP_MAX,
  ACTIVITY_WINDOW_MS,
  TalentActivityService,
} from "./talent-activity.service";

function make(updateMany = jest.fn().mockResolvedValue({ count: 1 })) {
  const prisma = { talentProfile: { updateMany } };
  const service = new TalentActivityService(prisma as unknown as PrismaService);
  return { service, updateMany };
}

const T0 = new Date("2026-12-23T10:00:00.000Z");
const later = (ms: number) => new Date(T0.getTime() + ms);

describe("TalentActivityService.touch", () => {
  it("writes lastActiveAt only when the stored value is older than the window", async () => {
    const { service, updateMany } = make();
    await service.touch("u1", T0);
    expect(updateMany).toHaveBeenCalledWith({
      where: {
        userId: "u1",
        deletedAt: null,
        lastActiveAt: { lt: new Date(T0.getTime() - ACTIVITY_WINDOW_MS) },
      },
      data: { lastActiveAt: T0 },
    });
  });

  it("skips further writes for the same talent inside the window", async () => {
    const { service, updateMany } = make();
    await service.touch("u1", T0);
    expect(service.touch("u1", later(60_000))).toBeNull();
    expect(service.touch("u1", later(ACTIVITY_WINDOW_MS - 1))).toBeNull();
    expect(updateMany).toHaveBeenCalledTimes(1);
  });

  it("writes again once the window has passed", async () => {
    const { service, updateMany } = make();
    await service.touch("u1", T0);
    await service.touch("u1", later(ACTIVITY_WINDOW_MS));
    expect(updateMany).toHaveBeenCalledTimes(2);
    expect(updateMany.mock.calls[1][0].data).toEqual({
      lastActiveAt: later(ACTIVITY_WINDOW_MS),
    });
  });

  it("keeps each talent's window apart", async () => {
    const { service, updateMany } = make();
    await service.touch("u1", T0);
    await service.touch("u2", later(1000));
    expect(updateMany).toHaveBeenCalledTimes(2);
  });

  it("never rejects, and tries again on the next request after a failure", async () => {
    const updateMany = jest
      .fn()
      .mockRejectedValueOnce(new Error("db down"))
      .mockResolvedValue({ count: 1 });
    const { service } = make(updateMany);
    await expect(service.touch("u1", T0)).resolves.toBeUndefined();
    await service.touch("u1", later(1000));
    expect(updateMany).toHaveBeenCalledTimes(2);
  });

  it("keeps its memory bounded, forgetting the oldest talents first", async () => {
    const { service, updateMany } = make();
    for (let i = 0; i <= ACTIVITY_MAP_MAX; i++) {
      void service.touch(`u${i}`, T0);
    }
    // u0 was the oldest entry and was dropped, so it writes again; u1 is still held.
    expect(service.touch("u0", later(1000))).not.toBeNull();
    expect(service.touch(`u${ACTIVITY_MAP_MAX}`, later(1000))).toBeNull();
    expect(updateMany).toHaveBeenCalledTimes(ACTIVITY_MAP_MAX + 2);
  });
});
