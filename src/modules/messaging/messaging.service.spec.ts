import { EventEmitter2 } from "@nestjs/event-emitter";
import type {
  Message,
  ProducerProfile,
  Project,
  Role,
  TalentProfile,
  Thread,
} from "@prisma/client";

import type { ListThreadsQuery } from "@shared";

import { Prisma } from "@prisma/client";

import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "../../common/errors/app-error";
import {
  MessageDeletedError,
  MessageEditWindowClosedError,
  MessageNotFoundError,
  MessageNotYoursError,
  MessageOnlyContactError,
  ReplyTargetInvalidError,
  ThreadBlockedError,
  ThreadClosedError,
} from "../../common/errors/domain-errors";
import { encodeCursor } from "../../common/pagination/cursor";
import type { CacheService } from "../../infra/cache/cache.service";
import type { BookingService } from "../booking/booking.service";
import { fakeProjectAccess } from "../../../test/helpers/project-access";
import type { ProducerRepository } from "../producer/producer.repository";
import type { TalentRepository } from "../talent/talent.repository";

import type {
  MessageWithFromUser,
  ThreadWithApplicationStatus,
} from "./messaging.mapper";
import type { MessagingRepository } from "./messaging.repository";
import { MessagingService } from "./messaging.service";
import {
  decodeThreadListCursor,
  encodeThreadListCursor,
} from "./thread-list-cursor";

// =============================================================================
// MessagingService unit spec — coverage for:
//   listThreads()       per-viewer projection · cursor pagination
//   getThread()         ownership 404 leak guard
//   listMessages()      ownership · pagination
//   sendMessage()       sanitization + flag · closed-thread guard ·
//                       message.created event emission ·
//                       CONFIRMED bypass (raw body, no flag, no report)
//   markRead()          per-side write
//   unreadCount()       total across threads
//   ensureThreadForApplication()  idempotency on re-shortlist
//   closeThreadForApplication()   no-op on already closed
//   setConversationStatus()       reopen guard · ARCHIVED idempotence ·
//                                 close stamping
//   UX phase B2: inbox filters + position cursor · reply target checks ·
//                pin / unpin · markAllRead
// =============================================================================

function makeRepo() {
  return {
    findById: jest.fn(),
    findByApplicationId: jest.fn(),
    findParticipants: jest
      .fn()
      .mockResolvedValue({ talentId: "t1", producerId: "p1" }),
    findParticipantUserIds: jest.fn().mockResolvedValue({
      talentUserId: "u-talent",
      producerUserId: "u-prod",
    }),
    listForUser: jest.fn(),
    findListPosition: jest.fn(),
    findMessageInThread: jest.fn(),
    findByClientMessageId: jest.fn().mockResolvedValue(null),
    findMessageForChange: jest.fn(),
    findMessageView: jest.fn(),
    editOwnMessage: jest.fn(),
    deleteOwnMessage: jest.fn().mockResolvedValue(true),
    markAllRead: jest.fn(),
    pin: jest.fn(),
    unpin: jest.fn(),
    countUnreadForUser: jest.fn().mockResolvedValue(0),
    countUnreadByThread: jest.fn().mockResolvedValue(new Map()),
    findUserLocale: jest.fn().mockResolvedValue("en"),
    listMessages: jest.fn(),
    upsertThread: jest.fn(),
    appendUserMessageInTransaction: jest.fn(),
    appendSystemMessageInTransaction: jest.fn(),
    markRead: jest.fn(),
    markChatNotificationsRead: jest.fn().mockResolvedValue(0),
    closeThread: jest.fn(),
    setConversationStatus: jest.fn(),
    reopenThread: jest.fn(),
    closeOpenBetween: jest.fn().mockResolvedValue(0),
    syncConversation: jest.fn(),
  };
}

// Pass-through cache: getOrSet always misses (invokes the loader) so the
// existing repo expectations keep holding; invalidations stay observable.
function makeCache() {
  return {
    getOrSet: jest.fn(
      (_key: string, _ttl: number, loader: () => Promise<unknown>) => loader(),
    ),
    invalidate: jest.fn().mockResolvedValue(undefined),
  };
}

function makeTalentRepo(
  profile: { id: string; userId: string } | null = {
    id: "t1",
    userId: "u-talent",
  },
) {
  return {
    findByUserId: jest
      .fn()
      .mockImplementation((uid: string) =>
        profile && profile.userId === uid ? profile : null,
      ),
    findById: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    search: jest.fn(),
  };
}

function makeProducerRepo(
  profile: { id: string; userId: string } | null = {
    id: "p1",
    userId: "u-prod",
  },
) {
  return {
    findByUserId: jest
      .fn()
      .mockImplementation((uid: string) =>
        profile && profile.userId === uid ? profile : null,
      ),
    findById: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
  };
}

function makeProject(): Project {
  return {
    heldAt: null,
    heldFromStatus: null,
    hiddenAt: null,
    hiddenReason: null,
    hiddenBy: null,
    approvedSnapshot: null,
    id: "proj1",
    producerId: "p1",
    firstPublishedAt: null,
    submittedAt: null,
    title: "Cairo Nights",
    type: "FILM",
    typeKey: "FILM",
    description: "desc",
    shootStart: null,
    shootEnd: null,
    shootMode: "RANGE",
    shootDays: [],
    lat: null,
    lng: null,
    city: "Cairo",
    governorate: "Cairo",
    status: "PUBLISHED",
    moderatedAt: null,
    moderatedBy: null,
    rejectionReason: null,
    rolesFrozen: false,
    closedAt: null,
    archivedAt: null,
    applyDeadline: null,
    coverUrl: null,
    addressLine: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    deletedAt: null,
  };
}

function makeRole(): Role & { project: Project } {
  return {
    heldAt: null,
    id: "r1",
    projectId: "proj1",
    title: "Lead actor",
    headcount: 1,
    gender: null,
    ageMin: 25,
    ageMax: 40,
    heightMinCm: null,
    heightMaxCm: null,
    weightMinKg: null,
    weightMaxKg: null,
    eyeColor: null,
    hairColor: null,
    build: null,
    clothingSize: null,
    languageLevel: null,
    experienceLevel: null,
    professionalLevel: null,
    licenceLevel: null,
    stuntLevel: null,
    accentLevel: null,
    category: "ACTOR",
    categories: ["ACTOR"],
    preferredSkills: [],
    ageGroup: null,
    requiredSkills: [],
    dialects: [],
    payStatus: "PAID",
    payAmountEgp: 50000,
    description: "role desc",
    closedAt: null,
    autoClosedAt: null,
    createdAt: new Date(),
    project: makeProject(),
  };
}

function makeThreadRow(
  overrides: Partial<Thread> = {},
): ThreadWithApplicationStatus & { _count: { messages: number } } {
  return {
    heldAt: null,
    heldFromStatus: null,
    id: "th1",
    applicationId: "a1",
    talentId: "t1",
    producerId: "p1",
    talentLastReadAt: null,
    producerLastReadAt: null,
    closedAt: null,
    conversationStatus: "PENDING",
    lastMessageAt: new Date("2026-05-05"),
    talentPinnedAt: null,
    producerPinnedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    application: { id: "a1", status: "SHORTLISTED", role: makeRole() },
    talent: {
      id: "t1",
      displayName: "Sara Test",
      user: { id: "u-talent" },
      mediaAssets: [],
      // unrelated TalentProfile fields cast away — the embed type only
      // requires the fields used by the mapper.
    } as unknown as ThreadWithApplicationStatus["talent"],
    producer: {
      id: "p1",
      companyName: "Mizan Studios",
      verified: true,
      user: { id: "u-prod" },
    } as unknown as ThreadWithApplicationStatus["producer"],
    messages: [],
    _count: { messages: 0 },
    ...overrides,
  };
}

function makeMessageRow(overrides: Partial<Message> = {}): MessageWithFromUser {
  return {
    id: "m1",
    threadId: "th1",
    fromId: "u-talent",
    toId: "u-prod",
    kind: "USER",
    body: "hello",
    systemParams: null,
    flagged: false,
    systemEventType: null,
    bookingId: null,
    replyToId: null,
    clientMessageId: null,
    editedAt: null,
    deletedAt: null,
    deletedBody: null,
    createdAt: new Date(),
    replyTo: null,
    from: {
      id: "u-talent",
      role: "TALENT",
      talentProfile: { displayName: "Sara Test" },
      producerProfile: null,
    } as unknown as MessageWithFromUser["from"],
    ...overrides,
  };
}

/** A thread row as listForUser returns it: with its inbox position. */
function listed(...rows: ThreadWithApplicationStatus[]) {
  return rows.map((thread) => ({
    thread,
    position: {
      id: thread.id,
      pinnedAt: thread.talentPinnedAt,
      lastMessageAt: thread.lastMessageAt,
    },
  }));
}

function makeBookingService() {
  return {
    // Default: the application has no booking yet. Tests that exercise
    // the embed override this per-case.
    findLatestViewForApplication: jest.fn().mockResolvedValue(null),
  };
}

function makeService(
  opts: {
    repo?: ReturnType<typeof makeRepo>;
    talents?: ReturnType<typeof makeTalentRepo>;
    producers?: ReturnType<typeof makeProducerRepo>;
    events?: { emitAsync: jest.Mock };
    bookingService?: ReturnType<typeof makeBookingService>;
    // UX phase B6: `${projectId}:${userId}` → permission.
    members?: Record<string, "EDITOR" | "REVIEWER" | "VIEWER">;
  } = {},
) {
  const repo = opts.repo ?? makeRepo();
  const talents = opts.talents ?? makeTalentRepo();
  const producers = opts.producers ?? makeProducerRepo();
  const events = opts.events ?? { emitAsync: jest.fn() };
  const bookingService = opts.bookingService ?? makeBookingService();
  const cache = makeCache();
  const service = new MessagingService(
    repo as unknown as MessagingRepository,
    talents as unknown as TalentRepository,
    producers as unknown as ProducerRepository,
    events as unknown as EventEmitter2,
    bookingService as unknown as BookingService,
    cache as unknown as CacheService,
    fakeProjectAccess({ members: opts.members }).access,
  );
  return { service, repo, talents, producers, events, bookingService, cache };
}

