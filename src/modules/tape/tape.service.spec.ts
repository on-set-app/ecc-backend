import type { EventEmitter2 } from "@nestjs/event-emitter";

import { TapeTooLongError } from "../../common/errors/domain-errors";
import { Events, TAPE_LIMIT_SEC_DEFAULT } from "@shared";

import { ForbiddenError, NotFoundError } from "../../common/errors/app-error";
import {
  MediaUploadMismatchError,
  TapeRequestExistsError,
  TapeRequestInvalidTransitionError,
  RoleNotOpenError,
} from "../../common/errors/domain-errors";
import type { R2Service } from "../../infra/media/r2.service";
import type { ProducerRepository } from "../producer/producer.repository";
import type { TalentRepository } from "../talent/talent.repository";

import {
  type TapeRequestRepository,
  type TapeRequestWithEmbeds,
} from "./tape.repository";
import { TapeService } from "./tape.service";

// =============================================================================
// TapeService spec — ownership leak guards, application-state gate, single
// open request, key-prefix ownership on submit, sanitized decline reasons,
// cancel transitions, participant-only reads, event emission.
// =============================================================================

const PRODUCER = { id: "p1", userId: "u-prod", companyName: "Mizan Studios" };
const TALENT = { id: "t1", userId: "u-talent", displayName: "Sara Test" };

// Talent columns the auto-slate reads. Adult, city-precision, fully
// complete — the "everything fills that can fill" baseline, so tests that
// care about a redaction override exactly one field.
const SLATE_TALENT = {
  displayName: "Sara Test",
  dob: new Date("1995-03-01T00:00:00.000Z"),
  city: "Cairo",
  heightCm: 170,
  hideAge: false,
  isMinor: false,
  locationPrecision: "CITY",
  completeness: 90,
  guardianConsentStatus: null,
  idVerifiedAt: null,
};

const APPLICATION = {
  id: "app1",
  status: "SUBMITTED",
  talentId: "t1",
  role: {
    id: "r1",
    title: "Lead",
    project: {
      title: "Cairo Nights",
      producerId: "p1",
      status: "PUBLISHED",
      deletedAt: null,
    },
  },
  talent: { userId: "u-talent", displayName: "Sara Test" },
};

const PARTICIPANTS = {
  id: "app1",
  talent: { userId: "u-talent" },
  role: { project: { producer: { userId: "u-prod" } } },
};

function makeTapeRow(
  overrides: Partial<TapeRequestWithEmbeds> = {},
): TapeRequestWithEmbeds {
  return {
    id: "tr1",
    applicationId: "app1",
    talentId: "t1",
    producerId: "p1",
    instructions: "Read scene 4, medium shot, neutral background.",
    sides: null,
    dueAt: null,
    status: "REQUESTED",
    tapeLimitSec: null,
    videoKey: null,
    thumbKey: null,
    durationMs: null,
    declineReason: null,
    createdAt: new Date("2026-01-01T10:00:00Z"),
    submittedAt: null,
    declinedAt: null,
    cancelledAt: null,
    expiredAt: null,
    slateSnapshot: null,
    watchedAt: null,
    application: {
      role: {
        id: "r1",
        title: "Lead",
        projectId: "proj1",
        project: { title: "Cairo Nights" },
      },
    },
    producer: {
      id: "p1",
      companyName: "Mizan Studios",
      verified: true,
      userId: "u-prod",
    },
    talent: {
      id: "t1",
      displayName: "Sara Test",
      userId: "u-talent",
      mediaAssets: [],
    },
    ...overrides,
  } as TapeRequestWithEmbeds;
}

const foldWrite = (_id: string, data: object) => {
  // Strip nested relation-write fragments before folding the payload into
  // the fixture. Prisma returns the HYDRATED relation on a nested write,
  // not the `{ update: {...} }` instruction — letting the instruction
  // through would replace the row's embeds with a write payload and make
  // the fixture lie about what the service sees back.
  const { application: _nestedWrite, ...scalars } = data as Record<
    string,
    unknown
  >;
  void _nestedWrite;
  return Promise.resolve(
    makeTapeRow(scalars as Partial<TapeRequestWithEmbeds>),
  );
};

