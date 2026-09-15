import { ApplicationListener } from "./application.listener";
import type { ApplicationService } from "./application.service";

function makeListener(rescore = jest.fn().mockResolvedValue(0)) {
  const service = { rescoreForTalent: rescore };
  return {
    listener: new ApplicationListener(service as unknown as ApplicationService),
    rescore,
  };
}

describe("ApplicationListener.onProfileUpdated", () => {
  it("re-scores when a talent changed their skills", async () => {
    const { listener, rescore } = makeListener();

    await listener.onProfileUpdated({
      userId: "u1",
      talentId: "t1",
      skills: ["تمثيل"],
    });

    expect(rescore).toHaveBeenCalledWith("t1", ["تمثيل"]);
  });

  it("ignores an update that did not touch skills", async () => {
    // The event fires on every profile save; only skill changes invalidate
    // the ranking keys, and re-scoring on a display-name edit is pure waste.
    const { listener, rescore } = makeListener();

    await listener.onProfileUpdated({ userId: "u1", talentId: "t1" });

    expect(rescore).not.toHaveBeenCalled();
  });

  it("ignores producer profiles — they carry no skills", async () => {
    const { listener, rescore } = makeListener();

    await listener.onProfileUpdated({
      userId: "u1",
      producerId: "p1",
      skills: ["x"],
    });

    expect(rescore).not.toHaveBeenCalled();
  });

  it("swallows a failure rather than failing the profile save", async () => {
    // A ranking correction is not worth losing a talent's profile edit over.
    // The next skill change retries it.
    const { listener } = makeListener(
      jest.fn().mockRejectedValue(new Error("db down")),
    );

    await expect(
      listener.onProfileUpdated({
        userId: "u1",
        talentId: "t1",
        skills: ["تمثيل"],
      }),
    ).resolves.toBeUndefined();
  });
});