// =============================================================================
// listThreads
// =============================================================================

describe("MessagingService.listThreads", () => {
  it("throws ForbiddenError when actor has neither talent nor producer profile", async () => {
    const { service } = makeService({
      talents: makeTalentRepo(null),
      producers: makeProducerRepo(null),
    });
    await expect(service.listThreads("u-noone", { limit: 20 })).rejects.toThrow(
      ForbiddenError,
    );
  });

  it("returns talent-perspective threads when actor is a talent", async () => {
    const repo = makeRepo();
    repo.listForUser.mockResolvedValueOnce(listed(makeThreadRow()));
    const { service } = makeService({ repo });
    const result = await service.listThreads("u-talent", { limit: 20 });
    expect(repo.listForUser).toHaveBeenCalledWith(
      expect.objectContaining({ side: "TALENT", profileId: "t1" }),
    );
    expect(result.items[0].counterparty.role).toBe("PRODUCER");
    // The talent's Block menu needs the producer PROFILE id.
    expect(result.items[0].counterparty.profileId).toBe("p1");
  });

  it("returns producer-perspective threads when actor is a producer", async () => {
    const repo = makeRepo();
    repo.listForUser.mockResolvedValueOnce(listed(makeThreadRow()));
    const { service } = makeService({ repo });
    const result = await service.listThreads("u-prod", { limit: 20 });
    expect(repo.listForUser).toHaveBeenCalledWith(
      expect.objectContaining({ side: "PRODUCER", profileId: "p1" }),
    );
    expect(result.items[0].counterparty.role).toBe("TALENT");
    expect(result.items[0].counterparty.profileId).toBe("t1");
  });

  it("emits nextCursor when limit + 1 rows returned", async () => {
    const repo = makeRepo();
    repo.listForUser.mockResolvedValueOnce(
      listed(
        makeThreadRow({ id: "a" }),
        makeThreadRow({ id: "b" }),
        makeThreadRow({ id: "c" }),
      ),
    );
    const { service } = makeService({ repo });
    const result = await service.listThreads("u-talent", { limit: 2 });
    expect(result.items).toHaveLength(2);
    expect(result.nextCursor).not.toBeNull();
  });

  it("forwards state filter to the repository", async () => {
    const repo = makeRepo();
    repo.listForUser.mockResolvedValueOnce([]);
    const { service } = makeService({ repo });
    await service.listThreads("u-talent", { state: "all", limit: 20 });
    expect(repo.listForUser).toHaveBeenCalledWith(
      expect.objectContaining({ state: "all" }),
    );
  });

  it("forwards the conversation-status filter to the repository", async () => {
    const repo = makeRepo();
    repo.listForUser.mockResolvedValueOnce([]);
    const { service } = makeService({ repo });
    await service.listThreads("u-talent", { status: "CONFIRMED", limit: 20 });
    expect(repo.listForUser).toHaveBeenCalledWith(
      expect.objectContaining({ status: "CONFIRMED" }),
    );
  });

  it("projects conversationStatus + shoot context onto ThreadView", async () => {
    const repo = makeRepo();
    repo.listForUser.mockResolvedValueOnce(
      listed(makeThreadRow({ conversationStatus: "CONFIRMED" })),
    );
    const { service } = makeService({ repo });
    const result = await service.listThreads("u-talent", { limit: 20 });
    expect(result.items[0].conversationStatus).toBe("CONFIRMED");
    // makeProject fixture: shoot dates unset, city Cairo.
    expect(result.items[0].context.shootStart).toBeNull();
    expect(result.items[0].context.shootEnd).toBeNull();
    expect(result.items[0].context.projectCity).toBe("Cairo");
  });
});

// =============================================================================
// getThread / listMessages — ownership leak guard
// =============================================================================

describe("MessagingService.getThread", () => {
  it("returns 404 (not 403) when actor is not a thread participant", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValueOnce(makeThreadRow({ talentId: "t-other" }));
    const { service } = makeService({ repo });
    await expect(service.getThread("u-talent", "th1")).rejects.toThrow(
      NotFoundError,
    );
  });

  it("returns 404 to a rejected talent, while the producer keeps the archive (Q1.7, QA F-09)", async () => {
    const repo = makeRepo();
    const rejected = makeThreadRow({
      application: { id: "a1", status: "REJECTED", role: makeRole() },
    } as Partial<Thread>);
    repo.findById.mockResolvedValue(rejected);
    const { service } = makeService({ repo });
    await expect(service.getThread("u-talent", "th1")).rejects.toThrow(
      NotFoundError,
    );
    await expect(
      service.listMessages("u-talent", "th1", { limit: 20 }),
    ).rejects.toThrow(NotFoundError);
    const forProducer = await service.getThread("u-prod", "th1");
    expect(forProducer.id).toBe("th1");
  });

  it("returns the thread when actor is the talent participant", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValueOnce(makeThreadRow());
    const { service } = makeService({ repo });
    const result = await service.getThread("u-talent", "th1");
    expect(result.id).toBe("th1");
    expect(result.counterparty.role).toBe("PRODUCER");
    expect(result.counterparty.profileId).toBe("p1");
  });

  it("embeds the application status and the latest booking", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValueOnce(
      makeThreadRow({
        application: { id: "a1", status: "BOOKED", role: makeRole() },
      } as Partial<Thread>),
    );
    const bookingService = makeBookingService();
    bookingService.findLatestViewForApplication.mockResolvedValueOnce({
      id: "bk1",
    } as unknown);
    const { service } = makeService({ repo, bookingService });

    const detail = await service.getThread("u-talent", "th1");

    // The reading side rides along for cancelledByViewer (round 4
    // simplification 02); the card still reveals no address.
    expect(bookingService.findLatestViewForApplication).toHaveBeenCalledWith(
      "a1",
      "talent",
    );
    expect(detail.applicationStatus).toBe("BOOKED");
    expect(detail.booking?.id).toBe("bk1");
  });

  it("embeds a null booking when the application has none", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValueOnce(makeThreadRow());
    const { service } = makeService({ repo }); // booking service defaults to null
    const detail = await service.getThread("u-talent", "th1");
    expect(detail.booking).toBeNull();
    expect(detail.applicationStatus).toBe("SHORTLISTED");
  });
});

// =============================================================================
// sendMessage — the meaningful behaviors
// =============================================================================

// A retried send: the app's clientMessageId finds the copy already stored.
describe("MessagingService.sendMessage with a clientMessageId", () => {
  const CID = "6f1c2a7e-0b4d-4f1e-9a51-3c2d1e0f9a88";

  it("stores the id with the message and hands it back to the sender", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValueOnce(makeThreadRow());
    repo.appendUserMessageInTransaction.mockResolvedValueOnce(
      makeMessageRow({ clientMessageId: CID }),
    );
    const { service } = makeService({ repo });
    const result = await service.sendMessage("u-talent", "th1", {
      body: "hello",
      clientMessageId: CID,
    });
    expect(repo.findByClientMessageId).toHaveBeenCalledWith("u-talent", CID);
    expect(repo.appendUserMessageInTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ clientMessageId: CID }),
    );
    expect(result.message.clientMessageId).toBe(CID);
  });

  it("answers a retry with the stored copy, writing and notifying nothing", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValueOnce(makeThreadRow());
    repo.findByClientMessageId.mockResolvedValueOnce(
      makeMessageRow({ id: "m-first", clientMessageId: CID }),
    );
    const events = { emitAsync: jest.fn() };
    const { service, cache } = makeService({ repo, events });
    const result = await service.sendMessage("u-talent", "th1", {
      body: "hello",
      clientMessageId: CID,
    });
    expect(result.message.id).toBe("m-first");
    expect(result.message.clientMessageId).toBe(CID);
    expect(result.sanitization).toBeNull();
    expect(repo.appendUserMessageInTransaction).not.toHaveBeenCalled();
    expect(events.emitAsync).not.toHaveBeenCalled();
    expect(cache.invalidate).not.toHaveBeenCalled();
  });

  it("answers a retry even when the thread closed after the first send", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValueOnce(
      makeThreadRow({ closedAt: new Date() }),
    );
    repo.findByClientMessageId.mockResolvedValueOnce(
      makeMessageRow({ id: "m-first", clientMessageId: CID }),
    );
    const { service } = makeService({ repo });
    await expect(
      service.sendMessage("u-talent", "th1", {
        body: "hello",
        clientMessageId: CID,
      }),
    ).resolves.toMatchObject({ message: { id: "m-first" } });
  });

  it("gives a flagged retry its sanitization report again", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValueOnce(makeThreadRow());
    repo.findByClientMessageId.mockResolvedValueOnce(
      makeMessageRow({
        body: "Call me at [hidden]",
        flagged: true,
        clientMessageId: CID,
      }),
    );
    const { service } = makeService({ repo });
    const result = await service.sendMessage("u-talent", "th1", {
      body: "Call me at +201012345678",
      clientMessageId: CID,
    });
    expect(result.sanitization?.detected).toContain("PHONE");
  });

  it("refuses the same id for another thread (409)", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValueOnce(makeThreadRow());
    repo.findByClientMessageId.mockResolvedValueOnce(
      makeMessageRow({ threadId: "th-other", clientMessageId: CID }),
    );
    const { service } = makeService({ repo });
    const err = await service
      .sendMessage("u-talent", "th1", { body: "hello", clientMessageId: CID })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as ConflictError).params).toEqual({
      reason: "CLIENT_MESSAGE_ID_REUSED",
    });
    expect(repo.appendUserMessageInTransaction).not.toHaveBeenCalled();
  });

  it("answers the loser of a race with the winner's copy, notifying once", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValueOnce(makeThreadRow());
    repo.findByClientMessageId
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(
        makeMessageRow({ id: "m-winner", clientMessageId: CID }),
      );
    repo.appendUserMessageInTransaction.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
        code: "P2002",
        clientVersion: "test",
      }),
    );
    const events = { emitAsync: jest.fn() };
    const { service } = makeService({ repo, events });
    const result = await service.sendMessage("u-talent", "th1", {
      body: "hello",
      clientMessageId: CID,
    });
    expect(result.message.id).toBe("m-winner");
    expect(events.emitAsync).not.toHaveBeenCalled();
  });

  it("still fails a unique violation on a send without an id", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValueOnce(makeThreadRow());
    repo.appendUserMessageInTransaction.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
        code: "P2002",
        clientVersion: "test",
      }),
    );
    const { service } = makeService({ repo });
    await expect(
      service.sendMessage("u-talent", "th1", { body: "hello" }),
    ).rejects.toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
    expect(repo.findByClientMessageId).not.toHaveBeenCalled();
  });

  it("shows the id on the reader's own messages only", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValueOnce(makeThreadRow());
    repo.listMessages.mockResolvedValueOnce([
      makeMessageRow({ id: "mine", fromId: "u-talent", clientMessageId: CID }),
      makeMessageRow({
        id: "theirs",
        fromId: "u-prod",
        clientMessageId: "other-app-id-123",
      }),
    ]);
    const { service } = makeService({ repo });
    const page = await service.listMessages("u-talent", "th1", { limit: 20 });
    expect(page.items.map((m) => [m.id, m.clientMessageId])).toEqual([
      ["mine", CID],
      ["theirs", null],
    ]);
  });
});

