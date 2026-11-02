import { ApplicationListener } from "./application.listener";
import type { ApplicationService } from "./application.service";

function makeListener(
  rescore = jest.fn().mockResolvedValue(0),
  rescoreRole = jest.fn().mockResolvedValue(0),
) {
  const service = { rescoreForTalent: rescore, rescoreForRole: rescoreRole };
  return {
    listener: new ApplicationListener(service as unknown as ApplicationService),
    rescore,
    rescoreRole,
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

describe("ApplicationListener.onRoleSkillsUpdated (Q2.8, QA P-26)", () => {
  it("re-scores every live application on the role", async () => {
    const { listener, rescoreRole } = makeListener();
    await listener.onRoleSkillsUpdated({
      roleId: "r1",
      requiredSkills: ["تمثيل"],
      preferredSkills: [],
    });
    expect(rescoreRole).toHaveBeenCalledWith("r1");
  });

  it("swallows a failure rather than failing the role edit", async () => {
    const { listener } = makeListener(
      undefined,
      jest.fn().mockRejectedValue(new Error("db")),
    );
    await expect(
      listener.onRoleSkillsUpdated({
        roleId: "r1",
        requiredSkills: [],
        preferredSkills: [],
      }),
    ).resolves.toBeUndefined();
  });
});
