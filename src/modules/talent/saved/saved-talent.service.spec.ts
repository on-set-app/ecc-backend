import type { MediaAsset, TalentProfile } from "@prisma/client";

import { ErrorCodes, SAVED_TALENT_MAX } from "@shared";

import {
  NotFoundError,
  ValidationError,
} from "../../../common/errors/app-error";
import {
  ProducerNotApprovedForSearchError,
  TalentProfileUnavailableError,
} from "../../../common/errors/domain-errors";
import { encodeCursor } from "../../../common/pagination/cursor";
import type { ProducerRepository } from "../../producer/producer.repository";
import type { TalentService } from "../talent.service";

import { SavedTalentLimitError } from "./saved-talent.errors";
import type {
  SavedTalentListRow,
  SavedTalentRepository,
} from "./saved-talent.repository";
import { SavedTalentService } from "./saved-talent.service";
import { GuardianMinors } from "../../guardian/guardian-minors";

const PRODUCER: {
  id: string;
  userId: string;
  canSearchTalent: boolean;
  verified?: boolean;
  verificationExpiresAt?: Date | null;
} = { id: "p1", userId: "u-prod", canSearchTalent: true };
const SAVED_AT = new Date("2026-12-19T10:00:00.000Z");

function makeDeps(producer: typeof PRODUCER | null = PRODUCER) {
  const repo = {
    saveCapped: jest.fn().mockResolvedValue({
      id: "s1",
      producerId: "p1",
      talentId: "t1",
      createdAt: SAVED_AT,
    }),
    unsave: jest.fn().mockResolvedValue(undefined),
    listOpenable: jest.fn().mockResolvedValue([]),
  };
  const producers = { findByUserId: jest.fn().mockResolvedValue(producer) };
  const talents = {
    assertProducerMayViewById: jest.fn().mockResolvedValue({ id: "t1" }),
  };
  const svc = new SavedTalentService(
    repo as unknown as SavedTalentRepository,
    producers as unknown as ProducerRepository,
    talents as unknown as TalentService,
    GuardianMinors.fixed(false),
  );
  return { svc, repo, producers, talents };
}

/** Just the talent columns toTalentSearchRow reads. */
function talentRow(id: string, media: Partial<MediaAsset>[] = []) {
  return {
    id,
    displayName: `Talent ${id}`,
    categories: ["ACTOR"],
    dob: new Date("1995-06-15T00:00:00.000Z"),
    hideAge: false,
    isMinor: false,
    governorate: "Cairo",
    city: "Cairo",
    locationPrecision: "CITY",
    heightCm: 170,
    lastActiveAt: new Date(),
    ratingAvg: 0,
    ratingCount: 0,
    mediaAssets: media.map((m) => ({ deletedAt: null, ...m })),
  } as unknown as TalentProfile & { mediaAssets: MediaAsset[] };
}

function listRow(
  id: string,
  createdAt: Date,
  talentId = `t-${id}`,
): SavedTalentListRow {
  return { id, createdAt, talent: talentRow(talentId) };
}