describe("MessagingService.sendMessage", () => {
  it("throws ThreadClosedError when the thread is closed", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValueOnce(
      makeThreadRow({ closedAt: new Date() }),
    );
    const { service } = makeService({ repo });
    await expect(
      service.sendMessage("u-talent", "th1", { body: "hello" }),
    ).rejects.toThrow(ThreadClosedError);
  });

  it("persists clean body unchanged + does not flag", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValueOnce(makeThreadRow());
    repo.appendUserMessageInTransaction.mockResolvedValueOnce(
      makeMessageRow({ body: "Are you available 12 May?" }),
    );
    const { service } = makeService({ repo });
    const result = await service.sendMessage("u-talent", "th1", {
      body: "Are you available 12 May?",
    });
    expect(repo.appendUserMessageInTransaction).toHaveBeenCalledWith(
      expect.objectContaining({
        body: "Are you available 12 May?",
        flagged: false,
      }),
    );
    expect(result.sanitization).toBeNull();
  });

  it("sanitizes phone numbers + flags + returns sanitization report", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValueOnce(makeThreadRow());
    repo.appendUserMessageInTransaction.mockResolvedValueOnce(
      makeMessageRow({ body: "Call me at [hidden]", flagged: true }),
    );
    const { service } = makeService({ repo });
    const result = await service.sendMessage("u-talent", "th1", {
      body: "Call me at +201012345678",
    });
    expect(repo.appendUserMessageInTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ flagged: true }),
    );
    const sentBody = (
      repo.appendUserMessageInTransaction.mock.calls[0]?.[0] as {
        body: string;
      }
    ).body;
    expect(sentBody).toContain("[hidden]");
    expect(sentBody).not.toContain("201012345678");
    expect(result.sanitization).not.toBeNull();
    expect(result.sanitization?.detected).toContain("PHONE");
  });

  it("rejects messages whose entire body was leakage", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValueOnce(makeThreadRow());
    const { service } = makeService({ repo });
    await expect(
      service.sendMessage("u-talent", "th1", { body: "+201012345678" }),
    ).rejects.toThrow(MessageOnlyContactError);
    expect(repo.appendUserMessageInTransaction).not.toHaveBeenCalled();
  });

  it("emits message.created with the recipient as the OTHER side", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValueOnce(makeThreadRow());
    repo.appendUserMessageInTransaction.mockResolvedValueOnce(
      makeMessageRow({ id: "m-new" }),
    );
    const events = { emitAsync: jest.fn() };
    const { service } = makeService({ repo, events });
    await service.sendMessage("u-talent", "th1", { body: "hi there" });
    expect(events.emitAsync).toHaveBeenCalledWith(
      "message.created",
      expect.objectContaining({
        messageId: "m-new",
        recipientUserId: "u-prod",
        fromId: "u-talent",
      }),
    );
  });

  // --- ON-SET Phase 2: CONFIRMED threads skip sanitization entirely ---------

  it("stores a phone number verbatim on a CONFIRMED thread (no flag, no report)", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValueOnce(
      makeThreadRow({ conversationStatus: "CONFIRMED" }),
    );
    repo.appendUserMessageInTransaction.mockResolvedValueOnce(
      makeMessageRow({ body: "call me 01012345678" }),
    );
    const { service } = makeService({ repo });
    const result = await service.sendMessage("u-talent", "th1", {
      body: "call me 01012345678",
    });
    expect(repo.appendUserMessageInTransaction).toHaveBeenCalledWith(
      expect.objectContaining({
        body: "call me 01012345678",
        flagged: false,
      }),
    );
    expect(result.sanitization).toBeNull();
  });

  it("accepts an all-leakage body on a CONFIRMED thread (empty-residual check skipped)", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValueOnce(
      makeThreadRow({ conversationStatus: "CONFIRMED" }),
    );
    repo.appendUserMessageInTransaction.mockResolvedValueOnce(
      makeMessageRow({ body: "+201012345678" }),
    );
    const { service } = makeService({ repo });
    const result = await service.sendMessage("u-talent", "th1", {
      body: "+201012345678",
    });
    expect(repo.appendUserMessageInTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ body: "+201012345678", flagged: false }),
    );
    expect(result.sanitization).toBeNull();
  });

  it("still redacts + flags on a PENDING thread", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValueOnce(
      makeThreadRow({ conversationStatus: "PENDING" }),
    );
    repo.appendUserMessageInTransaction.mockResolvedValueOnce(
      makeMessageRow({ body: "call me [hidden]", flagged: true }),
    );
    const { service } = makeService({ repo });
    const result = await service.sendMessage("u-talent", "th1", {
      body: "call me 01012345678",
    });
    const sentBody = (
      repo.appendUserMessageInTransaction.mock.calls[0]?.[0] as {
        body: string;
      }
    ).body;
    expect(sentBody).toContain("[hidden]");
    expect(sentBody).not.toContain("01012345678");
    expect(result.sanitization?.detected).toContain("PHONE");
  });
});

// =============================================================================
// appendSystemMessage — internal write path used by MessagingListener
// =============================================================================

describe("MessagingService.appendSystemMessage", () => {
  it("persists bookingId on booking-narration system messages", async () => {
    const repo = makeRepo();
    repo.appendSystemMessageInTransaction.mockResolvedValueOnce(
      makeMessageRow(),
    );
    const { service } = makeService({ repo });
    await service.appendSystemMessage({
      threadId: "thread-1",
      toId: "user-1",
      body: "Booking offer sent",
      systemEventType: "booking.issued",
      bookingId: "booking-1",
    });
    expect(repo.appendSystemMessageInTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ bookingId: "booking-1" }),
    );
  });
});

// =============================================================================
// markRead / unreadCount
// =============================================================================

describe("MessagingService.markRead", () => {
  it("writes the talent side timestamp when actor is talent", async () => {
    const repo = makeRepo();
    repo.findById
      .mockResolvedValueOnce(makeThreadRow())
      .mockResolvedValueOnce(makeThreadRow({ talentLastReadAt: new Date() }));
    const { service } = makeService({ repo });
    await service.markRead("u-talent", "th1");
    expect(repo.markRead).toHaveBeenCalledWith("th1", "TALENT");
  });

  it("writes the producer side timestamp when actor is producer", async () => {
    const repo = makeRepo();
    repo.findById
      .mockResolvedValueOnce(makeThreadRow())
      .mockResolvedValueOnce(makeThreadRow({ producerLastReadAt: new Date() }));
    const { service } = makeService({ repo });
    await service.markRead("u-prod", "th1");
    expect(repo.markRead).toHaveBeenCalledWith("th1", "PRODUCER");
  });

  it("marks the reader's own chat bell rows for that thread read", async () => {
    const repo = makeRepo();
    repo.findById
      .mockResolvedValueOnce(makeThreadRow())
      .mockResolvedValueOnce(makeThreadRow({ talentLastReadAt: new Date() }));
    const { service } = makeService({ repo });
    await service.markRead("u-talent", "th1");
    expect(repo.markChatNotificationsRead).toHaveBeenCalledTimes(1);
    expect(repo.markChatNotificationsRead).toHaveBeenCalledWith(
      "u-talent",
      "th1",
    );
  });

  it("still reads the thread when the bell rows can't be marked", async () => {
    const repo = makeRepo();
    repo.findById
      .mockResolvedValueOnce(makeThreadRow())
      .mockResolvedValueOnce(makeThreadRow({ talentLastReadAt: new Date() }));
    repo.markChatNotificationsRead.mockRejectedValueOnce(new Error("db down"));
    const { service, cache } = makeService({ repo });
    await expect(service.markRead("u-talent", "th1")).resolves.toBeDefined();
    expect(repo.markRead).toHaveBeenCalledWith("th1", "TALENT");
    expect(cache.invalidate).toHaveBeenCalled();
  });
});

// Round 4 C1: the app-icon badge counts unread threads, so the two moments a
// thread flips between read and unread drop that user's cached badge.
describe("MessagingService app-icon badge invalidation", () => {
  it("markRead drops the reader's badge with their thread count", async () => {
    const repo = makeRepo();
    repo.findById
      .mockResolvedValueOnce(makeThreadRow())
      .mockResolvedValueOnce(makeThreadRow({ talentLastReadAt: new Date() }));
    const { service, cache } = makeService({ repo });
    await service.markRead("u-talent", "th1");
    expect(cache.invalidate).toHaveBeenCalledWith(
      "unread:threads:TALENT:t1",
      // Update 5: the Messages tab number (chats) goes with it.
      "unread:chats:TALENT:t1",
      "unread:badge:u-talent",
      "unread:notif:u-talent",
    );
  });

  it("sendMessage drops the recipient's badge", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValueOnce(makeThreadRow());
    repo.appendUserMessageInTransaction.mockResolvedValueOnce(
      makeMessageRow({ body: "hello" }),
    );
    const { service, cache } = makeService({ repo });
    await service.sendMessage("u-talent", "th1", { body: "hello" });
    expect(cache.invalidate).toHaveBeenCalledWith("unread:badge:u-prod");
  });
});

