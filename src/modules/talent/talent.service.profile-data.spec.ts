import type { EventEmitter2 } from "@nestjs/event-emitter";

import { CreateTalentProfileInput, UpdateTalentProfileInput } from "@shared";

import { ValidationError } from "../../common/errors/app-error";
import type { ProducerRepository } from "../producer/producer.repository";
import type { SkillPickValidator } from "../skill-taxonomy/skill-picks";
import { GuardianMinors } from "../guardian/guardian-minors";

import { TalentService } from "./talent.service";
import { ProjectTypeTaxonomyService } from "../project-type-taxonomy/project-type-taxonomy.service";
import type { TalentRepository } from "./talent.repository";

// =============================================================================
// Talent profile phase (B1) — the create and update paths write the new
// columns (explicitly, never a spread of the body), clear busyUntil with OPEN
// / NOT_LOOKING, and re-check the day rules against the Cairo calendar.
// Bodies go through the shared schemas first, as the controller's pipe does.
// UX phase B3a: an old app's BUSY + busyUntil and NOT_LOOKING are stored as
// sent; the new list's LIMITED / NOT_AVAILABLE carry availableFrom.
// =============================================================================

const NOW = new Date("2026-12-19T10:00:00.000Z");

beforeAll(() => {
  jest.useFakeTimers({ now: NOW });
});
afterAll(() => {
  jest.useRealTimers();
});

function make(current: Record<string, unknown> | null = { id: "t1" }) {
  const repo = {
    findByUserId: jest.fn().mockResolvedValue(
      current && {
        userId: "u1",
        categories: ["ACTOR"],
        skills: [],
        dismissedPrompts: [],
        voiceActingBackFlaggedAt: null,
        mediaAssets: [],
        ...current,
      },
    ),
    create: jest.fn(async (data: Record<string, unknown>) => ({
      id: "t1",
      ...data,
    })),
    update: jest.fn(async (_id: string, data: Record<string, unknown>) => ({
      id: "t1",
      ...data,
    })),
  };
  const svc = new TalentService(
    repo as unknown as TalentRepository,
    {} as unknown as ProducerRepository,
    { emitAsync: jest.fn() } as unknown as EventEmitter2,
    { resolve: jest.fn() } as unknown as SkillPickValidator,
    GuardianMinors.fixed(false),
    { settable: jest.fn() } as unknown as ProjectTypeTaxonomyService,
  );
  return { svc, repo };
}

const CREATE_BASE = {
  displayName: "Salma",
  gender: "FEMALE",
  dob: "1998-03-01T00:00:00.000Z",
  governorate: "Cairo",
  categories: ["ACTOR"],
};

const B1_BODY = {
  playingAgeMin: 20,
  playingAgeMax: 28,
  training: [{ title: "Workshop", place: "Cairo", year: 2023 }],
  recentBrands: [{ category: "TELECOM", month: "2026-11", brand: "Nile" }],
  notOpenTo: ["مايوه"],
  chestCm: 90,
  waistCm: 70,
  hipsCm: 95,
  availabilityStatus: "BUSY",
  busyUntil: "2027-01-15",
};

const B1_COLUMNS = {
  playingAgeMin: 20,
  playingAgeMax: 28,
  training: [{ title: "Workshop", place: "Cairo", year: 2023 }],
  recentBrands: [
    { category: "TELECOM", month: "2026-11", brand: "Nile", showBrand: false },
  ],
  notOpenTo: ["مايوه"],
  chestCm: 90,
  waistCm: 70,
  hipsCm: 95,
  availabilityStatus: "BUSY",
  busyUntil: new Date("2027-01-15T00:00:00.000Z"),
  // UX phase B3a.
  availableFrom: null,
};

describe("TalentService.createForUser — B1 columns", () => {
  it("stores every new key", async () => {
    const { svc, repo } = make(null);
    await svc.createForUser(
      "u1",
      CreateTalentProfileInput.parse({ ...CREATE_BASE, ...B1_BODY }),
    );
    const data = repo.create.mock.calls[0][0] as Record<string, unknown>;
    expect(data).toMatchObject(B1_COLUMNS);
  });

  it("writes none of them when the body leaves them out", async () => {
    const { svc, repo } = make(null);
    await svc.createForUser("u1", CreateTalentProfileInput.parse(CREATE_BASE));
    const data = repo.create.mock.calls[0][0] as Record<string, unknown>;
    for (const key of Object.keys(B1_COLUMNS)) {
      expect(data).not.toHaveProperty(key);
    }
  });
});

