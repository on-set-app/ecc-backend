import {
  Injectable,
  Logger,
  Optional,
  ConflictException,
} from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import {
  type Verification,
  type VerificationStatus as PrismaStatus,
} from "@prisma/client";
import { ulid } from "ulid";

import {
  Events,
  isVerificationTalentKind,
  VERIFICATION_DOC_KEY_PREFIX,
  VERIFICATION_DOC_TTL_SECONDS,
  type ApproveVerificationInput,
  type CreateVerificationDocUrlInput,
  type CreateVerificationInput,
  type RejectVerificationInput,
  type VerificationDocumentSide,
  type VerificationDocumentView,
  type VerificationDocUrlView,
  type VerificationKind,
  type VerificationStatus,
  type VerificationView,
} from "@shared";

import { AppConfigService } from "../../config/config.service";
import { NotFoundError } from "../../common/errors/app-error";
import {
  VerificationDocumentGoneError,
  VerificationDocumentMismatchError,
  VerificationKindNotAllowedError,
  VerificationNotPendingError,
  VerificationPendingExistsError,
} from "../../common/errors/domain-errors";
import { isUniqueViolation } from "../../common/errors/prisma-errors";
import { PrismaService } from "../../infra/prisma/prisma.service";
import { R2Service } from "../../infra/media/r2.service";

import type { AdminVerificationView } from "@shared";

import {
  toAdminVerificationView,
  toReviewerVerificationView,
  toVerificationView,
} from "./verification.mapper";
import { VerificationRepository } from "./verification.repository";
import { emitSettled } from "../../common/events/emit-settled";

// =============================================================================
// Verification service (ON-SET Phase 6).
// -----------------------------------------------------------------------------
// Two evidence channels that must never mix — see shared/dto/verification.ts
// for the full rationale. This service is the enforcement point for three
// invariants the DTO alone cannot guarantee:
//
//   1. A document key belongs to the caller. The DTO sees a string; only
//      here do we know whose prefix it must sit under.
//   2. A kind matches the caller's account type. Talents file identity
//      documents, producers file licences; neither may file the other's.
//   3. An identity document never acquires a public URL. `createPresignedPut`
//      hands back a `publicUrl` field and nothing in the type system stops
//      it being forwarded — so it is destructured away at the call site,
//      deliberately and visibly.
// =============================================================================

/**
 * Rows per sweep tick. Bounded for the same reason the tape sweep is: an
 * unbounded query plus sequential deletes would let a backlog turn one tick
 * into an unbounded run. The job is hourly, so a backlog drains quickly and
 * nothing is lost — untouched rows are simply picked up next hour.
 */
export const VERIFICATION_RETENTION_BATCH_LIMIT = 200;

const EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "application/pdf": "pdf",
};

@Injectable()
export class VerificationService {
  private readonly logger = new Logger(VerificationService.name);

  constructor(
    private readonly repo: VerificationRepository,
    private readonly prisma: PrismaService,
    private readonly r2: R2Service,
    private readonly events: EventEmitter2,
    @Optional() private readonly config?: AppConfigService,
  ) {}

  /**
   * Presign a PUT into the caller's private identity prefix.
   *
   * Not the media pipeline: identity documents are not MediaAssets, are never
   * public, and belong to a USER rather than a talent profile — producers
   * file them too, and a producer has no talent id to key on.
   */
  async createDocUploadUrl(
    userId: string,
    input: CreateVerificationDocUrlInput,
  ): Promise<VerificationDocUrlView> {
    if (
      this.config?.didit.environment &&
      this.config.didit.environment !== "disabled"
    ) {
      const talent = await this.prisma.talentProfile.findUnique({
        where: { userId },
      });
      if (talent)
        throw new ConflictException(
          "Use camera identity verification instead of uploading ID photos.",
        );
    }
    const ext = EXTENSIONS[input.contentType] ?? "bin";
    const key = `${VERIFICATION_DOC_KEY_PREFIX}/${userId}/${ulid()}.${ext}`;

    const presigned = await this.r2.createPresignedPut({
      key,
      contentType: input.contentType,
      contentLength: input.sizeBytes,
    });

    // `publicUrl` is destructured out and dropped ON PURPOSE. It exists on
    // the R2 return type and forwarding it — even into a field a client
    // ignores — would mint a permanent, unauthenticated link to a national
    // ID. Do not "restore for symmetry" with the media pipeline.
    const { publicUrl: _discarded, ...rest } = presigned;
    void _discarded;

    return {
      key: rest.key,
      uploadUrl: rest.uploadUrl,
      expiresAt: rest.expiresAt.toISOString(),
      headers: rest.headers,
    };
  }