// Round 4 C1 follow-up: every write that can turn a thread unread, close it
// or reopen it changes the app-icon badge of the people in it.
describe("MessagingService app-icon badge invalidation on thread state", () => {
  const BOTH_BADGES = ["unread:badge:u-talent", "unread:badge:u-prod"];

  function invalidated(cache: { invalidate: jest.Mock }): string[] {
    return cache.invalidate.mock.calls.flat() as string[];
  }

  // Owner decision: SYSTEM lines never count toward the badge (their event
  // counts through its bell row, whose write drops the badge), so appending
  // one changes only the Messages tab counts.
  it("appendSystemMessage drops the thread counts but leaves the badge", async () => {
    const repo = makeRepo();
    const { service, cache } = makeService({ repo });
    await service.appendSystemMessage({
      threadId: "th1",
      toId: "u-talent",
      body: "Shortlisted",
      systemEventType: "application.shortlisted",
    });
    expect(invalidated(cache)).toEqual(
      expect.arrayContaining([
        "unread:threads:TALENT:t1",
        "unread:threads:PRODUCER:p1",
        "unread:chats:TALENT:t1",
        "unread:chats:PRODUCER:p1",
      ]),
    );
    expect(invalidated(cache)).not.toContain("unread:badge:u-talent");
  });

  it("closeThreadForApplication drops both participants' badges", async () => {
    const repo = makeRepo();
    repo.findByApplicationId.mockResolvedValueOnce({
      id: "th1",
      talentId: "t1",
      producerId: "p1",
      closedAt: null,
    } as Thread);
    const { service, cache } = makeService({ repo });
    await service.closeThreadForApplication("a1");
    expect(repo.findParticipantUserIds).toHaveBeenCalledWith("t1", "p1");
    expect(invalidated(cache)).toEqual(expect.arrayContaining(BOTH_BADGES));
  });

  it("closeThreadsBetween (block) drops both participants' badges", async () => {
    const repo = makeRepo();
    repo.closeOpenBetween.mockResolvedValueOnce(1);
    const { service, cache } = makeService({ repo });
    await service.closeThreadsBetween("t1", "p1");
    expect(invalidated(cache)).toEqual(expect.arrayContaining(BOTH_BADGES));
  });

  // Round 4 set 3: the block's transaction closed the threads, so nothing is
  // left open here, yet the counts and badges still have to drop.
  it("drops the badges for threads the block's transaction closed", async () => {
    const repo = makeRepo();
    const { service, cache } = makeService({ repo });
    await service.closeThreadsBetween("t1", "p1", 2);
    expect(invalidated(cache)).toEqual(expect.arrayContaining(BOTH_BADGES));
  });

  it("drops nothing when no thread closed at all", async () => {
    const repo = makeRepo();
    const { service, cache } = makeService({ repo });
    await service.closeThreadsBetween("t1", "p1", 0);
    expect(invalidated(cache)).toEqual([]);
  });

  it("still drops the thread counts when the user lookup fails", async () => {
    const repo = makeRepo();
    repo.findByApplicationId.mockResolvedValueOnce({
      id: "th1",
      talentId: "t1",
      producerId: "p1",
      closedAt: null,
    } as Thread);
    repo.findParticipantUserIds.mockRejectedValueOnce(new Error("db down"));
    const { service, cache } = makeService({ repo });
    await expect(
      service.closeThreadForApplication("a1"),
    ).resolves.toBeUndefined();
    expect(invalidated(cache)).toEqual(
      expect.arrayContaining([
        "unread:threads:TALENT:t1",
        "unread:threads:PRODUCER:p1",
        "unread:chats:TALENT:t1",
        "unread:chats:PRODUCER:p1",
      ]),
    );
  });
});

describe("MessagingService.unreadCount", () => {
  it("returns the canonical total for the resolved side", async () => {
    const repo = makeRepo();
    repo.countUnreadForUser.mockResolvedValueOnce(7);
    const { service } = makeService({ repo });
    const result = await service.unreadCount("u-talent");
    expect(result.totalUnreadCount).toBe(7);
    expect(repo.countUnreadForUser).toHaveBeenCalledWith("TALENT", "t1");
  });
});

// =============================================================================
// Internal write path — ensureThreadForApplication / closeThreadForApplication
// =============================================================================

describe("MessagingService.ensureThreadForApplication", () => {
  it("returns existing thread without re-creating on re-shortlist", async () => {
    const repo = makeRepo();
    repo.findByApplicationId.mockResolvedValueOnce({
      id: "th-existing",
    } as Thread);
    const { service } = makeService({ repo });
    const result = await service.ensureThreadForApplication({
      applicationId: "a1",
      talentId: "t1",
      producerId: "p1",
    });
    expect(result).toEqual({ id: "th-existing", created: false });
    expect(repo.upsertThread).not.toHaveBeenCalled();
  });

  it("creates a new thread on first shortlist", async () => {
    const repo = makeRepo();
    repo.findByApplicationId.mockResolvedValueOnce(null);
    repo.upsertThread.mockResolvedValueOnce({ id: "th-new" } as Thread);
    const { service } = makeService({ repo });
    const result = await service.ensureThreadForApplication({
      applicationId: "a1",
      talentId: "t1",
      producerId: "p1",
    });
    expect(result).toEqual({ id: "th-new", created: true });
  });
});

describe("MessagingService.closeThreadForApplication", () => {
  it("no-ops when no thread exists for the application", async () => {
    const repo = makeRepo();
    repo.findByApplicationId.mockResolvedValueOnce(null);
    const { service } = makeService({ repo });
    await service.closeThreadForApplication("a-missing");
    expect(repo.closeThread).not.toHaveBeenCalled();
  });

  it("no-ops when the thread is already closed", async () => {
    const repo = makeRepo();
    repo.findByApplicationId.mockResolvedValueOnce({
      id: "th1",
      closedAt: new Date(),
    } as Thread);
    const { service } = makeService({ repo });
    await service.closeThreadForApplication("a1");
    expect(repo.closeThread).not.toHaveBeenCalled();
  });

  it("closes an open thread", async () => {
    const repo = makeRepo();
    repo.findByApplicationId.mockResolvedValueOnce({
      id: "th1",
      closedAt: null,
    } as Thread);
    const { service } = makeService({ repo });
    await service.closeThreadForApplication("a1");
    expect(repo.closeThread).toHaveBeenCalledWith("th1");
  });
});

// =============================================================================
// setConversationStatus — ON-SET Phase 2 listener write path
// =============================================================================

describe("MessagingService.setConversationStatus", () => {
  it("no-ops when no thread exists for the application", async () => {
    const repo = makeRepo();
    repo.findByApplicationId.mockResolvedValueOnce(null);
    const { service } = makeService({ repo });
    await service.setConversationStatus("a-missing", "CONFIRMED");
    expect(repo.setConversationStatus).not.toHaveBeenCalled();
  });

  it("stamps CONFIRMED on an open thread without closing it", async () => {
    const repo = makeRepo();
    repo.findByApplicationId.mockResolvedValueOnce({
      id: "th1",
      closedAt: null,
    } as Thread);
    const { service } = makeService({ repo });
    await service.setConversationStatus("a1", "CONFIRMED");
    expect(repo.setConversationStatus).toHaveBeenCalledWith(
      "th1",
      "CONFIRMED",
      {
        close: false,
      },
    );
  });

  it("refuses to move a closed thread back to PENDING (declined after archive)", async () => {
    const repo = makeRepo();
    repo.findByApplicationId.mockResolvedValueOnce({
      id: "th1",
      closedAt: new Date(),
    } as Thread);
    const { service } = makeService({ repo });
    await service.setConversationStatus("a1", "PENDING");
    expect(repo.setConversationStatus).not.toHaveBeenCalled();
  });

  it("still stamps ARCHIVED on an already-closed thread (idempotent, no re-close)", async () => {
    const repo = makeRepo();
    repo.findByApplicationId.mockResolvedValueOnce({
      id: "th1",
      closedAt: new Date(),
    } as Thread);
    const { service } = makeService({ repo });
    await service.setConversationStatus("a1", "ARCHIVED", { close: true });
    // Status write still lands, but closedAt is NOT re-stamped — the
    // paper trail keeps the original closure time.
    expect(repo.setConversationStatus).toHaveBeenCalledWith("th1", "ARCHIVED", {
      close: false,
    });
  });

  it("closes in the same write when close is requested on an open thread", async () => {
    const repo = makeRepo();
    repo.findByApplicationId.mockResolvedValueOnce({
      id: "th1",
      closedAt: null,
    } as Thread);
    const { service } = makeService({ repo });
    await service.setConversationStatus("a1", "ARCHIVED", { close: true });
    expect(repo.setConversationStatus).toHaveBeenCalledWith("th1", "ARCHIVED", {
      close: true,
    });
  });

  it("reports whether a write happened (true applied / false refused)", async () => {
    const repo = makeRepo();
    repo.findByApplicationId
      .mockResolvedValueOnce({ id: "th1", closedAt: null } as Thread)
      .mockResolvedValueOnce({ id: "th1", closedAt: new Date() } as Thread);
    const { service } = makeService({ repo });
    await expect(
      service.setConversationStatus("a1", "CONFIRMED"),
    ).resolves.toBe(true);
    await expect(
      service.setConversationStatus("a1", "CONFIRMED"),
    ).resolves.toBe(false);
  });

  it("onlyIfConfirmed skips a PENDING thread (cancel-from-ISSUED keeps the chat open)", async () => {
    const repo = makeRepo();
    repo.findByApplicationId.mockResolvedValueOnce({
      id: "th1",
      closedAt: null,
      conversationStatus: "PENDING",
    } as Thread);
    const { service } = makeService({ repo });
    const applied = await service.setConversationStatus("a1", "ARCHIVED", {
      close: true,
      onlyIfConfirmed: true,
    });
    expect(applied).toBe(false);
    expect(repo.setConversationStatus).not.toHaveBeenCalled();
  });

  it("onlyIfConfirmed archives a CONFIRMED thread (cancel-after-accept)", async () => {
    const repo = makeRepo();
    repo.findByApplicationId.mockResolvedValueOnce({
      id: "th1",
      closedAt: null,
      conversationStatus: "CONFIRMED",
    } as Thread);
    const { service } = makeService({ repo });
    const applied = await service.setConversationStatus("a1", "ARCHIVED", {
      close: true,
      onlyIfConfirmed: true,
    });
    expect(applied).toBe(true);
    expect(repo.setConversationStatus).toHaveBeenCalledWith("th1", "ARCHIVED", {
      close: true,
    });
  });
});