describe("SavedTalentService.save", () => {
  it("saves a profile the producer can open and answers the savedAt", async () => {
    const { svc, repo, talents } = makeDeps();
    await expect(svc.save("u-prod", "t1")).resolves.toEqual({
      saved: true,
      savedAt: SAVED_AT.toISOString(),
    });
    expect(talents.assertProducerMayViewById).toHaveBeenCalledWith(
      "t1",
      "u-prod",
    );
    expect(repo.saveCapped).toHaveBeenCalledWith(
      {
        id: "p1",
        canSearchTalent: true,
        verified: false,
        minors: { switchOn: false, verifiedProducer: false },
      },
      "t1",
      SAVED_TALENT_MAX,
    );
  });

  it("caps a producer behind the search lock by what their list shows", async () => {
    const { svc, repo } = makeDeps({ ...PRODUCER, canSearchTalent: false });
    await svc.save("u-prod", "t1");
    expect(repo.saveCapped).toHaveBeenCalledWith(
      {
        id: "p1",
        canSearchTalent: false,
        verified: false,
        minors: { switchOn: false, verifiedProducer: false },
      },
      "t1",
      SAVED_TALENT_MAX,
    );
  });

  // UX phase B3a: a live verification opens VERIFIED_PRODUCERS profiles.
  it.each([
    [
      "a live verification",
      { verified: true, verificationExpiresAt: null },
      true,
    ],
    [
      "a lapsed verification",
      { verified: true, verificationExpiresAt: new Date("2020-01-01") },
      false,
    ],
  ])("passes %s to the repository", async (_, verification, verified) => {
    const { svc, repo } = makeDeps({ ...PRODUCER, ...verification });
    await svc.save("u-prod", "t1");
    expect(repo.saveCapped).toHaveBeenCalledWith(
      {
        id: "p1",
        canSearchTalent: true,
        verified,
        // UX phase B7: the minor rule reads the same live verification.
        minors: { switchOn: false, verifiedProducer: verified },
      },
      "t1",
      SAVED_TALENT_MAX,
    );
    await svc.list("u-prod", { limit: 2 });
    expect(repo.listOpenable).toHaveBeenCalledWith(
      {
        id: "p1",
        canSearchTalent: true,
        verified,
        minors: { switchOn: false, verifiedProducer: verified },
      },
      2,
      undefined,
    );
  });

  it("answers the original savedAt on a repeat save (the repository returns the existing row)", async () => {
    const { svc, repo } = makeDeps();
    const original = new Date("2026-11-01T08:30:00.000Z");
    repo.saveCapped.mockResolvedValue({ id: "s1", createdAt: original });
    const res = await svc.save("u-prod", "t1");
    expect(res.savedAt).toBe(original.toISOString());
  });

  it("answers what the profile read answers a producer without a producer profile", async () => {
    const { svc, repo, talents, producers } = makeDeps(null);
    const gateError = new ProducerNotApprovedForSearchError(
      "Publish your first project to view talent profiles",
    );
    talents.assertProducerMayViewById.mockRejectedValue(gateError);
    await expect(svc.save("u-prod", "t1")).rejects.toBe(gateError);
    expect(producers.findByUserId).not.toHaveBeenCalled();
    expect(repo.saveCapped).not.toHaveBeenCalled();
  });

  it("404s NOT_FOUND if the producer profile is gone once the gate passed", async () => {
    const { svc, repo } = makeDeps(null);
    const err = await svc.save("u-prod", "t1").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NotFoundError);
    expect(err).toMatchObject({ status: 404, code: ErrorCodes.NOT_FOUND });
    expect(repo.saveCapped).not.toHaveBeenCalled();
  });

  it.each([
    [
      "unavailable",
      new TalentProfileUnavailableError("This profile is not available"),
    ],
    ["missing", new NotFoundError("Talent profile not found")],
    [
      "search-locked",
      new ProducerNotApprovedForSearchError("Publish your first project"),
    ],
  ])(
    "passes the profile read's error through unchanged (%s) and saves nothing",
    async (_label, gateError) => {
      const { svc, repo, talents } = makeDeps();
      talents.assertProducerMayViewById.mockRejectedValue(gateError);
      await expect(svc.save("u-prod", "t1")).rejects.toBe(gateError);
      expect(repo.saveCapped).not.toHaveBeenCalled();
    },
  );

  it("refuses past the cap with 409 SAVED_TALENT_LIMIT and params.max", async () => {
    const { svc, repo } = makeDeps();
    repo.saveCapped.mockResolvedValue(null);
    const err = await svc.save("u-prod", "t1").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SavedTalentLimitError);
    expect(err).toMatchObject({
      status: 409,
      code: ErrorCodes.SAVED_TALENT_LIMIT,
      params: { max: SAVED_TALENT_MAX },
    });
  });
});

describe("SavedTalentService.unsave", () => {
  it("removes the save without checking the profile", async () => {
    const { svc, repo, talents } = makeDeps();
    await expect(svc.unsave("u-prod", "t1")).resolves.toEqual({
      saved: false,
    });
    expect(repo.unsave).toHaveBeenCalledWith("p1", "t1");
    expect(talents.assertProducerMayViewById).not.toHaveBeenCalled();
  });

  it("answers saved: false without a producer profile, writing nothing", async () => {
    const { svc, repo } = makeDeps(null);
    await expect(svc.unsave("u-prod", "t1")).resolves.toEqual({
      saved: false,
    });
    expect(repo.unsave).not.toHaveBeenCalled();
  });
});

