import {
  Injectable,
  Logger,
  Optional,
  ConflictException,
} from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import {
  type Prisma,
  type ProducerProfile,
  type Verification,
  type VerificationStatus as PrismaStatus,
} from "@prisma/client";
import { ulid } from "ulid";

import {
  ErrorCodes,
  Events,
  isVerificationPersonalIdKind,
  isVerificationTalentKind,
  producerKindsFor,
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
import { NotFoundError, ValidationError } from "../../common/errors/app-error";
import {
  VerificationDiditRefusalError,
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

import { ProducerVerificationService } from "./producer-verification.service";
import { lockVerificationsOf, VERIFICATION_LOCK_TX } from "./verification-lock";
import {
  toAdminVerificationView,
  toReviewerVerificationView,
  toVerificationView,
} from "./verification.mapper";
import { VerificationRepository } from "./verification.repository";
import { emitSettled } from "../../common/events/emit-settled";
import { followGuardianVerificationInTx } from "../guardian/guardian-consent";
import {
  announceSeatEarned,
  qualifyReferralInTx,
} from "../referral/referral-qualification";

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
//      documents; producers file the documents their entityType allows
//      (round 4 set 2; owner decision 2026-12-17: a company needs its
//      representative's national ID, and may add its registry, tax card and
//      the other optional documents; an individual producer needs its
//      national ID, and may add a passport).
//   3. An identity document never acquires a public URL. `createPresignedPut`
//      hands back a `publicUrl` field and nothing in the type system stops
//      it being forwarded — so it is destructured away at the call site,
//      deliberately and visibly.
// =============================================================================

/**
 * Rows per sweep tick. Bounded because an unbounded query plus sequential
 * deletes would let a backlog turn one tick into an unbounded run. The job is hourly, so a backlog drains quickly and
 * nothing is lost — untouched rows are simply picked up next hour.
 */
export const VERIFICATION_RETENTION_BATCH_LIMIT = 200;

/** Who a verification row is for: it decides what an approval changes. */
export type VerificationFiler = "TALENT" | "PRODUCER";

type ResolvedFiler =
  | { readonly as: "TALENT" }
  | { readonly as: "PRODUCER"; readonly profile: ProducerProfile };

const USE_CAMERA_INSTEAD =
  "Use camera identity verification instead of uploading ID photos.";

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
    private readonly producerVerification: ProducerVerificationService,
    @Optional() private readonly config?: AppConfigService,
  ) {}

  private diditEnabled(): boolean {
    return Boolean(
      this.config?.didit.environment &&
      this.config.didit.environment !== "disabled",
    );
  }

  /**
   * Round 4 set 2: only a live Didit check can stand behind a producer's
   * approval, so an individual producer uses the camera only while Didit is
   * live, and uploads its ID otherwise (IdentityConfigView.producerIdMethod).
   */
  private diditLive(): boolean {
    return this.config?.didit.environment === "live";
  }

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
    if (this.diditEnabled()) {
      // Talents only: a producer still uploads its company documents (and a
      // company its representative's ID) here even while Didit is on.
      const talent = await this.prisma.talentProfile.findUnique({
        where: { userId },
      });
      if (talent) throw new ConflictException(USE_CAMERA_INSTEAD);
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
   * Submit a new verification request.
   *
   * Duplicates: a talent may have one PENDING request at a time. A producer
   * files several documents at once (round 4 set 2), so it may have one
   * PENDING request per kind — and may not re-file its required ID while it
   * is already approved until renewal opens; optional documents can be
   * re-filed whenever none is pending (see
   * ProducerVerificationService.assertMayFileInTx).
   *
   * Everything runs under the user's advisory lock, so parallel submits are
   * checked one after another; the partial unique index on (userId, kind)
   * WHERE status = 'PENDING' is the backstop.
   */
  async create(
    userId: string,
    input: CreateVerificationInput,
  ): Promise<VerificationView> {
    // Prefix ownership. The DTO guarantees a key is present for document
    // kinds; only here do we know it must be the CALLER's key — without this
    // check a user could submit someone else's uploaded document as their
    // own and inherit their verification.
    const prefix = `${VERIFICATION_DOC_KEY_PREFIX}/${userId}/`;
    const keyMismatch = [input.documentKey, input.backKey].some(
      (key) => key !== undefined && !key.startsWith(prefix),
    );
    const now = new Date();

    let created: Verification;
    try {
      created = await this.prisma.$transaction(async (tx) => {
        await lockVerificationsOf(tx, userId);
        const filer = await this.resolveFiler(tx, userId, input.kind);

        // While Didit is on, a talent's identity document is a camera check,
        // not an upload. An individual producer's is only while Didit is
        // live: a sandbox check cannot verify a producer.
        const cameraOnly =
          filer.as === "PRODUCER" ? this.diditLive() : this.diditEnabled();
        if (isVerificationTalentKind(input.kind) && cameraOnly) {
          throw new ConflictException(USE_CAMERA_INSTEAD);
        }

        if (filer.as === "PRODUCER") {
          if (input.kind === "NATIONAL_ID" && !input.backKey) {
            throw new ValidationError(
              "Validation failed",
              "A producer's NATIONAL_ID needs both sides (documentKey and backKey).",
            );
          }
          await this.producerVerification.assertMayFileInTx(
            tx,
            userId,
            filer.profile,
            input.kind,
            now,
          );
        } else if (await this.repo.findPendingForUser(userId, tx)) {
          throw this.pendingExists();
        }

        if (keyMismatch) {
          throw new VerificationDocumentMismatchError(
            "Document key mismatch",
            "Submitted document does not belong to this user.",
          );
        }
        await this.assertUploadsUnused(tx, userId, input);

        return this.repo.create(
          {
            user: { connect: { id: userId } },
            kind: input.kind,
            documentUrl: input.documentUrl ?? null,
            documentKey: input.documentKey ?? null,
            backKey: input.backKey ?? null,
            taxIdNumber: input.taxIdNumber ?? null,
            note: input.note ?? null,
          },
          tx,
        );
      }, VERIFICATION_LOCK_TX);
    } catch (err) {
      // QA 2026-11-02: the backstop for parallel submits. The partial unique
      // index (userId, kind) WHERE status = 'PENDING' admits one.
      if (isUniqueViolation(err)) throw this.pendingExists();
      throw err;
    }
    return toVerificationView(created);
  }

  /**
   * One upload, one row (round 4 set 2): a scan already on another
   * verification row — the same tax card sent again as the commercial
   * registry, an approved ID re-filed as is — is refused, as is one upload
   * sent as both sides. The keys are already known to be the caller's, so
   * only the caller's rows can hold them. Rows whose document retention has
   * destroyed no longer carry a key; their bytes are gone anyway.
   */
  private async assertUploadsUnused(
    tx: Prisma.TransactionClient,
    userId: string,
    input: CreateVerificationInput,
  ): Promise<void> {
    const keys = [input.documentKey, input.backKey].filter(
      (key): key is string => key !== undefined,
    );
    if (keys.length === 0) return;
    if (new Set(keys).size !== keys.length) {
      throw new ValidationError(
        "Validation failed",
        "The front and back of a document must be two different uploads.",
      );
    }
    const used = await tx.verification.findFirst({
      where: {
        userId,
        OR: [{ documentKey: { in: keys } }, { backKey: { in: keys } }],
      },
      select: { id: true },
    });
    if (used) {
      throw new ValidationError(
        "Validation failed",
        "This upload is already attached to another verification. Upload the document again.",
      );
    }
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
    const [reviewers, producerCases] = await Promise.all([
      this.repo.reviewers(
        rows.flatMap((r) => (r.reviewedBy ? [r.reviewedBy] : [])),
      ),
      // Round 4 set 2: each producer row carries the whole case's state, so
      // the reviewer sees what is still missing.
      this.producerVerification.factsForUsers(
        rows.flatMap((r) => (r.user.producerProfile ? [r.user.id] : [])),
      ),
    ]);
    return rows.map((row) =>
      toAdminVerificationView(row, reviewers, producerCases),
    );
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
   * Side effects depend on who filed it. A talent's identity document stamps
   * `talentProfile.idVerifiedAt`, which is what fills slot 4 of the trust
   * ladder and puts the applicant at the top of a trust-sorted list. A
   * producer's document is one part of the business verification (round 4
   * set 2): the badge is granted — or renewed for another 12 months — only
   * once every required document has a fresh approval (since 2026-12-17 the
   * national ID alone: a company's REPRESENTATIVE_ID, an individual's
   * NATIONAL_ID); see ProducerVerificationService. Both land in the same transaction as the
   * status change so a half-applied approval cannot exist.
   */
  async approve(
    verificationId: string,
    adminUserId: string,
    input: ApproveVerificationInput = {},
  ): Promise<VerificationView> {
    const found = await this.findOrThrow(verificationId);
    // A personal ID's number is personal data, and referenceNumber is what
    // the public producer trust card shows. Refused rather than dropped, so
    // the reviewer knows it was not recorded.
    if (
      input.referenceNumber !== undefined &&
      isVerificationPersonalIdKind(found.kind as VerificationKind)
    ) {
      throw new ValidationError(
        "Validation failed",
        `${found.kind} is a personal ID: do not enter its number as a reference number.`,
      );
    }
    const filedAs = await this.filedAsOf(found);
    await this.assertManualDecision(this.prisma, found, filedAs, "approve");
    const v = this.expectPending(found);
    const now = new Date();

    const { updated, incomplete, renewal, seatEarned } =
      await this.prisma.$transaction(
        async (tx) => {
          await lockVerificationsOf(tx, v.userId);
          // Again under the lock: a Didit update may have landed since.
          await this.assertManualDecision(tx, found, filedAs, "approve");
          // QA 2026-11-02: status-guarded, so parallel approve/reject calls
          // have exactly one winner; the rest 409 and run no side effects.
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

          if (filedAs === "TALENT") {
            // updateMany, not update: a user without a talent profile is a
            // no-op rather than a thrown transaction.
            const stamped = await tx.talentProfile.updateMany({
              where: { userId: v.userId, deletedAt: null },
              data: { idVerifiedAt: now },
            });
            // UX phase B7: a guardian's approved ID approves the consent of
            // the child profile the account holds.
            await followGuardianVerificationInTx(tx, v.userId, "APPROVED");
            // Talent referral program (contract §6): a verified talent
            // qualifies their redemption, in this same transaction.
            const seatEarned =
              stamped.count > 0
                ? await qualifyReferralInTx(tx, v.userId, now)
                : null;
            return {
              updated: next,
              incomplete: false,
              renewal: false,
              seatEarned,
            };
          }

          const { incomplete, renewal } =
            await this.producerVerification.afterApprovalInTx(
              tx,
              v.userId,
              v.kind as VerificationKind,
              now,
            );
          return { updated: next, incomplete, renewal, seatEarned: null };
        },
        // A Didit start or reconcile may hold the user's lock across a call
        // to Didit; the default 5 s would time this decision out behind it.
        VERIFICATION_LOCK_TX,
      );

    await emitSettled(this.events, Events.VerificationApproved, {
      verificationId: updated.id,
      recipientUserId: v.userId,
      kind: v.kind,
      filedAs,
      ...(incomplete ? { incomplete: true } : {}),
      ...(incomplete && renewal ? { renewal: true } : {}),
    });

    await announceSeatEarned(this.events, seatEarned);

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
   *
   * A rejection never takes a producer's badge away: an approval runs until
   * it expires (owner Q5/Q7). It does show in the producer's summary as
   * REJECTED while they are not approved.
   *
   * Under the same per-user lock as approve and the Didit reconcile: an
   * individual producer's Didit row can be rejected while Didit is still
   * deciding it, and the provider's update must find the rejection already
   * committed (it then leaves the row alone) rather than overwrite it.
   */
  async reject(
    verificationId: string,
    adminUserId: string,
    input: RejectVerificationInput,
  ): Promise<VerificationView> {
    const found = await this.findOrThrow(verificationId);
    const filedAs = await this.filedAsOf(found);
    await this.assertManualDecision(this.prisma, found, filedAs, "reject");
    const v = this.expectPending(found);
    const updated = await this.prisma.$transaction(async (tx) => {
      await lockVerificationsOf(tx, v.userId);
      const won = await this.repo.decide(
        verificationId,
        {
          status: "REJECTED",
          reviewedAt: new Date(),
          reviewedBy: adminUserId,
          rejectionReason: input.reason,
        },
        tx,
      );
      if (!won) throw alreadyDecided();
      // UX phase B7: a guardian without an approved ID has no approved
      // consent for the child profile.
      if (filedAs === "TALENT") {
        await followGuardianVerificationInTx(tx, v.userId, "REJECTED", {
          keepIfVerified: true,
        });
      }
      return tx.verification.findUniqueOrThrow({
        where: { id: verificationId },
      });
    }, VERIFICATION_LOCK_TX);

    await emitSettled(this.events, Events.VerificationRejected, {
      verificationId: updated.id,
      recipientUserId: v.userId,
      kind: v.kind,
      reason: input.reason,
      filedAs,
    });

    // Admin-only caller: keep the raw documentUrl (round 4 A3).
    return toReviewerVerificationView(updated);
  }

  /**
   * A Didit session decides a talent's check by itself: its signed result
   * updates the row, so a manual decision would race it. An individual
   * producer's Didit check is evidence for the reviewer instead (round 4
   * set 2): it may be approved once a LIVE Didit session has passed it —
   * sandbox decisions never verify anyone, the same rule as the talent
   * badge — and rejected at any time.
   *
   * Follow-up #9: each refusal carries its own code (still 409, same message)
   * so the admin can tell them apart without matching the text.
   */
  private async assertManualDecision(
    db: Prisma.TransactionClient,
    v: Verification,
    filedAs: VerificationFiler,
    action: "approve" | "reject",
  ): Promise<void> {
    const session = await db.diditVerification.findUnique({
      where: { verificationId: v.id },
    });
    if (!session) return;
    if (filedAs === "PRODUCER") {
      if (action === "reject") return;
      if (session.environment !== "live") {
        throw new VerificationDiditRefusalError(
          ErrorCodes.VERIFICATION_DIDIT_SANDBOX,
          "This identity check ran in Didit's sandbox, which cannot verify a producer. Reject it so the producer can upload their ID instead.",
        );
      }
      if (session.providerStatus === "Approved") return;
      throw new VerificationDiditRefusalError(
        ErrorCodes.VERIFICATION_DIDIT_NOT_PASSED,
        "Wait until Didit has passed this identity check before approving it. You can reject it at any time.",
      );
    }
    throw new VerificationDiditRefusalError(
      ErrorCodes.VERIFICATION_DIDIT_DECIDES,
      "Review this verification in Didit. Its signed result updates ON-SET automatically.",
    );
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
   * Who is filing `kind`, or 403 VERIFICATION_KIND_NOT_ALLOWED. A talent may
   * only file identity kinds. A producer may file what its entityType allows
   * (`producerKindsFor`): a company its representative's ID (required) and
   * its registry, tax card, licence and agency credentials (optional); an
   * individual producer its national ID (required) and a passport
   * (optional) — plus the legacy kinds.
   *
   * Asserted here rather than in the controller because the controller
   * cannot see which profiles the user has — and since Phase 6 widened the
   * endpoints from `@Roles('PRODUCER')` to any authenticated user, this
   * method IS the access control that the decorator used to provide.
   */
  private async resolveFiler(
    db: Prisma.TransactionClient,
    userId: string,
    kind: VerificationKind,
  ): Promise<ResolvedFiler> {
    const talentKind = isVerificationTalentKind(kind);
    if (talentKind) {
      const talent = await db.talentProfile.findFirst({
        where: { userId, deletedAt: null },
        select: { id: true },
      });
      if (talent) return { as: "TALENT" };
    }
    const producer = await db.producerProfile.findFirst({
      where: { userId, deletedAt: null },
    });
    if (producer) {
      if (producerKindsFor(producer.entityType).includes(kind)) {
        return { as: "PRODUCER", profile: producer };
      }
      throw new VerificationKindNotAllowedError(
        "Verification kind not allowed",
        producer.entityType === "COMPANY"
          ? `${kind} is for individual producers. A company verifies its representative with REPRESENTATIVE_ID.`
          : `${kind} is for company accounts. An individual producer verifies with NATIONAL_ID.`,
      );
    }
    throw new VerificationKindNotAllowedError(
      "Verification kind not allowed",
      talentKind
        ? `${kind} may only be filed by a talent or an individual producer.`
        : `${kind} may only be filed by a producer.`,
    );
  }

  /**
   * Who a stored row was filed by. Only an identity kind can be either: it
   * is a producer's when the user has a producer profile and no talent one.
   */
  private async filedAsOf(v: Verification): Promise<VerificationFiler> {
    if (!isVerificationTalentKind(v.kind as VerificationKind)) {
      return "PRODUCER";
    }
    const [talent, producer] = await Promise.all([
      this.prisma.talentProfile.findFirst({
        where: { userId: v.userId, deletedAt: null },
        select: { id: true },
      }),
      this.prisma.producerProfile.findFirst({
        where: { userId: v.userId, deletedAt: null },
        select: { id: true },
      }),
    ]);
    return producer && !talent ? "PRODUCER" : "TALENT";
  }

  private pendingExists(): VerificationPendingExistsError {
    return new VerificationPendingExistsError(
      "A verification request is already pending review",
    );
  }

  private async findOrThrow(id: string): Promise<Verification> {
    const v = await this.repo.findById(id);
    if (!v) throw new NotFoundError("Verification not found");
    return v;
  }

  private expectPending(v: Verification): Verification {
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