// =============================================================================
// reopenForNewOffer — fresh offer on a booking-archived thread
// =============================================================================

describe("MessagingService.reopenForNewOffer", () => {
  it("reopens a closed thread whose application is still SHORTLISTED", async () => {
    const repo = makeRepo();
    repo.findByApplicationId.mockResolvedValueOnce({
      id: "th1",
      closedAt: new Date(),
      talentId: "t1",
      producerId: "p1",
      application: { status: "SHORTLISTED" },
    } as unknown as Thread);
    const { service } = makeService({ repo });
    await service.reopenForNewOffer("a1");
    expect(repo.reopenThread).toHaveBeenCalledWith("th1");
  });

  it("never reopens an application-terminal close (withdrawn)", async () => {
    const repo = makeRepo();
    repo.findByApplicationId.mockResolvedValueOnce({
      id: "th1",
      closedAt: new Date(),
      application: { status: "WITHDRAWN" },
    } as unknown as Thread);
    const { service } = makeService({ repo });
    await service.reopenForNewOffer("a1");
    expect(repo.reopenThread).not.toHaveBeenCalled();
  });

  it("no-ops on an open thread", async () => {
    const repo = makeRepo();
    repo.findByApplicationId.mockResolvedValueOnce({
      id: "th1",
      closedAt: null,
      application: { status: "SHORTLISTED" },
    } as unknown as Thread);
    const { service } = makeService({ repo });
    await service.reopenForNewOffer("a1");
    expect(repo.reopenThread).not.toHaveBeenCalled();
  });
});

// Use unused imports to prevent compile warnings on type-only test fixtures.
declare const _unused: TalentProfile | ProducerProfile;

// =============================================================================
// QA 2026-11-02 — per-viewer SYSTEM lines + read-mark-aware unread counts
// =============================================================================

describe("MessagingService per-viewer projection", () => {
  const shortlistLine = makeMessageRow({
    id: "m-sys",
    kind: "SYSTEM",
    fromId: null,
    toId: "u-talent",
    // Written for the talent, in Arabic.
    body: "تم اختيارك في القائمة المختصرة لدور Lead من Mizan Studios.",
    systemEventType: "application.shortlisted",
    systemParams: {
      producer: "Mizan Studios",
      talent: "Sara Test",
      role: "Lead",
    },
  });

  it("renders a SYSTEM line for the producer's side and locale", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValueOnce(makeThreadRow());
    repo.listMessages.mockResolvedValueOnce([{ ...shortlistLine, from: null }]);
    repo.findUserLocale.mockResolvedValueOnce("en");
    const { service } = makeService({ repo });
    const result = await service.listMessages("u-prod", "th1", { limit: 20 });
    expect(result.items[0]?.body).toBe(
      "You shortlisted Sara Test for Lead. Send a message to get started.",
    );
  });

  it("renders the same row for the talent in their own locale", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValueOnce(makeThreadRow());
    repo.listMessages.mockResolvedValueOnce([{ ...shortlistLine, from: null }]);
    repo.findUserLocale.mockResolvedValueOnce("en");
    const { service } = makeService({ repo });
    const result = await service.listMessages("u-talent", "th1", { limit: 20 });
    expect(result.items[0]?.body).toBe(
      "Mizan Studios shortlisted you for Lead. Send a message to introduce yourself.",
    );
  });

  // N-9: the stored body was rendered for the recipient, so it named the
  // wrong actor for the other side. A row without tokens reads neutral.
  it("renders a neutral line for SYSTEM rows written without tokens", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValueOnce(makeThreadRow());
    repo.listMessages.mockResolvedValueOnce([
      { ...shortlistLine, systemParams: null, from: null },
    ]);
    const { service } = makeService({ repo });
    const result = await service.listMessages("u-prod", "th1", { limit: 20 });
    expect(result.items[0]?.body).not.toBe(shortlistLine.body);
    expect([
      "Added to the shortlist.",
      "تمت الإضافة للقائمة المختصرة.",
    ]).toContain(result.items[0]?.body);
  });

  it("takes each inbox row's unread count from the read-mark-aware query", async () => {
    const repo = makeRepo();
    repo.listForUser.mockResolvedValueOnce(
      listed(makeThreadRow({ id: "th1" })),
    );
    repo.countUnreadByThread.mockResolvedValueOnce(new Map([["th1", 3]]));
    const { service } = makeService({ repo });
    const result = await service.listThreads("u-talent", { limit: 20 });
    expect(result.items[0]?.unreadCount).toBe(3);
    expect(repo.countUnreadByThread).toHaveBeenCalledWith("TALENT", [
      { id: "th1", readAt: null },
    ]);
  });
});

// =============================================================================
// QA 2026-11-02 — blocks
// =============================================================================

function blockedThread(overrides: Partial<ThreadWithApplicationStatus> = {}) {
  const row = makeThreadRow(overrides);
  return {
    ...row,
    talent: { ...row.talent, blockedProducers: ["p1"] },
  } as ThreadWithApplicationStatus;
}

describe("MessagingService blocks", () => {
  // Round 4 simplification 02: only the talent is told why; the producer
  // gets the answer any closed thread gives.
  it.each([
    ["the talent", "u-talent", ThreadBlockedError],
    ["the producer", "u-prod", ThreadClosedError],
  ])(
    "refuses a message from %s once the talent blocked the producer",
    async (_who, userId, error) => {
      const repo = makeRepo();
      repo.findById.mockResolvedValueOnce(blockedThread());
      const { service } = makeService({ repo });
      await expect(
        service.sendMessage(userId, "th1", { body: "hello" }),
      ).rejects.toThrow(error);
      expect(repo.appendUserMessageInTransaction).not.toHaveBeenCalled();
    },
  );

  it("shows a blocked thread as CLOSED", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValueOnce(blockedThread());
    const { service } = makeService({ repo });
    const view = await service.getThread("u-prod", "th1");
    expect(view.state).toBe("CLOSED");
  });

  // Round 4 simplification 02: the same closed thread, both sides.
  it("tells only the talent the thread closed because of their block", async () => {
    const repo = makeRepo();
    const closed = blockedThread({
      closedAt: new Date("2026-12-16T10:00:00.000Z"),
      conversationStatus: "ARCHIVED",
    });
    repo.findById.mockResolvedValue(closed);
    repo.listForUser.mockResolvedValue(listed(closed));
    const { service } = makeService({ repo });

    const talentDetail = await service.getThread("u-talent", "th1");
    const producerDetail = await service.getThread("u-prod", "th1");
    const talentInbox = await service.listThreads("u-talent", { limit: 20 });
    const producerInbox = await service.listThreads("u-prod", { limit: 20 });

    expect(talentDetail).toMatchObject({
      state: "CLOSED",
      closedByBlock: true,
    });
    expect(talentInbox.items[0]).toMatchObject({ closedByBlock: true });
    expect(producerDetail).toMatchObject({
      state: "CLOSED",
      closedByBlock: false,
    });
    expect(producerInbox.items[0]).toMatchObject({ closedByBlock: false });
  });

  it("does not mark a thread closed for another reason as closed by a block", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValueOnce(
      makeThreadRow({ closedAt: new Date(), conversationStatus: "ARCHIVED" }),
    );
    const { service } = makeService({ repo });
    const view = await service.getThread("u-talent", "th1");
    expect(view).toMatchObject({ state: "CLOSED", closedByBlock: false });
  });

  it("does not open a thread between blocked parties", async () => {
    const repo = makeRepo();
    repo.findByApplicationId.mockResolvedValueOnce(null);
    const talents = makeTalentRepo();
    talents.findById.mockResolvedValueOnce({
      id: "t1",
      blockedProducers: ["p1"],
    });
    const { service } = makeService({ repo, talents });
    const result = await service.ensureThreadForApplication({
      applicationId: "a1",
      talentId: "t1",
      producerId: "p1",
    });
    expect(result).toBeNull();
    expect(repo.upsertThread).not.toHaveBeenCalled();
  });

  it("closes every open thread between the two on block", async () => {
    const repo = makeRepo();
    repo.closeOpenBetween.mockResolvedValueOnce(2);
    const { service } = makeService({ repo });
    await service.closeThreadsBetween("t1", "p1");
    expect(repo.closeOpenBetween).toHaveBeenCalledWith("t1", "p1");
  });
});

// =============================================================================
// UX phase B2 — inbox filters and cursor, reply, pin, mark all read
// =============================================================================

const CUID = "ckthread0000000000000001";

