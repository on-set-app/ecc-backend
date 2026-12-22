import { createHmac, timingSafeEqual } from "node:crypto";
import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import type {
  Prisma,
  ProducerProfile,
  VerificationStatus,
} from "@prisma/client";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { z } from "zod";
import { AppConfigService } from "../../config/config.service";
import { PrismaService } from "../../infra/prisma/prisma.service";
import type { IdentityConfigView, IdentitySessionView } from "@shared";
import { followGuardianVerificationInTx } from "../guardian/guardian-consent";
import {
  announceSeatEarned,
  qualifyReferralInTx,
} from "../referral/referral-qualification";
import { DiditClient, DiditStatus } from "./didit.client";
import { ProducerVerificationService } from "./producer-verification.service";
import { lockVerificationsOf, VERIFICATION_LOCK_TX } from "./verification-lock";
import { toVerificationView } from "./verification.mapper";

const Envelope = z.object({
  event_id: z.string(),
  webhook_type: z.string(),
  session_id: z.string().uuid(),
  application_id: z.string().uuid(),
  environment: z.enum(["sandbox", "live"]),
  vendor_data: z.string().nullable(),
  timestamp: z.number().int(),
});

/** An individual producer while Didit is not live (round 4 set 2). */
export const USE_UPLOAD_INSTEAD =
  "Upload photos of your ID instead of using camera identity verification.";

export function verifyDiditSignature(
  raw: Buffer | undefined,
  signature: string | undefined,
  timestamp: string | undefined,
  secret: string,
  now = Date.now(),
): void {
  if (
    !raw ||
    !signature ||
    !/^[a-f0-9]{64}$/i.test(signature) ||
    !timestamp ||
    !/^\d+$/.test(timestamp) ||
    Math.abs(now / 1000 - Number(timestamp)) > 300
  ) {
    throw new UnauthorizedException("Invalid webhook signature");
  }
  const expected = createHmac("sha256", secret).update(raw).digest();
  if (!timingSafeEqual(expected, Buffer.from(signature, "hex")))
    throw new UnauthorizedException("Invalid webhook signature");
  // X-Timestamp alone is unsigned: bind freshness to the authenticated payload too.
  let signedTimestamp: unknown;
  try {
    signedTimestamp = (
      JSON.parse(raw.toString("utf8")) as { timestamp?: unknown }
    ).timestamp;
  } catch {
    throw new UnauthorizedException("Invalid webhook body");
  }
  if (signedTimestamp !== Number(timestamp))
    throw new UnauthorizedException("Invalid webhook timestamp");
}

export function mapDiditStatus(
  status: z.infer<typeof DiditStatus>,
): VerificationStatus {
  if (status === "Approved") return "APPROVED";
  if (status === "Declined") return "REJECTED";
  if (["Expired", "Abandoned", "Kyc Expired"].includes(status))
    return "EXPIRED";
  return "PENDING";
}

/**
 * Round 4 set 2: an individual producer's Didit check is evidence for the
 * reviewer, not the decision. A pass leaves the row PENDING for an admin
 * (who can approve it once Didit has passed it); a decline rejects it; an
 * abandoned or expired session expires it — the same as for a talent.
 */
export function producerStatusFor(
  status: VerificationStatus,
): VerificationStatus {
  return status === "APPROVED" ? "PENDING" : status;
}

// Didit's documented hosted URL embeds the SDK token. Deriving it also lets
// existing pending sessions resume natively without storing a second secret.
export function diditSessionToken(sessionUrl: string | null): string {
  try {
    const url = new URL(sessionUrl ?? "");
    const match =
      /^\/(?:[a-z]{2}(?:-[A-Za-z]{2})?\/)?session\/([A-Za-z0-9_-]+)\/?$/.exec(
        url.pathname,
      );
    if (
      url.origin === "https://verify.didit.me" &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      match
    )
      return match[1];
  } catch {
    /* Never expose a session credential in an error. */
  }
  throw new ServiceUnavailableException("Identity session is unavailable.");
}