describe("TalentService.updateOwn — B1 columns", () => {
  it("stores every new key", async () => {
    const { svc, repo } = make();
    await svc.updateOwn("u1", UpdateTalentProfileInput.parse(B1_BODY));
    expect(repo.update.mock.calls[0][1]).toMatchObject(B1_COLUMNS);
  });

  it("leaves untouched keys out of the write", async () => {
    const { svc, repo } = make();
    await svc.updateOwn("u1", UpdateTalentProfileInput.parse({ chestCm: 91 }));
    const data = repo.update.mock.calls[0][1] as Record<string, unknown>;
    expect(data.chestCm).toBe(91);
    for (const key of Object.keys(B1_COLUMNS).filter((k) => k !== "chestCm")) {
      expect(data).not.toHaveProperty(key);
    }
  });

  it.each(["OPEN", "NOT_LOOKING", "NOT_AVAILABLE"])(
    "clears busyUntil and availableFrom when the status becomes %s",
    async (availabilityStatus) => {
      const { svc, repo } = make({
        availabilityStatus: "BUSY",
        busyUntil: new Date("2027-01-15T00:00:00.000Z"),
      });
      await svc.updateOwn(
        "u1",
        UpdateTalentProfileInput.parse({ availabilityStatus }),
      );
      expect(repo.update.mock.calls[0][1]).toMatchObject({
        availabilityStatus,
        busyUntil: null,
        availableFrom: null,
      });
    },
  );

  it.each(["LIMITED", "NOT_AVAILABLE"])(
    "stores %s with its availableFrom day",
    async (availabilityStatus) => {
      const { svc, repo } = make();
      await svc.updateOwn(
        "u1",
        UpdateTalentProfileInput.parse({
          availabilityStatus,
          availableFrom: "2027-02-01",
        }),
      );
      expect(repo.update.mock.calls[0][1]).toMatchObject({
        availabilityStatus,
        busyUntil: null,
        availableFrom: new Date("2027-02-01T00:00:00.000Z"),
      });
    },
  );

  it("refuses an availableFrom that is already today in Cairo, without writing", async () => {
    jest.setSystemTime(new Date("2026-12-18T22:30:00.000Z"));
    try {
      const body = UpdateTalentProfileInput.parse({
        availabilityStatus: "LIMITED",
        availableFrom: "2026-12-19",
      });
      const { svc, repo } = make();
      await expect(svc.updateOwn("u1", body)).rejects.toMatchObject({
        code: "VALIDATION_FAILED",
        params: { field: "availableFrom" },
      });
      expect(repo.update).not.toHaveBeenCalled();
    } finally {
      jest.setSystemTime(NOW);
    }
  });

  it("erases with null and clears lists with []", async () => {
    const { svc, repo } = make();
    await svc.updateOwn(
      "u1",
      UpdateTalentProfileInput.parse({
        playingAgeMin: null,
        playingAgeMax: null,
        hipsCm: null,
        training: [],
        recentBrands: [],
        notOpenTo: [],
      }),
    );
    expect(repo.update.mock.calls[0][1]).toMatchObject({
      playingAgeMin: null,
      playingAgeMax: null,
      hipsCm: null,
      training: [],
      recentBrands: [],
      notOpenTo: [],
    });
  });

  it("refuses a busyUntil that is already past in Cairo, without writing", async () => {
    // 22:30 UTC on the 18th is the 19th in Cairo; the shared schema reads
    // the 18th as possibly today, the service knows better.
    jest.setSystemTime(new Date("2026-12-18T22:30:00.000Z"));
    try {
      const body = UpdateTalentProfileInput.parse({
        availabilityStatus: "BUSY",
        busyUntil: "2026-12-18",
      });
      const { svc, repo } = make();
      await expect(svc.updateOwn("u1", body)).rejects.toBeInstanceOf(
        ValidationError,
      );
      expect(repo.update).not.toHaveBeenCalled();
    } finally {
      jest.setSystemTime(NOW);
    }
  });

  it("refuses on create the same way", async () => {
    jest.setSystemTime(new Date("2026-12-18T22:30:00.000Z"));
    try {
      const body = CreateTalentProfileInput.parse({
        ...CREATE_BASE,
        availabilityStatus: "BUSY",
        busyUntil: "2026-12-18",
      });
      const { svc, repo } = make(null);
      await expect(svc.createForUser("u1", body)).rejects.toMatchObject({
        code: "VALIDATION_FAILED",
        params: { field: "busyUntil" },
      });
      expect(repo.create).not.toHaveBeenCalled();
    } finally {
      jest.setSystemTime(NOW);
    }
  });
});

// UX phase B3a: `gender` keeps the list shipped builds know; genderIdentity
// carries the new one. A shipped build re-sends the OTHER it reads, which
// must not overwrite what a newer build stored.
describe("TalentService — gender on both lists (UX phase B3a)", () => {
  it.each(["NON_BINARY", "PREFER_NOT_TO_SAY"])(
    "keeps a stored %s when an old build saves gender OTHER",
    async (stored) => {
      const { svc, repo } = make({ id: "t1", gender: stored });
      await svc.updateOwn(
        "u1",
        UpdateTalentProfileInput.parse({ gender: "OTHER", bio: "x" }),
      );
      expect(repo.update.mock.calls[0][1]).not.toHaveProperty("gender");
    },
  );

  it.each([
    [{ gender: "MALE" }, "NON_BINARY", "MALE"],
    [{ gender: "OTHER" }, "FEMALE", "OTHER"],
    [{ genderIdentity: "PREFER_NOT_TO_SAY" }, "OTHER", "PREFER_NOT_TO_SAY"],
    [
      { gender: "OTHER", genderIdentity: "NON_BINARY" },
      "PREFER_NOT_TO_SAY",
      "NON_BINARY",
    ],
  ])("stores a real change: %j over %s → %s", async (body, stored, written) => {
    const { svc, repo } = make({ id: "t1", gender: stored });
    await svc.updateOwn("u1", UpdateTalentProfileInput.parse(body));
    expect(repo.update.mock.calls[0][1]).toMatchObject({ gender: written });
  });

  it("creates with genderIdentity when sent, else with gender", async () => {
    const first = make(null);
    await first.svc.createForUser(
      "u1",
      CreateTalentProfileInput.parse({
        ...CREATE_BASE,
        gender: "OTHER",
        genderIdentity: "NON_BINARY",
      }),
    );
    expect(first.repo.create.mock.calls[0][0]).toMatchObject({
      gender: "NON_BINARY",
    });
    const second = make(null);
    await second.svc.createForUser(
      "u1",
      CreateTalentProfileInput.parse({ ...CREATE_BASE, gender: "OTHER" }),
    );
    expect(second.repo.create.mock.calls[0][0]).toMatchObject({
      gender: "OTHER",
    });
  });
});