describe("MessagingService.listThreads (UX phase B2)", () => {
  it("passes the unread / pinned / q filters on, only 'true' filtering", async () => {
    const repo = makeRepo();
    repo.listForUser.mockResolvedValue([]);
    const { service } = makeService({ repo });
    await service.listThreads("u-prod", {
      limit: 20,
      unread: "true",
      pinned: "false",
      q: "nile",
    });
    expect(repo.listForUser).toHaveBeenLastCalledWith(
      expect.objectContaining({
        side: "PRODUCER",
        unread: true,
        pinned: false,
        q: "nile",
        after: undefined,
      }),
    );
  });

  it("lists pins in every state when pinned=true comes without state or status", async () => {
    const repo = makeRepo();
    repo.listForUser.mockResolvedValue([]);
    const { service } = makeService({ repo });
    const cases: Array<[ListThreadsQuery, "open" | "all" | undefined]> = [
      [{ limit: 20, pinned: "true" }, "all"],
      [{ limit: 20, pinned: "true", state: "open" }, "open"],
      [{ limit: 20, pinned: "true", status: "PENDING" }, undefined],
      [{ limit: 20, pinned: "false" }, undefined],
      [{ limit: 20 }, undefined],
    ];
    for (const [query, state] of cases) {
      await service.listThreads("u-prod", query);
      expect(repo.listForUser).toHaveBeenLastCalledWith(
        expect.objectContaining({ state, status: query.status }),
      );
    }
  });

  it("treats a blank search as no search", async () => {
    const repo = makeRepo();
    repo.listForUser.mockResolvedValue([]);
    const { service } = makeService({ repo });
    await service.listThreads("u-talent", { limit: 20, q: "" });
    expect(repo.listForUser).toHaveBeenLastCalledWith(
      expect.objectContaining({ q: undefined }),
    );
  });

  it("resumes after a position cursor without reading the thread", async () => {
    const repo = makeRepo();
    repo.listForUser.mockResolvedValue([]);
    const { service } = makeService({ repo });
    const position = {
      id: CUID,
      pinnedAt: new Date("2026-12-21T08:00:00.000Z"),
      lastMessageAt: new Date("2026-12-20T08:00:00.000Z"),
    };
    await service.listThreads("u-talent", {
      limit: 20,
      cursor: encodeThreadListCursor(position),
    });
    expect(repo.findListPosition).not.toHaveBeenCalled();
    expect(repo.listForUser).toHaveBeenLastCalledWith(
      expect.objectContaining({ after: position }),
    );
  });

  it("resolves a pre-B2 {id} cursor from that thread's current position", async () => {
    const repo = makeRepo();
    repo.listForUser.mockResolvedValue([]);
    const position = {
      id: CUID,
      pinnedAt: null,
      lastMessageAt: new Date("2026-12-20T08:00:00.000Z"),
    };
    repo.findListPosition.mockResolvedValue(position);
    const { service } = makeService({ repo });
    await service.listThreads("u-talent", {
      limit: 20,
      cursor: encodeCursor({ id: CUID }),
    });
    expect(repo.findListPosition).toHaveBeenCalledWith("TALENT", "t1", CUID);
    expect(repo.listForUser).toHaveBeenLastCalledWith(
      expect.objectContaining({ after: position }),
    );
  });

  it("refuses a pre-B2 cursor naming a thread that is not the caller's", async () => {
    const repo = makeRepo();
    repo.findListPosition.mockResolvedValue(null);
    const { service } = makeService({ repo });
    await expect(
      service.listThreads("u-talent", {
        limit: 20,
        cursor: encodeCursor({ id: CUID }),
      }),
    ).rejects.toThrow(ValidationError);
    expect(repo.listForUser).not.toHaveBeenCalled();
  });

  it("mints the next cursor from the page query's position of the last row served", async () => {
    const repo = makeRepo();
    const rows = listed(
      makeThreadRow({ id: "a" }),
      makeThreadRow({ id: "b" }),
      makeThreadRow({ id: "c" }),
    );
    // The page query saw "b" pinned; the cursor must say so even if the
    // hydrated row reads otherwise.
    const pinnedAt = new Date("2026-12-21T08:00:00.000Z");
    rows[1] = {
      ...rows[1],
      position: { ...rows[1].position, id: CUID, pinnedAt },
    };
    repo.listForUser.mockResolvedValue(rows);
    const { service } = makeService({ repo });
    const result = await service.listThreads("u-talent", { limit: 2 });
    expect(decodeThreadListCursor(result.nextCursor ?? undefined)).toEqual({
      kind: "POSITION",
      position: {
        id: CUID,
        pinnedAt,
        lastMessageAt: rows[1].position.lastMessageAt,
      },
    });
  });

  it("projects the caller's own pin on each row", async () => {
    const repo = makeRepo();
    const pin = new Date("2026-12-21T08:00:00.000Z");
    repo.listForUser.mockResolvedValue(
      listed(makeThreadRow({ talentPinnedAt: pin, producerPinnedAt: null })),
    );
    const { service } = makeService({ repo });
    const talent = await service.listThreads("u-talent", { limit: 20 });
    const producer = await service.listThreads("u-prod", { limit: 20 });
    expect(talent.items[0]).toMatchObject({
      pinned: true,
      pinnedAt: pin.toISOString(),
    });
    expect(producer.items[0]).toMatchObject({ pinned: false, pinnedAt: null });
  });
});

describe("MessagingService.sendMessage reply (UX phase B2)", () => {
  function sendSetup() {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(makeThreadRow());
    repo.appendUserMessageInTransaction.mockResolvedValue(makeMessageRow());
    return makeService({ repo });
  }

  it("does not look anything up for a plain message", async () => {
    const { service, repo } = sendSetup();
    await service.sendMessage("u-talent", "th1", { body: "hi" });
    await service.sendMessage("u-talent", "th1", {
      body: "hi",
      replyToMessageId: null,
    });
    expect(repo.findMessageInThread).not.toHaveBeenCalled();
    expect(repo.appendUserMessageInTransaction).toHaveBeenLastCalledWith(
      expect.objectContaining({ replyToId: undefined }),
    );
  });

  it("links a reply to a USER message of the same thread", async () => {
    const { service, repo } = sendSetup();
    repo.findMessageInThread.mockResolvedValue({ id: "m-prev", kind: "USER" });
    await service.sendMessage("u-talent", "th1", {
      body: "yes",
      replyToMessageId: "m-prev",
    });
    expect(repo.findMessageInThread).toHaveBeenCalledWith("th1", "m-prev");
    expect(repo.appendUserMessageInTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ replyToId: "m-prev" }),
    );
  });

  it("refuses an unknown id or another thread's message with NOT_IN_THREAD", async () => {
    const { service, repo } = sendSetup();
    repo.findMessageInThread.mockResolvedValue(null);
    const err = await service
      .sendMessage("u-talent", "th1", { body: "yes", replyToMessageId: "m-x" })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ReplyTargetInvalidError);
    expect(err).toMatchObject({
      status: 400,
      code: "REPLY_TARGET_INVALID",
      params: { reason: "NOT_IN_THREAD" },
    });
    expect(repo.appendUserMessageInTransaction).not.toHaveBeenCalled();
  });

  it("refuses a SYSTEM line with SYSTEM_MESSAGE", async () => {
    const { service, repo } = sendSetup();
    repo.findMessageInThread.mockResolvedValue({ id: "m-sys", kind: "SYSTEM" });
    await expect(
      service.sendMessage("u-talent", "th1", {
        body: "ok",
        replyToMessageId: "m-sys",
      }),
    ).rejects.toMatchObject({ params: { reason: "SYSTEM_MESSAGE" } });
    expect(repo.appendUserMessageInTransaction).not.toHaveBeenCalled();
  });

  it("answers a closed thread before looking at the reply target", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(makeThreadRow({ closedAt: new Date() }));
    const { service } = makeService({ repo });
    await expect(
      service.sendMessage("u-talent", "th1", {
        body: "yes",
        replyToMessageId: "m-prev",
      }),
    ).rejects.toThrow(ThreadClosedError);
    expect(repo.findMessageInThread).not.toHaveBeenCalled();
  });

  it("returns the reply with its quote", async () => {
    const { service, repo } = sendSetup();
    repo.findMessageInThread.mockResolvedValue({ id: "m-prev", kind: "USER" });
    repo.appendUserMessageInTransaction.mockResolvedValue(
      makeMessageRow({
        replyToId: "m-prev",
        replyTo: {
          id: "m-prev",
          kind: "USER",
          body: "Are you free?",
          fromId: "u-prod",
          systemEventType: null,
          systemParams: null,
          from: { role: "PRODUCER" },
        },
      } as Partial<Message>),
    );
    const result = await service.sendMessage("u-talent", "th1", {
      body: "yes",
      replyToMessageId: "m-prev",
    });
    expect(result.message.replyTo).toEqual({
      id: "m-prev",
      kind: "USER",
      fromId: "u-prod",
      fromSide: "PRODUCER",
      excerpt: "Are you free?",
      deleted: false,
    });
  });
});

describe("MessagingService pin / unpin (UX phase B2)", () => {
  it.each(["pin", "unpin"] as const)(
    "%s answers 404 to a non-participant and writes nothing",
    async (verb) => {
      const repo = makeRepo();
      repo.findById.mockResolvedValue(makeThreadRow({ talentId: "t-other" }));
      const { service } = makeService({ repo });
      await expect(service[verb]("u-talent", "th1")).rejects.toThrow(
        NotFoundError,
      );
      expect(repo[verb]).not.toHaveBeenCalled();
    },
  );

  it.each(["pin", "unpin"] as const)(
    "%s answers 404 to a rejected talent",
    async (verb) => {
      const repo = makeRepo();
      repo.findById.mockResolvedValue(
        makeThreadRow({
          application: { id: "a1", status: "REJECTED", role: makeRole() },
        } as Partial<Thread>),
      );
      const { service } = makeService({ repo });
      await expect(service[verb]("u-talent", "th1")).rejects.toThrow(
        NotFoundError,
      );
    },
  );

  it("pins on the caller's side and answers the fresh view", async () => {
    const repo = makeRepo();
    const pin = new Date("2026-12-21T08:00:00.000Z");
    repo.findById
      .mockResolvedValueOnce(makeThreadRow())
      .mockResolvedValueOnce(makeThreadRow({ producerPinnedAt: pin }));
    const { service } = makeService({ repo });
    const view = await service.pin("u-prod", "th1");
    expect(repo.pin).toHaveBeenCalledWith("th1", "PRODUCER");
    expect(view).toMatchObject({ pinned: true, pinnedAt: pin.toISOString() });
  });

  it("unpins on the caller's side", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(makeThreadRow());
    const { service } = makeService({ repo });
    const view = await service.unpin("u-talent", "th1");
    expect(repo.unpin).toHaveBeenCalledWith("th1", "TALENT");
    expect(view).toMatchObject({ pinned: false, pinnedAt: null });
  });
});