describe("SavedTalentService.list", () => {
  const T1 = new Date("2026-12-19T10:00:00.000Z");
  const T2 = new Date("2026-12-18T10:00:00.000Z");
  const T3 = new Date("2026-12-17T10:00:00.000Z");

  it("maps each row to a talent search row plus savedAt", async () => {
    const { svc, repo } = makeDeps();
    repo.listOpenable.mockResolvedValue([
      {
        id: "s1",
        createdAt: T1,
        talent: talentRow("t1", [
          {
            kind: "IMAGE",
            isPrimary: true,
            url: "https://media.test/a.jpg",
            thumbUrl: "https://media.test/a-thumb.jpg",
          },
          {
            kind: "VIDEO",
            isShowreel: true,
            isPrimary: false,
            durationMs: 61_400,
          },
        ]),
      },
    ]);
    const res = await svc.list("u-prod", { limit: 20 });
    expect(res.nextCursor).toBeNull();
    expect(res.items).toHaveLength(1);
    expect(res.items[0]).toMatchObject({
      id: "t1",
      displayName: "Talent t1",
      primaryPhotoUrl: "https://media.test/a-thumb.jpg",
      reel: { durationSec: 61 },
      savedAt: T1.toISOString(),
    });
  });

  it("asks for the producer's own rows with its search lock, one extra row and no key on the first page", async () => {
    const { svc, repo } = makeDeps({ ...PRODUCER, canSearchTalent: false });
    await svc.list("u-prod", { limit: 2 });
    expect(repo.listOpenable).toHaveBeenCalledWith(
      {
        id: "p1",
        canSearchTalent: false,
        verified: false,
        minors: { switchOn: false, verifiedProducer: false },
      },
      2,
      undefined,
    );
  });

  it("cuts the page at the limit and points the cursor at its last row", async () => {
    const { svc, repo } = makeDeps();
    repo.listOpenable.mockResolvedValue([
      listRow("s1", T1),
      listRow("s2", T2),
      listRow("s3", T3),
    ]);
    const res = await svc.list("u-prod", { limit: 2 });
    expect(res.items.map((i) => i.id)).toEqual(["t-s1", "t-s2"]);
    expect(res.nextCursor).toBe(
      encodeCursor({ id: "s2", sortValue: T2.toISOString() }),
    );
  });

  it("has no cursor when the page is the last one", async () => {
    const { svc, repo } = makeDeps();
    repo.listOpenable.mockResolvedValue([listRow("s1", T1), listRow("s2", T2)]);
    const res = await svc.list("u-prod", { limit: 2 });
    expect(res.items).toHaveLength(2);
    expect(res.nextCursor).toBeNull();
  });

  it("resumes after the cursor's (createdAt, id)", async () => {
    const { svc, repo } = makeDeps();
    const cursor = encodeCursor({ id: "s2", sortValue: T2.toISOString() });
    await svc.list("u-prod", { limit: 2, cursor });
    expect(repo.listOpenable).toHaveBeenCalledWith(
      {
        id: "p1",
        canSearchTalent: true,
        verified: false,
        minors: { switchOn: false, verifiedProducer: false },
      },
      2,
      { createdAt: T2, id: "s2" },
    );
  });

  it.each([
    ["garbage", "not-a-cursor"],
    ["no sortValue", encodeCursor({ id: "s2" })],
    ["a numeric sortValue", encodeCursor({ id: "s2", sortValue: 3 })],
    ["a bad date", encodeCursor({ id: "s2", sortValue: "yesterday" })],
    [
      "an impossible day",
      encodeCursor({ id: "s2", sortValue: "2026-02-31T00:00:00.000Z" }),
    ],
    [
      "a date with an offset",
      encodeCursor({ id: "s2", sortValue: "2026-12-18T10:00:00+02:00" }),
    ],
    ...[
      "+200000-01-01T00:00:00.000Z",
      "-010000-01-01T00:00:00.000Z",
      "+275760-09-13T00:00:00.000Z",
    ].map((sortValue) => [
      `an extended year (${sortValue})`,
      encodeCursor({ id: "s2", sortValue }),
    ]),
  ])("400s on a cursor with %s", async (_label, cursor) => {
    const { svc, repo } = makeDeps();
    await expect(
      svc.list("u-prod", { limit: 2, cursor }),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(repo.listOpenable).not.toHaveBeenCalled();
  });

  it("404s NOT_FOUND without a producer profile", async () => {
    const { svc } = makeDeps(null);
    await expect(svc.list("u-prod", { limit: 20 })).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});