  /**
   * Submit a new verification request. Rejects if the user already has one
   * PENDING — they should wait for the reviewer, not pile up requests.
   */
  async create(
    userId: string,
    input: CreateVerificationInput,
  ): Promise<VerificationView> {
    await this.assertKindAllowed(userId, input.kind);
    if (
      isVerificationTalentKind(input.kind) &&
      this.config?.didit.environment &&
      this.config.didit.environment !== "disabled"
    ) {
      throw new ConflictException(
        "Use camera identity verification instead of uploading ID photos.",
      );
    }

    const existing = await this.repo.findPendingForUser(userId);
    if (existing) {
      throw this.pendingExists();
    }

    // Prefix ownership. The DTO guarantees a key is present for document
    // kinds; only here do we know it must be the CALLER's key — without this
    // check a user could submit someone else's uploaded document as their
    // own and inherit their verification.
    const prefix = `${VERIFICATION_DOC_KEY_PREFIX}/${userId}/`;
    for (const key of [input.documentKey, input.backKey]) {
      if (key && !key.startsWith(prefix)) {
        throw new VerificationDocumentMismatchError(
          "Document key mismatch",
          "Submitted document does not belong to this user.",
        );
      }
    }

    let created: Verification;
    try {
      created = await this.repo.create({
        user: { connect: { id: userId } },
        kind: input.kind,
        documentUrl: input.documentUrl ?? null,
        documentKey: input.documentKey ?? null,
        backKey: input.backKey ?? null,
        note: input.note ?? null,
      });
    } catch (err) {
      // QA 2026-11-02: parallel submits all passed the check above. The
      // partial unique index (userId) WHERE status = 'PENDING' admits one.
      if (isUniqueViolation(err)) throw this.pendingExists();
      throw err;
    }
    return toVerificationView(created);
  }

  /** All of the caller's verification requests, latest-first. */
  async listForUser(userId: string): Promise<VerificationView[]> {
    const rows = await this.repo.listForUser(userId);
    return rows.map(toVerificationView);
  }

  /** Admin-only: list pending requests (or any other status). */
  async listForAdmin(filter: {
    status?: VerificationStatus;
  }): Promise<AdminVerificationView[]> {
    const rows = await this.repo.list({
      status: filter.status as PrismaStatus | undefined,
    });
    const reviewers = await this.repo.reviewers(
      rows.flatMap((r) => (r.reviewedBy ? [r.reviewedBy] : [])),
    );
    return rows.map((row) => toAdminVerificationView(row, reviewers));
  }

  /**
   * Admin-only: mint a short-lived signed URL for one side of a stored
   * document. This is the ONLY path to the bytes, and it exists solely so a
   * reviewer can look at them. The URL expires; it is not a link to share.
   */
  async readDocument(
    verificationId: string,
    side: VerificationDocumentSide,
  ): Promise<VerificationDocumentView> {
    const v = await this.repo.findById(verificationId);
    if (!v) throw new NotFoundError("Verification not found");

    const key = side === "back" ? v.backKey : v.documentKey;
    if (!key) {
      // Either this kind never had a document, or retention destroyed it.
      // 410 for the second case is the honest answer — it existed and we
      // deleted it on purpose. The mapper's `documentDeletedAt` tells the
      // reviewer which of the two happened.
      throw new VerificationDocumentGoneError(
        "Document unavailable",
        v.documentDeletedAt
          ? "The document was deleted after review."
          : "This verification has no stored document.",
      );
    }

    const url = await this.r2.createPresignedGet({
      key,
      ttlSeconds: VERIFICATION_DOC_TTL_SECONDS,
    });
    return {
      url,
      expiresAt: new Date(
        Date.now() + VERIFICATION_DOC_TTL_SECONDS * 1000,
      ).toISOString(),
    };
  }

  /**
   * Admin-only: approve a pending verification.
   *
   * Side effects depend on who filed it. A producer kind flips
   * `producerProfile.verified`; a talent kind stamps
   * `talentProfile.idVerifiedAt`, which is what fills slot 4 of the trust
   * ladder and puts the applicant at the top of a trust-sorted list. Both
   * land in the same transaction as the status change so a half-applied
   * approval cannot exist.
   */
  async approve(
    verificationId: string,
    adminUserId: string,
    input: ApproveVerificationInput = {},
  ): Promise<VerificationView> {
    await this.assertManualDecision(verificationId);
    const v = await this.expectPending(verificationId);
    const now = new Date();

    const updated = await this.prisma.$transaction(async (tx) => {
      // QA 2026-11-02: status-guarded, so parallel approve/reject calls have
      // exactly one winner; the rest 409 and run no side effects.
      const won = await this.repo.decide(
        verificationId,
        {
          status: "APPROVED",
          reviewedAt: now,
          reviewedBy: adminUserId,
          rejectionReason: null,
          referenceNumber: input.referenceNumber ?? null,
        },
        tx,
      );
      if (!won) throw alreadyDecided();
      const next = await tx.verification.findUniqueOrThrow({
        where: { id: verificationId },
      });

      if (isVerificationTalentKind(v.kind as VerificationKind)) {
        // updateMany, not update: a user without a talent profile is a
        // no-op rather than a thrown transaction. The kind assertion at
        // submit already made this the expected shape.
        await tx.talentProfile.updateMany({
          where: { userId: v.userId, deletedAt: null },
          data: { idVerifiedAt: now },
        });
      } else {
        await tx.producerProfile.updateMany({
          where: { userId: v.userId, deletedAt: null },
          data: { verified: true },
        });
      }

      return next;
    });

    await emitSettled(this.events, Events.VerificationApproved, {
      verificationId: updated.id,
      recipientUserId: v.userId,
      kind: v.kind,
    });

    // Admin-only caller: keep the raw documentUrl (round 4 A3).
    return toReviewerVerificationView(updated);
  }