describe("MessagingService.markAllRead (UX phase B2)", () => {
  it("marks the caller's side, drops their counts and answers the count", async () => {
    const repo = makeRepo();
    repo.markAllRead.mockResolvedValue(3);
    const { service, cache } = makeService({ repo });
    await expect(service.markAllRead("u-prod")).resolves.toEqual({ count: 3 });
    expect(repo.markAllRead).toHaveBeenCalledWith("PRODUCER", "p1");
    expect(cache.invalidate).toHaveBeenCalledWith(
      "unread:threads:PRODUCER:p1",
      "unread:chats:PRODUCER:p1",
      "unread:badge:u-prod",
      "unread:notif:u-prod",
    );
  });

  it("marks the caller's own chat bell rows read, for every thread", async () => {
    const repo = makeRepo();
    repo.markAllRead.mockResolvedValue(0);
    const { service } = makeService({ repo });
    await service.markAllRead("u-prod");
    expect(repo.markChatNotificationsRead).toHaveBeenCalledTimes(1);
    expect(repo.markChatNotificationsRead).toHaveBeenCalledWith("u-prod", null);
  });

  it("still answers when the bell rows can't be marked", async () => {
    const repo = makeRepo();
    repo.markAllRead.mockResolvedValue(2);
    repo.markChatNotificationsRead.mockRejectedValueOnce(new Error("db down"));
    const { service, cache } = makeService({ repo });
    await expect(service.markAllRead("u-prod")).resolves.toEqual({ count: 2 });
    expect(cache.invalidate).toHaveBeenCalled();
  });

  it("refuses an account with no profile", async () => {
    const { service, repo } = makeService({
      talents: makeTalentRepo(null),
      producers: makeProducerRepo(null),
    });
    await expect(service.markAllRead("u-noone")).rejects.toThrow(
      ForbiddenError,
    );
    expect(repo.markAllRead).not.toHaveBeenCalled();
  });
});

// =============================================================================
// UX phase B6 — a project's team members on its threads (PRODUCER side).
// =============================================================================
describe("MessagingService — project team (UX phase B6)", () => {
  /** u-member (producer p-member) with `permission` on proj1 (p1's). */
  function asMember(permission: "EDITOR" | "REVIEWER" | "VIEWER") {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(makeThreadRow());
    return {
      ...makeService({
        repo,
        producers: makeProducerRepo({ id: "p-member", userId: "u-member" }),
        talents: makeTalentRepo(null),
        members: { "proj1:u-member": permission },
      }),
    };
  }

  it("lets an editor write to the talent; the push names the project's company", async () => {
    const { service, repo, events } = asMember("EDITOR");
    repo.appendUserMessageInTransaction.mockResolvedValueOnce(
      makeMessageRow({ fromId: "u-member", toId: "u-talent" }),
    );

    await service.sendMessage("u-member", "th1", { body: "Hello there" });

    expect(repo.appendUserMessageInTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ fromId: "u-member", toId: "u-talent" }),
    );
    expect(events.emitAsync).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        recipientUserId: "u-talent",
        senderDisplayName: "Mizan Studios",
      }),
    );
  });

  it.each(["REVIEWER", "VIEWER"] as const)(
    "refuses a %s on the thread routes with 403",
    async (permission) => {
      const { service, repo } = asMember(permission);
      await expect(service.getThread("u-member", "th1")).rejects.toMatchObject({
        code: "PROJECT_PERMISSION_DENIED",
        params: { action: "MESSAGE" },
      });
      await expect(
        service.sendMessage("u-member", "th1", { body: "hi" }),
      ).rejects.toMatchObject({ code: "PROJECT_PERMISSION_DENIED" });
      expect(repo.appendUserMessageInTransaction).not.toHaveBeenCalled();
    },
  );

  it("404s a producer who is neither the thread's nor on its project's team", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(makeThreadRow());
    const { service } = makeService({
      repo,
      producers: makeProducerRepo({ id: "p-x", userId: "u-x" }),
      talents: makeTalentRepo(null),
    });
    await expect(service.getThread("u-x", "th1")).rejects.toThrow(
      NotFoundError,
    );
  });

  it("leaves the owner's read state alone and shows a member no unread", async () => {
    const { service, repo } = asMember("EDITOR");
    repo.countUnreadByThread.mockResolvedValue(new Map([["th1", 3]]));

    const view = await service.markRead("u-member", "th1");

    expect(repo.markRead).not.toHaveBeenCalled();
    expect(repo.markChatNotificationsRead).not.toHaveBeenCalled();
    expect(view.unreadCount).toBe(0);
  });

  it("hides the thread (404) from a member whose own producer the talent blocked", async () => {
    const { service, repo } = asMember("EDITOR");
    const thread = makeThreadRow();
    repo.findById.mockResolvedValue({
      ...thread,
      talent: { ...thread.talent, blockedProducers: ["p-member"] },
    });
    await expect(
      service.sendMessage("u-member", "th1", { body: "hi" }),
    ).rejects.toThrow(NotFoundError);
    await expect(service.getThread("u-member", "th1")).rejects.toThrow(
      NotFoundError,
    );
    await expect(
      service.listMessages("u-member", "th1", { limit: 20 }),
    ).rejects.toThrow(NotFoundError);
    expect(repo.appendUserMessageInTransaction).not.toHaveBeenCalled();
  });

  it("closes the thread to a member when the talent blocked the project's producer", async () => {
    const { service, repo } = asMember("EDITOR");
    const thread = makeThreadRow();
    repo.findById.mockResolvedValue({
      ...thread,
      closedAt: new Date(),
      talent: { ...thread.talent, blockedProducers: [thread.producerId] },
    });
    await expect(
      service.sendMessage("u-member", "th1", { body: "hi" }),
    ).rejects.toThrow(ThreadClosedError);
  });
});

// UX phase B2 + B6: the PRODUCER side's pin is the project producer's, like
// its read state; a team member's pin or unpin writes nothing.
describe("MessagingService — a team member and the pin", () => {
  it("writes nothing for a member and shows them no pin", async () => {
    const repo = makeRepo();
    const pin = new Date("2026-12-21T08:00:00.000Z");
    repo.findById.mockResolvedValue(
      makeThreadRow({ producerPinnedAt: pin, talentPinnedAt: null }),
    );
    const { service } = makeService({
      repo,
      producers: makeProducerRepo({ id: "p-member", userId: "u-member" }),
      talents: makeTalentRepo(null),
      members: { "proj1:u-member": "EDITOR" },
    });

    const pinned = await service.pin("u-member", "th1");
    const unpinned = await service.unpin("u-member", "th1");

    expect(repo.pin).not.toHaveBeenCalled();
    expect(repo.unpin).not.toHaveBeenCalled();
    for (const view of [pinned, unpinned]) {
      expect(view).toMatchObject({ pinned: false, pinnedAt: null });
    }
  });
});

describe("ThreadView last sender (bookings and messages phase)", () => {
  const last = (overrides: Partial<Message>) =>
    makeThreadRow({ messages: [makeMessageRow(overrides)] } as Partial<Thread>);

  it("names the talent's side, the producer's side and a team member's side", async () => {
    const repo = makeRepo();
    repo.listForUser.mockResolvedValueOnce(
      listed(
        last({ fromId: "u-talent" }),
        last({ fromId: "u-prod" }),
        last({ fromId: "u-member" }),
      ),
    );
    const { service } = makeService({ repo });
    const result = await service.listThreads("u-prod", { limit: 20 });
    expect(
      result.items.map((t) => [t.lastMessageFromId, t.lastMessageFromSide]),
    ).toEqual([
      ["u-talent", "TALENT"],
      ["u-prod", "PRODUCER"],
      ["u-member", "PRODUCER"],
    ]);
  });

  it("is null for a SYSTEM line, a deleted sender and an empty thread", async () => {
    const repo = makeRepo();
    repo.listForUser.mockResolvedValueOnce(
      listed(
        last({
          kind: "SYSTEM",
          fromId: null,
          systemEventType: "booking.issued",
        }),
        last({ fromId: null }),
        makeThreadRow(),
      ),
    );
    const { service } = makeService({ repo });
    const result = await service.listThreads("u-talent", { limit: 20 });
    for (const t of result.items) {
      expect([t.lastMessageFromId, t.lastMessageFromSide]).toEqual([
        null,
        null,
      ]);
    }
  });
});

// =============================================================================
// Update 5: edit and delete your own message
// =============================================================================