function makeService(
  overrides: {
    application?: typeof APPLICATION | null;
    request?: TapeRequestWithEmbeds | null;
  } = {},
) {
  const repo = {
    findApplicationForTape: jest
      .fn()
      .mockResolvedValue(
        overrides.application === undefined
          ? APPLICATION
          : overrides.application,
      ),
    findApplicationParticipants: jest.fn().mockResolvedValue(PARTICIPANTS),
    findRequestedByApplication: jest.fn().mockResolvedValue(null),
    findById: jest
      .fn()
      .mockResolvedValue(
        overrides.request === undefined ? makeTapeRow() : overrides.request,
      ),
    create: jest.fn().mockResolvedValue(makeTapeRow()),
    update: jest.fn().mockImplementation(foldWrite),
    updateIfRequested: jest.fn().mockImplementation(foldWrite),
    listRequestedForTalent: jest.fn().mockResolvedValue([]),
    listByApplication: jest.fn().mockResolvedValue([makeTapeRow()]),
    findTalentForSlate: jest.fn().mockResolvedValue(SLATE_TALENT),
    countCompletedBookings: jest.fn().mockResolvedValue(3),
    listExpirable: jest.fn().mockResolvedValue([]),
    markExpired: jest.fn().mockResolvedValue(undefined),
  };
  const producers = { findByUserId: jest.fn().mockResolvedValue(PRODUCER) };
  const talents = { findByUserId: jest.fn().mockResolvedValue(TALENT) };
  const r2 = {
    publicUrlFor: jest.fn((key: string) => `https://cdn.test/${key}`),
    createPresignedGet: jest.fn(({ key }: { key: string }) =>
      Promise.resolve(`https://cdn.test/${key}?sig=abc`),
    ),
    deleteObject: jest.fn().mockResolvedValue(undefined),
    headObject: jest.fn().mockResolvedValue({
      exists: true,
      contentLength: 1024,
      contentType: "video/mp4",
    }),
  };
  const events = { emitAsync: jest.fn() };
  const service = new TapeService(
    repo as unknown as TapeRequestRepository,
    producers as unknown as ProducerRepository,
    talents as unknown as TalentRepository,
    r2 as unknown as R2Service,
    events as unknown as EventEmitter2,
  );
  return { service, repo, producers, talents, r2, events };
}

const CREATE_INPUT = { instructions: "Read scene 4, medium shot." };