@Injectable()
export class DiditService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly client: DiditClient,
    private readonly producerVerification: ProducerVerificationService,
    private readonly events: EventEmitter2,
  ) {}

  settings(): IdentityConfigView {
    const environment = this.config.didit.environment;
    return {
      enabled: environment !== "disabled",
      environment,
      // Round 4 set 2: a sandbox check can never verify a producer.
      producerIdMethod: environment === "live" ? "DIDIT" : "UPLOAD",
    };
  }

  private enabled() {
    const c = this.config.didit;
    if (
      c.environment === "disabled" ||
      !c.apiKey ||
      !c.workflowId ||
      !c.webhookSecret ||
      !c.applicationId
    )
      throw new ServiceUnavailableException(
        "Camera identity verification is not configured.",
      );
    return { ...c, environment: c.environment, workflowId: c.workflowId };
  }

  async start(
    userId: string,
    language: "en" | "ar",
  ): Promise<IdentitySessionView> {
    const config = this.enabled();
    return this.prisma.$transaction(async (tx) => {
      await this.lock(tx, userId);
      const talent = await tx.talentProfile.findFirst({
        where: { userId, deletedAt: null },
      });
      // Round 4 set 2: an individual producer verifies its ID here too.
      let producer: ProducerProfile | null = null;
      if (!talent) {
        producer = await tx.producerProfile.findFirst({
          where: { userId, deletedAt: null },
        });
        if (producer?.entityType !== "INDIVIDUAL")
          throw new ForbiddenException(
            "Only talents and individual producers can verify their identity here.",
          );
        // Only a live check can stand behind a producer's approval; in
        // sandbox the producer uploads its ID (config producerIdMethod).
        if (config.environment !== "live")
          throw new ConflictException(USE_UPLOAD_INSTEAD);
      }
      if (talent?.idVerifiedAt && config.environment === "live")
        throw new ConflictException("Your identity is already verified.");
      let pending = await tx.verification.findFirst({
        where: {
          userId,
          status: "PENDING",
          // A producer's other documents in review are not in the way — a
          // passport included: it is optional since 2026-12-17, and this
          // check is the national ID the producer needs.
          ...(producer ? { kind: "NATIONAL_ID" } : {}),
        },
        include: { diditSession: true },
      });
      if (producer) {
        // An uploaded ID already in front of a reviewer stays there.
        if (pending && !pending.diditSession)
          throw new ConflictException("Your ID document is already in review.");
        if (!pending)
          await this.producerVerification.assertMayFileInTx(
            tx,
            userId,
            producer,
            "NATIONAL_ID",
          );
      } else if (pending && !pending.diditSession) {
        if (!["NATIONAL_ID", "PASSPORT"].includes(pending.kind))
          throw new ConflictException(
            "You already have a verification in review.",
          );
        // Replace legacy talent uploads; the existing retention sweep removes their files.
        await tx.verification.update({
          where: { id: pending.id },
          data: { status: "EXPIRED", reviewedAt: new Date() },
        });
        pending = null;
      }
      if (
        pending?.diditSession &&
        (pending.diditSession.environment !== config.environment ||
          pending.diditSession.workflowId !== config.workflowId)
      ) {
        throw new ConflictException(
          "An identity check from another environment is still pending.",
        );
      }
      if (!pending) {
        pending = await tx.verification.create({
          data: {
            userId,
            kind: "NATIONAL_ID",
            diditSession: {
              create: {
                environment: config.environment,
                workflowId: config.workflowId,
                language,
              },
            },
          },
          include: { diditSession: true },
        });
      }
      let session = pending.diditSession!;
      if (!session.sessionId) {
        const result = await this.client.create(
          userId,
          session.language,
          pending.id,
        );
        if (
          result.vendor_data !== userId ||
          result.workflow_id !== config.workflowId
        )
          throw new ServiceUnavailableException("Identity session mismatch.");
        session = await tx.diditVerification.update({
          where: { id: session.id },
          data: {
            sessionId: result.session_id,
            sessionUrl: result.url,
            linkExpiresAt: new Date(result.expires_at),
            providerStatus: result.status,
          },
        });
      }
      return {
        verificationId: pending.id,
        url: session.sessionUrl,
        sessionToken: diditSessionToken(session.sessionUrl),
        environment: config.environment,
        providerStatus: session.providerStatus,
      };
    }, VERIFICATION_LOCK_TX);
  }

  async refresh(userId: string, verificationId: string) {
    this.enabled();
    const row = await this.prisma.diditVerification.findFirst({
      where: { verificationId, verification: { userId } },
    });
    if (!row?.sessionId)
      throw new NotFoundException("Identity verification not found.");
    await this.reconcile(row.sessionId, userId);
    const v = await this.prisma.verification.findUniqueOrThrow({
      where: { id: verificationId },
      include: { diditSession: true },
    });
    return toVerificationView(v);
  }

  async webhook(
    raw: Buffer | undefined,
    signature?: string,
    timestamp?: string,
  ) {
    const config = this.enabled();
    verifyDiditSignature(raw, signature, timestamp, config.webhookSecret!);
    const parsed = Envelope.safeParse(JSON.parse(raw!.toString("utf8")));
    if (!parsed.success)
      throw new UnauthorizedException("Invalid webhook envelope");
    const event = parsed.data;
    if (
      event.environment !== config.environment ||
      event.application_id !== config.applicationId
    )
      throw new UnauthorizedException("Webhook environment mismatch");
    if (!["status.updated", "data.updated"].includes(event.webhook_type))
      return;
    if (!event.vendor_data) return; // unrelated console-created sandbox sessions
    await this.reconcile(event.session_id, event.vendor_data);
  }

  private async reconcile(sessionId: string, userId: string): Promise<void> {
    const config = this.enabled();
    const seatEarned = await this.prisma.$transaction(async (tx) => {
      // Serialize all sessions for this user, including retries and the app's refresh.
      // Fetch authoritative state INSIDE the lock: delayed webhooks cannot rewind a decision.
      await this.lock(tx, userId);
      const session = await tx.diditVerification.findUnique({
        where: { sessionId },
        include: { verification: true },
      });
      if (!session) {
        // A just-created session may beat the creation transaction; retry after it commits.
        if (
          await tx.user.findUnique({
            where: { id: userId },
            select: { id: true },
          })
        )
          throw new ServiceUnavailableException(
            "Identity session is not ready; retry delivery.",
          );
        return null;
      }
      if (
        session.verification.userId !== userId ||
        session.environment !== config.environment ||
        session.workflowId !== config.workflowId
      )
        throw new UnauthorizedException("Identity session mismatch");
      const decision = await this.client.decision(sessionId);
      if (
        decision.session_id !== sessionId ||
        decision.vendor_data !== userId ||
        decision.workflow_id !== session.workflowId
      )
        throw new UnauthorizedException("Identity decision mismatch");
      const status = mapDiditStatus(decision.status);
      const filedByProducer = await this.isProducerFiling(tx, userId);
      // An older session that is reopened must not compete with the user's newer attempt.
      const newer = await tx.verification.findFirst({
        where: {
          userId,
          createdAt: { gt: session.verification.createdAt },
          diditSession: { isNot: null },
        },
      });
      const providerEffective =
        newer && status === "PENDING" ? "EXPIRED" : status;
      let effectiveStatus = providerEffective;
      if (filedByProducer) {
        effectiveStatus = producerStatusFor(providerEffective);
        // A superseded session's late pass must not reopen a second ID
        // check in review next to the newer one.
        if (newer && effectiveStatus === "PENDING") effectiveStatus = "EXPIRED";
      }
      await tx.diditVerification.update({
        where: { id: session.id },
        data: {
          providerStatus: decision.status,
          syncedAt: new Date(),
          // Retain the private link so a provider-requested resubmission can resume.
          ...(decision.session_url ? { sessionUrl: decision.session_url } : {}),
          ...(decision.expires_at
            ? { linkExpiresAt: new Date(decision.expires_at) }
            : {}),
        },
      });
      // A row an admin has decided (an individual producer's; a talent's
      // Didit row cannot be decided by hand) is the admin's: Didit's later
      // updates are recorded on the session but do not rewrite it.
      if (session.verification.reviewedBy) return null;
      const reviewedAt =
        effectiveStatus === "PENDING"
          ? null
          : session.verification.status === effectiveStatus
            ? (session.verification.reviewedAt ?? new Date())
            : new Date();
      // Conditional on no admin decision, not just checked above: the row
      // was read before the provider call, and nothing may turn an admin's
      // decision back into the provider's, even a writer that slipped past
      // the lock.
      const { count } = await tx.verification.updateMany({
        where: { id: session.verificationId, reviewedBy: null },
        data: {
          status: effectiveStatus,
          reviewedBy: null,
          reviewedAt,
          rejectionReason:
            status === "REJECTED"
              ? "The identity check could not be approved. Please try again with a valid document and a clear selfie."
              : null,
        },
      });
      if (count === 0) return null;
      // Sandbox decisions are visible for development but can never mint a real trust badge.
      if (config.environment === "live" && !newer && !filedByProducer) {
        const stamped = await tx.talentProfile.updateMany({
          where: { userId, deletedAt: null },
          data: {
            idVerifiedAt: status === "APPROVED" ? reviewedAt : null,
          },
        });
        // UX phase B7: the child profile's consent follows the guardian's
        // check, like idVerifiedAt just did.
        await followGuardianVerificationInTx(tx, userId, status);
        // Talent referral program (contract §6): a live approval qualifies
        // the talent's redemption in this same transaction.
        if (status === "APPROVED" && reviewedAt && stamped.count > 0) {
          return qualifyReferralInTx(tx, userId, reviewedAt);
        }
      }
      return null;
    }, VERIFICATION_LOCK_TX);
    await announceSeatEarned(this.events, seatEarned);
  }

  /** An individual producer's session (no talent profile, a producer one). */
  private async isProducerFiling(
    tx: Prisma.TransactionClient,
    userId: string,
  ): Promise<boolean> {
    const talent = await tx.talentProfile.findFirst({
      where: { userId, deletedAt: null },
      select: { id: true },
    });
    if (talent) return false;
    const producer = await tx.producerProfile.findFirst({
      where: { userId, deletedAt: null },
      select: { id: true },
    });
    return producer !== null;
  }

  /** The same per-user lock VerificationService takes for uploads. */
  private async lock(
    tx: Prisma.TransactionClient,
    userId: string,
  ): Promise<void> {
    await lockVerificationsOf(tx, userId);
  }
}