  /**
   * Admin-only: reject a pending verification with a reason.
   *
   * The reason matters more since Phase 6 than it did before: retention
   * destroys the document on decision, so a re-submission is a fresh
   * capture. "Rejected" with a vague reason means the user re-photographs
   * the same document the same wrong way.
   */
  async reject(
    verificationId: string,
    adminUserId: string,
    input: RejectVerificationInput,
  ): Promise<VerificationView> {
    await this.assertManualDecision(verificationId);
    const v = await this.expectPending(verificationId);
    const won = await this.repo.decide(verificationId, {
      status: "REJECTED",
      reviewedAt: new Date(),
      reviewedBy: adminUserId,
      rejectionReason: input.reason,
    });
    if (!won) throw alreadyDecided();
    const updated = await this.prisma.verification.findUniqueOrThrow({
      where: { id: verificationId },
    });

    await emitSettled(this.events, Events.VerificationRejected, {
      verificationId: updated.id,
      recipientUserId: v.userId,
      kind: v.kind,
      reason: input.reason,
    });

    // Admin-only caller: keep the raw documentUrl (round 4 A3).
    return toReviewerVerificationView(updated);
  }

  private async assertManualDecision(verificationId: string): Promise<void> {
    if (
      await this.prisma.diditVerification.findUnique({
        where: { verificationId },
      })
    ) {
      throw new ConflictException(
        "Review this verification in Didit. Its signed result updates ON-SET automatically.",
      );
    }
  }

  /**
   * Retention sweep — destroy the stored document once a decision exists.
   *
   * PDPL 151/2020 minimum-necessary: we keep the verdict (status, kind,
   * reviewer, timestamps) and destroy the identity document. Returns the
   * number of rows whose bytes are genuinely gone.
   *
   * The failure rule is the Phase 5 lesson, restated because it is easy to
   * get backwards: if ANY delete fails, leave the row untouched so the next
   * run retries. Stamping `documentDeletedAt` also nulls the keys — so
   * recording a deletion that did not happen strands the bytes in storage
   * with nothing left pointing at them.
   */
  async sweepDecidedDocuments(
    now: Date = new Date(),
    limit: number = VERIFICATION_RETENTION_BATCH_LIMIT,
  ): Promise<number> {
    const rows = await this.repo.listDecidedWithDocuments(limit);
    let swept = 0;

    for (const row of rows) {
      const keys = [row.documentKey, row.backKey].filter((k): k is string =>
        Boolean(k),
      );

      let allDeleted = true;
      for (const key of keys) {
        try {
          await this.r2.deleteObject(key);
        } catch (error) {
          allDeleted = false;
          this.logger.error(
            `Failed to delete verification document ${key} for ${row.id}`,
            error instanceof Error ? error.stack : String(error),
          );
        }
      }

      if (!allDeleted) continue;

      await this.repo.update(row.id, {
        documentKey: null,
        backKey: null,
        documentDeletedAt: now,
      });
      swept += 1;
    }

    return swept;
  }

  /**
   * A talent may only file identity kinds; a producer may only file licence
   * and portfolio kinds.
   *
   * Asserted here rather than in the controller because the controller
   * cannot see which profiles the user has — and since Phase 6 widened the
   * endpoints from `@Roles('PRODUCER')` to any authenticated user, this
   * method IS the access control that the decorator used to provide.
   */
  private async assertKindAllowed(
    userId: string,
    kind: VerificationKind,
  ): Promise<void> {
    const wantsTalent = isVerificationTalentKind(kind);

    const profile = wantsTalent
      ? await this.prisma.talentProfile.findFirst({
          where: { userId, deletedAt: null },
          select: { id: true },
        })
      : await this.prisma.producerProfile.findFirst({
          where: { userId, deletedAt: null },
          select: { id: true },
        });

    if (!profile) {
      throw new VerificationKindNotAllowedError(
        "Verification kind not allowed",
        wantsTalent
          ? `${kind} may only be filed by a talent.`
          : `${kind} may only be filed by a producer.`,
      );
    }
  }

  private pendingExists(): VerificationPendingExistsError {
    return new VerificationPendingExistsError(
      "A verification request is already pending review",
    );
  }

  private async expectPending(id: string): Promise<Verification> {
    const v = await this.repo.findById(id);
    if (!v) throw new NotFoundError("Verification not found");
    if (v.status !== "PENDING") {
      throw new VerificationNotPendingError(
        `Verification already ${v.status.toLowerCase()}`,
      );
    }
    return v;
  }
}

function alreadyDecided(): VerificationNotPendingError {
  return new VerificationNotPendingError("Verification already decided");
}