describe("TapeService.create", () => {
  it("creates the request and notifies the talent", async () => {
    const { service, events } = makeService();
    const view = await service.create("u-prod", "app1", CREATE_INPUT);
    expect(view.id).toBe("tr1");
    expect(view.role?.projectTitle).toBe("Cairo Nights");
    expect(events.emitAsync).toHaveBeenCalledWith(
      Events.TapeRequestCreated,
      expect.objectContaining({
        tapeRequestId: "tr1",
        applicationId: "app1",
        recipientUserId: "u-talent",
      }),
    );
  });

  it("converts dueAt to a Date and passes sides through", async () => {
    const { service, repo } = makeService();
    await service.create("u-prod", "app1", {
      ...CREATE_INPUT,
      sides: "INT. CAFE — DAY",
      dueAt: "2026-08-01T12:00:00.000Z",
    });
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        sides: "INT. CAFE — DAY",
        dueAt: new Date("2026-08-01T12:00:00.000Z"),
      }),
    );
  });

  it("requires a producer profile", async () => {
    const { service, producers } = makeService();
    producers.findByUserId.mockResolvedValueOnce(null);
    await expect(
      service.create("u-x", "app1", CREATE_INPUT),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("404s on another producer's application (no ownership leak)", async () => {
    const { service } = makeService({
      application: {
        ...APPLICATION,
        role: {
          ...APPLICATION.role,
          project: { ...APPLICATION.role.project, producerId: "p-other" },
        },
      },
    });
    await expect(
      service.create("u-prod", "app1", CREATE_INPUT),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("rejects applications outside SUBMITTED/SHORTLISTED", async () => {
    const { service } = makeService({
      application: { ...APPLICATION, status: "REJECTED" },
    });
    await expect(
      service.create("u-prod", "app1", CREATE_INPUT),
    ).rejects.toBeInstanceOf(TapeRequestInvalidTransitionError);
  });

  it("refuses a request on a CLOSED project (QA 2026-11-02)", async () => {
    const { service, repo } = makeService({
      application: {
        ...APPLICATION,
        role: {
          ...APPLICATION.role,
          project: { ...APPLICATION.role.project, status: "CLOSED" },
        },
      },
    });
    await expect(
      service.create("u-prod", "app1", CREATE_INPUT),
    ).rejects.toBeInstanceOf(RoleNotOpenError);
    expect(repo.create).not.toHaveBeenCalled();
  });

  it("maps a lost create race (P2002) to TAPE_REQUEST_EXISTS", async () => {
    const { service, repo } = makeService();
    const { Prisma } = jest.requireActual("@prisma/client");
    repo.create.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("dup", {
        code: "P2002",
        clientVersion: "5",
      }),
    );
    await expect(
      service.create("u-prod", "app1", CREATE_INPUT),
    ).rejects.toBeInstanceOf(TapeRequestExistsError);
  });

  it("conflicts when a REQUESTED tape request is already open", async () => {
    const { service, repo } = makeService();
    repo.findRequestedByApplication.mockResolvedValueOnce(makeTapeRow());
    await expect(
      service.create("u-prod", "app1", CREATE_INPUT),
    ).rejects.toBeInstanceOf(TapeRequestExistsError);
  });
});

describe("TapeService.submit", () => {
  it("refuses a tape longer than the producer's limit (Q1.6, QA F-16)", async () => {
    const { service, repo } = makeService({});
    repo.findById.mockResolvedValue(makeTapeRow({ tapeLimitSec: 30 }));
    await expect(
      service.submit("u-talent", "tr1", {
        tapeKey: "talent/t1/tape/01ABC.mp4",
        durationMs: 45_000,
      }),
    ).rejects.toBeInstanceOf(TapeTooLongError);
    expect(repo.updateIfRequested).not.toHaveBeenCalled();
  });

  it("accepts a tape within the limit plus one second of slack", async () => {
    const { service, repo } = makeService({});
    repo.findById.mockResolvedValue(makeTapeRow({ tapeLimitSec: 30 }));
    await service.submit("u-talent", "tr1", {
      tapeKey: "talent/t1/tape/01ABC.mp4",
      durationMs: 30_900,
    });
    expect(repo.updateIfRequested).toHaveBeenCalled();
  });

  const SUBMIT_INPUT = {
    tapeKey: "talent/t1/tape/01ABC.mp4",
    thumbKey: "talent/t1/thumb/01DEF.jpg",
    durationMs: 45_000,
  };

  it("persists object KEYS (never durable URLs) and notifies the producer", async () => {
    const { service, repo, events } = makeService();
    const view = await service.submit("u-talent", "tr1", SUBMIT_INPUT);
    expect(repo.updateIfRequested).toHaveBeenCalledWith(
      "tr1",
      expect.objectContaining({
        status: "SUBMITTED",
        // Phase 5: keys, never URLs. A stored durable URL would be a
        // permanent unauthenticated copy of someone's audition — the
        // columns that could hold one no longer exist.
        videoKey: "talent/t1/tape/01ABC.mp4",
        thumbKey: "talent/t1/thumb/01DEF.jpg",
        durationMs: 45_000,
        submittedAt: expect.any(Date),
      }),
    );
    expect(view.status).toBe("SUBMITTED");
    expect(events.emitAsync).toHaveBeenCalledWith(
      Events.TapeRequestSubmitted,
      expect.objectContaining({ recipientUserId: "u-prod" }),
    );
  });

  it("freezes a slate at submit time", async () => {
    const { service, repo } = makeService();
    await service.submit("u-talent", "tr1", SUBMIT_INPUT);
    const [, data] = repo.updateIfRequested.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ];
    expect(data.slateSnapshot).toEqual(
      expect.objectContaining({
        name: "Sara Test",
        heightCm: 170,
        city: "Cairo",
        creditsCount: 3,
      }),
    );
  });

  it("hides a minor age and a governorate-precision city on the slate", async () => {
    const { service, repo } = makeService();
    repo.findTalentForSlate.mockResolvedValueOnce({
      ...SLATE_TALENT,
      isMinor: true,
      guardianConsentStatus: "APPROVED",
      locationPrecision: "GOVERNORATE",
    });
    await service.submit("u-talent", "tr1", SUBMIT_INPUT);
    const [, data] = repo.updateIfRequested.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ];
    expect(data.slateSnapshot).toEqual(
      expect.objectContaining({ age: null, city: null }),
    );
  });

  it("leaves the government-ID slot empty for an unverified talent", async () => {
    const { service, repo } = makeService();
    await service.submit("u-talent", "tr1", SUBMIT_INPUT);
    const [, data] = repo.updateIfRequested.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ];
    // Phone + completeness + guardian = 3. A 4 here without an approved
    // identity check means the ladder is claiming something nobody verified.
    expect(
      (data.slateSnapshot as { verifiedCount: number }).verifiedCount,
    ).toBe(3);
  });

  it("fills the government-ID slot once a reviewer approved an identity check", async () => {
    const { service, repo } = makeService();
    repo.findTalentForSlate.mockResolvedValue({
      ...SLATE_TALENT,
      idVerifiedAt: new Date("2026-08-01T00:00:00.000Z"),
    });

    await service.submit("u-talent", "tr1", SUBMIT_INPUT);

    const [, data] = repo.updateIfRequested.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ];
    expect(
      (data.slateSnapshot as { verifiedCount: number }).verifiedCount,
    ).toBe(4);
  });

  it("marks the application as having a tape so trust-first ordering can see it", async () => {
    const { service, repo } = makeService();
    await service.submit("u-talent", "tr1", SUBMIT_INPUT);
    const [, data] = repo.updateIfRequested.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ];
    expect(data.application).toEqual({ update: { hasTape: true } });
  });

  it("returns a SIGNED url to the owning talent, not a durable one", async () => {
    const { service, r2 } = makeService();
    const view = await service.submit("u-talent", "tr1", SUBMIT_INPUT);
    expect(r2.createPresignedGet).toHaveBeenCalled();
    expect(view.videoUrl).toContain("sig=");
    expect(r2.publicUrlFor).not.toHaveBeenCalled();
  });

  it("rejects a tape key outside the talent's tape/ prefix", async () => {
    const { service } = makeService();
    await expect(
      service.submit("u-talent", "tr1", {
        ...SUBMIT_INPUT,
        tapeKey: "talent/t-other/tape/01ABC.mp4",
      }),
    ).rejects.toBeInstanceOf(MediaUploadMismatchError);
  });

  it("rejects a thumb key outside the talent's thumb/ prefix", async () => {
    const { service } = makeService();
    await expect(
      service.submit("u-talent", "tr1", {
        ...SUBMIT_INPUT,
        thumbKey: "talent/t-other/thumb/01DEF.jpg",
      }),
    ).rejects.toBeInstanceOf(MediaUploadMismatchError);
  });

  // QA 2026-11-02: a key that was never uploaded set hasTape (a ranking
  // boost) and gave the producer a dead player.
  it("refuses a tape key with nothing uploaded behind it", async () => {
    const { service, repo, r2 } = makeService();
    r2.headObject.mockResolvedValueOnce({
      exists: false,
      contentLength: null,
      contentType: null,
    });
    await expect(
      service.submit("u-talent", "tr1", SUBMIT_INPUT),
    ).rejects.toMatchObject({ code: "MEDIA_UPLOAD_MISSING" });
    expect(repo.update).not.toHaveBeenCalled();
  });

  it("refuses a key that only starts with the talent's tape prefix", async () => {
    const { service, repo } = makeService();
    await expect(
      service.submit("u-talent", "tr1", {
        ...SUBMIT_INPUT,
        tapeKey: "talent/t1/tape/../../t-other/tape/x.mp4",
      }),
    ).rejects.toBeInstanceOf(MediaUploadMismatchError);
    expect(repo.update).not.toHaveBeenCalled();
  });

  it("404s on another talent's tape request", async () => {
    const { service } = makeService({
      request: makeTapeRow({ talentId: "t-other" }),
    });
    await expect(
      service.submit("u-talent", "tr1", SUBMIT_INPUT),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("conflicts when the request already left REQUESTED", async () => {
    const { service } = makeService({
      request: makeTapeRow({ status: "CANCELLED" }),
    });
    await expect(
      service.submit("u-talent", "tr1", SUBMIT_INPUT),
    ).rejects.toBeInstanceOf(TapeRequestInvalidTransitionError);
  });
});

describe("TapeService.decline", () => {
  it("declines with a sanitized reason and notifies the producer", async () => {
    const { service, repo, events } = makeService();
    await service.decline("u-talent", "tr1", {
      reason: "Not available, call me on 01012345678",
    });
    const updateArg = repo.updateIfRequested.mock.calls[0][1] as {
      status: string;
      declineReason: string;
    };
    expect(updateArg.status).toBe("DECLINED");
    expect(updateArg.declineReason).not.toContain("01012345678");
    expect(updateArg.declineReason).toContain("[hidden]");
    expect(events.emitAsync).toHaveBeenCalledWith(
      Events.TapeRequestDeclined,
      expect.objectContaining({
        recipientUserId: "u-prod",
        reason: expect.not.stringContaining("01012345678"),
      }),
    );
  });

  it("declines without a reason", async () => {
    const { service, repo, events } = makeService();
    await service.decline("u-talent", "tr1", {});
    expect(repo.updateIfRequested).toHaveBeenCalledWith(
      "tr1",
      expect.objectContaining({ status: "DECLINED", declineReason: null }),
    );
    expect(events.emitAsync).toHaveBeenCalledWith(
      Events.TapeRequestDeclined,
      expect.not.objectContaining({ reason: expect.anything() }),
    );
  });

  it("conflicts when already answered", async () => {
    const { service } = makeService({
      request: makeTapeRow({ status: "SUBMITTED" }),
    });
    await expect(service.decline("u-talent", "tr1", {})).rejects.toBeInstanceOf(
      TapeRequestInvalidTransitionError,
    );
  });
});

describe("TapeService.cancel", () => {
  it("cancels a REQUESTED tape request and notifies the talent", async () => {
    const { service, repo, events } = makeService();
    const view = await service.cancel("u-prod", "tr1");
    expect(repo.updateIfRequested).toHaveBeenCalledWith(
      "tr1",
      expect.objectContaining({
        status: "CANCELLED",
        cancelledAt: expect.any(Date),
      }),
    );
    expect(view.status).toBe("CANCELLED");
    expect(events.emitAsync).toHaveBeenCalledWith(
      Events.TapeRequestCancelled,
      expect.objectContaining({ recipientUserId: "u-talent" }),
    );
  });

  it("404s on another producer's tape request", async () => {
    const { service } = makeService({
      request: makeTapeRow({ producerId: "p-other" }),
    });
    await expect(service.cancel("u-prod", "tr1")).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it("conflicts when the request already left REQUESTED", async () => {
    const { service } = makeService({
      request: makeTapeRow({ status: "DECLINED" }),
    });
    await expect(service.cancel("u-prod", "tr1")).rejects.toBeInstanceOf(
      TapeRequestInvalidTransitionError,
    );
  });
});

describe("TapeService.listForApplication", () => {
  it("returns rows for the talent participant", async () => {
    const { service } = makeService();
    const rows = await service.listForApplication("u-talent", "app1");
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe("tr1");
  });

  it("returns rows for the producer participant", async () => {
    const { service } = makeService();
    const rows = await service.listForApplication("u-prod", "app1");
    expect(rows).toHaveLength(1);
  });

  it("404s for non-participants", async () => {
    const { service } = makeService();
    await expect(
      service.listForApplication("u-stranger", "app1"),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("404s for missing applications", async () => {
    const { service, repo } = makeService();
    repo.findApplicationParticipants.mockResolvedValueOnce(null);
    await expect(
      service.listForApplication("u-talent", "app-x"),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("TapeService.listMine", () => {
  it("requires a talent profile", async () => {
    const { service, talents } = makeService();
    talents.findByUserId.mockResolvedValueOnce(null);
    await expect(service.listMine("u-x", { limit: 20 })).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });

  it("pages open requests newest first", async () => {
    const { service, repo } = makeService();
    repo.listRequestedForTalent.mockResolvedValueOnce([
      makeTapeRow({ id: "tr2" }),
      makeTapeRow({ id: "tr1" }),
    ]);
    const result = await service.listMine("u-talent", { limit: 1 });
    expect(result.items).toHaveLength(1);
    expect(result.items[0].id).toBe("tr2");
    expect(result.nextCursor).not.toBeNull();
  });
});

// =============================================================================
// ON-SET Phase 5 — tape privacy.
//
// These tests exist to FAIL if the privacy rules are quietly removed. Each
// one pins a rule that has no other enforcement: the type system is happy
// either way, and the feature still "works" from the outside if any of them
// regresses. That is exactly why they are here.
// =============================================================================

describe("TapeService — Phase 5 streaming privacy", () => {
  const SUBMITTED_ROW = () =>
    makeTapeRow({
      status: "SUBMITTED",
      submittedAt: new Date("2026-02-01T10:00:00Z"),
      videoKey: "talent/t1/tape/01ABC.mp4",
      thumbKey: "talent/t1/thumb/01DEF.jpg",
    });

  it("signs urls for a participant on the application-scoped list", async () => {
    const { service, repo, r2 } = makeService();
    repo.listByApplication.mockResolvedValueOnce([SUBMITTED_ROW()]);
    const [view] = await service.listForApplication("u-prod", "app1");
    expect(view.videoUrl).toContain("sig=");
    expect(r2.createPresignedGet).toHaveBeenCalledWith(
      expect.objectContaining({ key: "talent/t1/tape/01ABC.mp4" }),
    );
  });

  it("404s a non-participant instead of leaking that the application exists", async () => {
    const { service, repo } = makeService();
    repo.findApplicationParticipants.mockResolvedValueOnce({
      id: "app1",
      talent: { userId: "someone-else" },
      role: { project: { producer: { userId: "another-producer" } } },
    });
    await expect(
      service.listForApplication("u-prod", "app1"),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("serves nothing when there is no key — there is no durable-url fallback", async () => {
    const { service, repo, r2 } = makeService();
    repo.listByApplication.mockResolvedValueOnce([
      makeTapeRow({
        status: "SUBMITTED",
        submittedAt: new Date("2026-02-01T10:00:00Z"),
        videoKey: null,
        thumbKey: null,
      }),
    ]);
    const [view] = await service.listForApplication("u-prod", "app1");
    expect(view.videoUrl).toBeNull();
    expect(view.thumbUrl).toBeNull();
    expect(r2.createPresignedGet).not.toHaveBeenCalled();
  });

  it("reports a forward-looking expiry, not the past-tense expiredAt", async () => {
    const { service, repo } = makeService();
    repo.listByApplication.mockResolvedValueOnce([SUBMITTED_ROW()]);
    const [view] = await service.listForApplication("u-prod", "app1");
    // submittedAt 2026-02-01 + 30d retention.
    expect(view.expiresAt).toBe("2026-03-03T10:00:00.000Z");
  });

  it("resolves tapeLimitSec to the default rather than emitting null", async () => {
    const { service, repo } = makeService();
    repo.listByApplication.mockResolvedValueOnce([makeTapeRow()]);
    const [view] = await service.listForApplication("u-prod", "app1");
    expect(view.tapeLimitSec).toBe(TAPE_LIMIT_SEC_DEFAULT);
  });

  it("stores a producer-chosen tapeLimitSec", async () => {
    const { service, repo } = makeService();
    await service.create("u-prod", "app1", {
      ...CREATE_INPUT,
      tapeLimitSec: 30,
    });
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({ tapeLimitSec: 30 }),
    );
  });
});

describe("TapeService — answering a request that was already answered (QA 2026-11-02)", () => {
  it("is a 409 when the guarded write matched nothing, and emits nothing", async () => {
    const { service, repo, events } = makeService();
    repo.updateIfRequested.mockResolvedValueOnce(null);
    await expect(service.decline("u-talent", "tr1", {})).rejects.toBeInstanceOf(
      TapeRequestInvalidTransitionError,
    );
    expect(events.emitAsync).not.toHaveBeenCalled();
  });
});

describe("TapeService.markWatched", () => {
  const WATCHABLE = () =>
    makeTapeRow({
      status: "SUBMITTED",
      submittedAt: new Date(),
      watchedAt: null,
    });

  it("stamps watchedAt on first playback", async () => {
    const { service, repo } = makeService();
    repo.findById.mockResolvedValueOnce(WATCHABLE());
    await service.markWatched("u-prod", "tr1");
    expect(repo.update).toHaveBeenCalledWith(
      "tr1",
      expect.objectContaining({ watchedAt: expect.any(Date) }),
    );
  });

  it("is idempotent — a rewatch must not move the timestamp", async () => {
    const { service, repo } = makeService();
    repo.findById.mockResolvedValueOnce(
      makeTapeRow({
        status: "SUBMITTED",
        watchedAt: new Date("2026-02-02T10:00:00Z"),
      }),
    );
    await service.markWatched("u-prod", "tr1");
    expect(repo.update).not.toHaveBeenCalled();
  });

  it("404s a producer who does not own the request", async () => {
    const { service, repo } = makeService();
    repo.findById.mockResolvedValueOnce(
      makeTapeRow({ producerId: "p-other", status: "SUBMITTED" }),
    );
    await expect(service.markWatched("u-prod", "tr1")).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});

describe("TapeService.sweepExpiredTapes", () => {
  it("deletes both objects and marks the row expired", async () => {
    const { service, repo, r2 } = makeService();
    repo.listExpirable.mockResolvedValueOnce([
      {
        id: "tr1",
        videoKey: "talent/t1/tape/a.mp4",
        thumbKey: "talent/t1/thumb/a.jpg",
      },
    ]);
    const result = await service.sweepExpiredTapes(200);
    expect(r2.deleteObject).toHaveBeenCalledWith("talent/t1/tape/a.mp4");
    expect(r2.deleteObject).toHaveBeenCalledWith("talent/t1/thumb/a.jpg");
    expect(repo.markExpired).toHaveBeenCalledWith("tr1", expect.any(Date));
    expect(result).toEqual({ expired: 1, deleteFailures: 0 });
  });

  it("keeps sweeping later rows when one object refuses to delete", async () => {
    const { service, repo, r2 } = makeService();
    repo.listExpirable.mockResolvedValueOnce([
      { id: "tr1", videoKey: "stuck.mp4", thumbKey: null },
      { id: "tr2", videoKey: "fine.mp4", thumbKey: null },
    ]);
    r2.deleteObject.mockRejectedValueOnce(new Error("ServiceUnavailable"));
    const result = await service.sweepExpiredTapes(200);
    // The failure must not stall the rows behind it...
    expect(result.expired).toBe(1);
    expect(result.deleteFailures).toBe(1);
    expect(repo.markExpired).toHaveBeenCalledTimes(1);
    expect(repo.markExpired).toHaveBeenCalledWith("tr2", expect.any(Date));
  });

  it("does NOT record an expiry it did not carry out", async () => {
    const { service, repo, r2 } = makeService();
    repo.listExpirable.mockResolvedValueOnce([
      { id: "tr1", videoKey: "stuck.mp4", thumbKey: null },
    ]);
    r2.deleteObject.mockRejectedValueOnce(new Error("ServiceUnavailable"));
    await service.sweepExpiredTapes(200);
    // Stamping expiredAt here would claim a deletion that never happened
    // and null the only key left to retry with — the bytes would survive
    // forever with nothing pointing at them. The row must stay eligible.
    expect(repo.markExpired).not.toHaveBeenCalled();
  });

  it("asks only for rows past the retention cutoff", async () => {
    const { service, repo } = makeService();
    await service.sweepExpiredTapes(200, new Date("2026-03-31T00:00:00Z"));
    expect(repo.listExpirable).toHaveBeenCalledWith(
      new Date("2026-03-01T00:00:00Z"),
      200,
    );
  });
});