describe("MessagingService.editMessage (Update 5)", () => {
  const MINUTE = 60_000;

  /** The target as repo.findMessageForChange returns it. */
  function target(
    overrides: Partial<{
      kind: "USER" | "SYSTEM";
      fromId: string | null;
      body: string;
      createdAt: Date;
      deletedAt: Date | null;
    }> = {},
  ) {
    return {
      id: "m1",
      kind: "USER" as const,
      fromId: "u-talent",
      body: "hello",
      createdAt: new Date(Date.now() - 2 * MINUTE),
      deletedAt: null,
      ...overrides,
    };
  }

  function setUp(thread: ThreadWithApplicationStatus = makeThreadRow()) {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(thread);
    const made = makeService({ repo });
    return { ...made, repo };
  }

  it("answers 404 for a message that is not in this thread", async () => {
    const { service, repo } = setUp();
    repo.findMessageForChange.mockResolvedValueOnce(null);
    await expect(
      service.editMessage("u-talent", "th1", "m-x", { body: "hi" }),
    ).rejects.toThrow(MessageNotFoundError);
  });

  it("refuses someone else's message and a SYSTEM line (403)", async () => {
    const { service, repo } = setUp();
    repo.findMessageForChange.mockResolvedValueOnce(
      target({ fromId: "u-prod" }),
    );
    await expect(
      service.editMessage("u-talent", "th1", "m1", { body: "hi" }),
    ).rejects.toThrow(MessageNotYoursError);
    repo.findMessageForChange.mockResolvedValueOnce(
      target({ kind: "SYSTEM", fromId: null }),
    );
    await expect(
      service.editMessage("u-talent", "th1", "m1", { body: "hi" }),
    ).rejects.toThrow(MessageNotYoursError);
    expect(repo.editOwnMessage).not.toHaveBeenCalled();
  });

  it("refuses a deleted message (409 MESSAGE_DELETED)", async () => {
    const { service, repo } = setUp();
    repo.findMessageForChange.mockResolvedValueOnce(
      target({ body: "", deletedAt: new Date() }),
    );
    await expect(
      service.editMessage("u-talent", "th1", "m1", { body: "hi" }),
    ).rejects.toThrow(MessageDeletedError);
  });

  it("refuses after 15 minutes, saying when the window closed", async () => {
    const { service, repo } = setUp();
    const createdAt = new Date(Date.now() - 16 * MINUTE);
    repo.findMessageForChange.mockResolvedValueOnce(target({ createdAt }));
    const err = await service
      .editMessage("u-talent", "th1", "m1", { body: "hi" })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MessageEditWindowClosedError);
    expect((err as MessageEditWindowClosedError).params).toEqual({
      editableUntil: new Date(createdAt.getTime() + 15 * MINUTE).toISOString(),
      reason: "EXPIRED",
    });
  });

  it("never lets a moderated message be edited back", async () => {
    const { service, repo } = setUp();
    repo.findMessageForChange.mockResolvedValueOnce(
      target({ body: "[hidden]" }),
    );
    const err = await service
      .editMessage("u-talent", "th1", "m1", { body: "the original" })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MessageEditWindowClosedError);
    expect((err as MessageEditWindowClosedError).params).toMatchObject({
      reason: "MODERATED",
    });
  });

  it("refuses in a closed chat as a send does", async () => {
    const { service, repo } = setUp(makeThreadRow({ closedAt: new Date() }));
    repo.findMessageForChange.mockResolvedValueOnce(target());
    await expect(
      service.editMessage("u-talent", "th1", "m1", { body: "hi" }),
    ).rejects.toThrow(ThreadClosedError);
  });

  it("refuses in a blocked chat: THREAD_BLOCKED to the talent, THREAD_CLOSED to the producer", async () => {
    const blocked = () => blockedThread();
    const talentSide = setUp(blocked());
    talentSide.repo.findMessageForChange.mockResolvedValueOnce(target());
    await expect(
      talentSide.service.editMessage("u-talent", "th1", "m1", { body: "hi" }),
    ).rejects.toThrow(ThreadBlockedError);

    const producerSide = setUp(blocked());
    producerSide.repo.findMessageForChange.mockResolvedValueOnce(
      target({ fromId: "u-prod" }),
    );
    await expect(
      producerSide.service.editMessage("u-prod", "th1", "m1", { body: "hi" }),
    ).rejects.toThrow(ThreadClosedError);
  });

  it("masks contact details and flags, as a send does, inside the window", async () => {
    const { service, repo } = setUp();
    repo.findMessageForChange.mockResolvedValueOnce(target());
    repo.editOwnMessage.mockResolvedValueOnce(
      makeMessageRow({
        body: "Call me at [hidden]",
        flagged: true,
        editedAt: new Date(),
      }),
    );
    const before = Date.now();
    const view = await service.editMessage("u-talent", "th1", "m1", {
      body: "Call me at 01012345678",
    });
    const call = repo.editOwnMessage.mock.calls[0][0];
    expect(call).toMatchObject({
      threadId: "th1",
      messageId: "m1",
      fromId: "u-talent",
      body: "Call me at [hidden]",
      flagged: true,
    });
    // The window is enforced again on the row: sent within the last 15 min.
    expect(call.now.getTime() - call.sentAfter.getTime()).toBe(15 * MINUTE);
    expect(call.now.getTime()).toBeGreaterThanOrEqual(before);
    expect(view).toMatchObject({ body: "Call me at [hidden]", flagged: true });
    expect(view.editedAt).not.toBeNull();
  });

  it("writes nothing for the same text again", async () => {
    const { service, repo } = setUp();
    repo.findMessageForChange.mockResolvedValueOnce(target({ body: "hello" }));
    repo.findMessageView.mockResolvedValueOnce(makeMessageRow());
    const view = await service.editMessage("u-talent", "th1", "m1", {
      body: "hello",
    });
    expect(repo.editOwnMessage).not.toHaveBeenCalled();
    expect(view.body).toBe("hello");
  });

  it("answers MESSAGE_DELETED when a delete won the race", async () => {
    const { service, repo } = setUp();
    repo.findMessageForChange
      .mockResolvedValueOnce(target())
      .mockResolvedValueOnce(target({ body: "", deletedAt: new Date() }));
    repo.editOwnMessage.mockResolvedValueOnce(null);
    await expect(
      service.editMessage("u-talent", "th1", "m1", { body: "changed" }),
    ).rejects.toThrow(MessageDeletedError);
  });

  it("sends no push and changes no unread count", async () => {
    const { service, repo, events, cache } = setUp();
    repo.findMessageForChange.mockResolvedValueOnce(target());
    repo.editOwnMessage.mockResolvedValueOnce(
      makeMessageRow({ body: "changed", editedAt: new Date() }),
    );
    await service.editMessage("u-talent", "th1", "m1", { body: "changed" });
    expect(events.emitAsync).not.toHaveBeenCalled();
    expect(cache.invalidate).not.toHaveBeenCalled();
  });
});

describe("MessagingService.deleteMessage (Update 5)", () => {
  function setUp(thread: ThreadWithApplicationStatus = makeThreadRow()) {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(thread);
    const made = makeService({ repo });
    return { ...made, repo };
  }

  const own = {
    id: "m1",
    kind: "USER" as const,
    fromId: "u-talent",
    body: "hello",
    createdAt: new Date("2026-01-01T10:00:00.000Z"),
    deletedAt: null,
  };

  it("deletes the sender's own message, with no time limit, and answers the deleted view in their language", async () => {
    const { service, repo } = setUp();
    repo.findUserLocale.mockResolvedValue("ar");
    repo.findMessageForChange.mockResolvedValueOnce(own);
    repo.findMessageView.mockResolvedValueOnce(
      makeMessageRow({ body: "", deletedAt: new Date() }),
    );
    const view = await service.deleteMessage("u-talent", "th1", "m1");
    expect(repo.deleteOwnMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        threadId: "th1",
        messageId: "m1",
        fromId: "u-talent",
      }),
    );
    expect(view).toMatchObject({
      body: "تم حذف هذه الرسالة",
      flagged: false,
      replyTo: null,
    });
    expect(view.deletedAt).not.toBeNull();
  });

  it("answers a repeat with the same view, writing nothing", async () => {
    const { service, repo } = setUp();
    repo.findMessageForChange.mockResolvedValueOnce({
      ...own,
      body: "",
      deletedAt: new Date(),
    });
    repo.findMessageView.mockResolvedValueOnce(
      makeMessageRow({ body: "", deletedAt: new Date() }),
    );
    const view = await service.deleteMessage("u-talent", "th1", "m1");
    expect(repo.deleteOwnMessage).not.toHaveBeenCalled();
    expect(view.body).toBe("This message was deleted");
  });

  it("refuses someone else's message and a SYSTEM line", async () => {
    const { service, repo } = setUp();
    repo.findMessageForChange.mockResolvedValueOnce({
      ...own,
      fromId: "u-prod",
    });
    await expect(
      service.deleteMessage("u-talent", "th1", "m1"),
    ).rejects.toThrow(MessageNotYoursError);
    repo.findMessageForChange.mockResolvedValueOnce({
      ...own,
      kind: "SYSTEM",
      fromId: null,
    });
    await expect(
      service.deleteMessage("u-talent", "th1", "m1"),
    ).rejects.toThrow(MessageNotYoursError);
    expect(repo.deleteOwnMessage).not.toHaveBeenCalled();
  });

  it("answers 404 for a message that is not in this thread", async () => {
    const { service, repo } = setUp();
    repo.findMessageForChange.mockResolvedValueOnce(null);
    await expect(
      service.deleteMessage("u-talent", "th1", "m1"),
    ).rejects.toThrow(MessageNotFoundError);
  });

  it("works in a closed chat", async () => {
    const { service, repo } = setUp(makeThreadRow({ closedAt: new Date() }));
    repo.findMessageForChange.mockResolvedValueOnce(own);
    repo.findMessageView.mockResolvedValueOnce(
      makeMessageRow({ body: "", deletedAt: new Date() }),
    );
    await expect(
      service.deleteMessage("u-talent", "th1", "m1"),
    ).resolves.toMatchObject({ body: "This message was deleted" });
  });

  it("works in a blocked chat, on both sides", async () => {
    const talentSide = setUp(blockedThread());
    talentSide.repo.findMessageForChange.mockResolvedValueOnce(own);
    talentSide.repo.findMessageView.mockResolvedValueOnce(
      makeMessageRow({ body: "", deletedAt: new Date() }),
    );
    await expect(
      talentSide.service.deleteMessage("u-talent", "th1", "m1"),
    ).resolves.toMatchObject({ body: "This message was deleted" });

    const producerSide = setUp(blockedThread());
    producerSide.repo.findMessageForChange.mockResolvedValueOnce({
      ...own,
      fromId: "u-prod",
    });
    producerSide.repo.findMessageView.mockResolvedValueOnce(
      makeMessageRow({ fromId: "u-prod", body: "", deletedAt: new Date() }),
    );
    await expect(
      producerSide.service.deleteMessage("u-prod", "th1", "m1"),
    ).resolves.toMatchObject({ body: "This message was deleted" });
    expect(producerSide.repo.deleteOwnMessage).toHaveBeenCalledWith(
      expect.objectContaining({ fromId: "u-prod" }),
    );
  });
});

describe("MessagingService.listMessages changedSince (Update 5)", () => {
  it("passes the time to the repository, and lists as before without it", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(makeThreadRow());
    repo.listMessages.mockResolvedValue([]);
    const { service } = makeService({ repo });
    await service.listMessages("u-talent", "th1", {
      limit: 50,
      changedSince: "2026-12-30T10:00:00.000Z",
    });
    expect(repo.listMessages).toHaveBeenLastCalledWith(
      expect.objectContaining({
        changedSince: new Date("2026-12-30T10:00:00.000Z"),
      }),
    );
    await service.listMessages("u-talent", "th1", { limit: 50 });
    expect(repo.listMessages).toHaveBeenLastCalledWith(
      expect.objectContaining({ changedSince: undefined }),
    );
  });
});
