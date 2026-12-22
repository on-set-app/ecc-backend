import type { Prisma, Verification, DiditVerification } from "@prisma/client";
import {
  isVerificationLinkKind,
  type AdminVerificationProfile,
  type AdminVerificationReviewer,
  type AdminVerificationView,
  type ProducerEntityType,
  type ProducerVerificationSummary,
  type UserRole,
  type VerificationKind,
  type VerificationStatus,
  type VerificationView,
} from "@shared";

import { isGuardianManaged } from "../guardian/minor-reach";
import {
  accountGroupOf,
  accountTypeKeyOf,
} from "../producer/producer-account.rules";

export const VERIFICATION_APPLICANT_INCLUDE = {
  diditSession: true,
  user: {
    select: {
      id: true,
      role: true,
      fullName: true,
      phone: true,
      talentProfile: {
        select: {
          id: true,
          displayName: true,
          dob: true,
          // Follow-up #9: a soft-deleted profile is not the filer (filedAsOf).
          deletedAt: true,
          // UX phase B7
          guardianSetupAt: true,
          guardianName: true,
          mediaAssets: {
            where: { kind: "IMAGE", deletedAt: null },
            orderBy: [{ isPrimary: "desc" }, { position: "asc" }],
            take: 1,
            select: { url: true, thumbUrl: true },
          },
        },
      },
      producerProfile: {
        select: {
          id: true,
          companyName: true,
          logoUrl: true,
          entityType: true,
          // Round 4 set 3 (accountGroupOf reads companyType too).
          companyType: true,
          accountGroup: true,
          accountTypeKey: true,
          contactName: true,
          jobTitle: true,
          deletedAt: true,
        },
      },
    },
  },
} satisfies Prisma.VerificationInclude;

export type VerificationWithApplicant = Prisma.VerificationGetPayload<{
  include: typeof VERIFICATION_APPLICANT_INCLUDE;
}>;

export type ReviewerLookup = ReadonlyMap<string, AdminVerificationReviewer>;

/** Round 4 set 2: each producer applicant's whole case, by user id. */
export type ProducerCaseLookup = ReadonlyMap<
  string,
  {
    readonly entityType: ProducerEntityType;
    readonly summary: ProducerVerificationSummary;
  }
>;

/** Admin queue row: the owner view plus who filed it. Still no document key. */
export function toAdminVerificationView(
  v: VerificationWithApplicant,
  reviewers: ReviewerLookup = new Map(),
  producerCases: ProducerCaseLookup = new Map(),
): AdminVerificationView {
  return {
    ...toReviewerVerificationView(v),
    // Follow-up #9: same rule as hasDocument, for the back side.
    hasBackDocument: Boolean(v.backKey) && !v.documentDeletedAt,
    reviewedBy: v.reviewedBy ?? null,
    applicant: {
      userId: v.user.id,
      role: v.user.role as UserRole,
      fullName: v.user.fullName ?? null,
      phone: v.user.phone ?? null,
    },
    profile: profileOf(v, producerCases),
    reviewer: v.reviewedBy
      ? (reviewers.get(v.reviewedBy) ?? {
          userId: v.reviewedBy,
          email: null,
          fullName: null,
        })
      : null,
  };
}

/**
 * Admin surfaces only (/v1/admin/**): the owner view with the stored
 * `documentUrl` restored. Reviewers still need a legacy document-kind row's
 * pasted link to judge it; the owner view nulls it (round 4 A3). Still no
 * document key.
 */
export function toReviewerVerificationView(
  v: Verification & { diditSession?: DiditVerification | null },
): VerificationView {
  return { ...toVerificationView(v), documentUrl: v.documentUrl ?? null };
}

/** Group and type (derived for a row an older revision wrote), contact person. */
function producerAccountOf(
  producer: NonNullable<VerificationWithApplicant["user"]["producerProfile"]>,
): Pick<
  AdminVerificationProfile,
  "accountGroup" | "accountTypeKey" | "contactName" | "jobTitle"
> {
  const accountGroup = accountGroupOf(producer);
  return {
    accountGroup,
    accountTypeKey: accountTypeKeyOf(producer, accountGroup),
    contactName: producer.contactName ?? null,
    jobTitle: producer.jobTitle ?? null,
  };
}

function liveOrNull<T extends { deletedAt: Date | null }>(
  profile: T | null,
): T | null {
  return profile && !profile.deletedAt ? profile : null;
}

function profileOf(
  v: VerificationWithApplicant,
  producerCases: ProducerCaseLookup,
): AdminVerificationProfile | null {
  // Follow-up #9: the admin reads profile.kind as who filed an identity row,
  // so a soft-deleted profile counts as absent here, as it does in the
  // service's filedAsOf. Otherwise the panel and the decide path disagree.
  const talent = liveOrNull(v.user.talentProfile);
  if (talent) {
    const photo = talent.mediaAssets[0];
    return {
      kind: "TALENT",
      id: talent.id,
      displayName: talent.displayName,
      photoUrl: photo ? (photo.thumbUrl ?? photo.url) : null,
      // DOB is a calendar date stored at UTC midnight; formatting it in a
      // browser's zone shifted it to the previous day / "03:00".
      dob: talent.dob.toISOString().slice(0, 10),
      entityType: null,
      verificationSummary: null,
      accountGroup: null,
      accountTypeKey: null,
      contactName: null,
      jobTitle: null,
      ...(isGuardianManaged(talent) && {
        guardianManaged: true as const,
        guardianName: talent.guardianName ?? "",
      }),
    };
  }
  const producer = liveOrNull(v.user.producerProfile);
  if (producer) {
    const producerCase = producerCases.get(v.user.id);
    return {
      kind: "PRODUCER",
      id: producer.id,
      displayName: producer.companyName,
      photoUrl: producer.logoUrl ?? null,
      dob: null,
      entityType: producer.entityType,
      verificationSummary: producerCase?.summary ?? null,
      // Round 4 set 3: who the documents should match.
      ...producerAccountOf(producer),
    };
  }
  return null;
}

/**
 * ⚠️ `documentKey` and `backKey` are absent from VerificationView on purpose
 * and must stay absent. The owner has no use for an object key, and handing
 * one to a client is the first half of building a URL to an identity
 * document. Reviewers read the document through the dedicated admin endpoint,
 * which mints a signed URL that expires.
 */
export function toVerificationView(
  v: Verification & { diditSession?: DiditVerification | null },
): VerificationView {
  return {
    id: v.id,
    provider: v.diditSession ? "DIDIT" : "MANUAL",
    providerEnvironment:
      (v.diditSession?.environment as "sandbox" | "live" | undefined) ?? null,
    providerStatus: v.diditSession?.providerStatus ?? null,
    kind: v.kind as VerificationKind,
    // Round 4 set 1 contract (A3): the owner view must "never expose
    // document keys/URLs". Only LINK kinds (PORTFOLIO_URL, REFERENCE) carry
    // the user's own public page here. A pre-Phase-6 document-kind row's
    // pasted URL may point straight at a licence/registry scan, so the owner
    // gets null; toReviewerVerificationView restores it for admin surfaces.
    documentUrl: isVerificationLinkKind(v.kind as VerificationKind)
      ? (v.documentUrl ?? null)
      : null,
    hasDocument: Boolean(v.documentKey) && !v.documentDeletedAt,
    documentDeletedAt: v.documentDeletedAt
      ? v.documentDeletedAt.toISOString()
      : null,
    note: v.note ?? null,
    status: v.status as VerificationStatus,
    reviewedAt: v.reviewedAt ? v.reviewedAt.toISOString() : null,
    // QA 2026-11-02: never the admin's id on an owner-facing read.
    reviewedBy: null,
    expiresAt: v.expiresAt ? v.expiresAt.toISOString() : null,
    createdAt: v.createdAt.toISOString(),
    // Round 4 contract (A3): null unless REJECTED, whatever is stored. The
    // app shows this text as "why it was rejected"; it must not linger on a
    // check that has since moved on.
    rejectionReason:
      v.status === "REJECTED" ? (v.rejectionReason ?? null) : null,
    referenceNumber: v.referenceNumber ?? null,
    // Round 4 set 2: TAX_ID rows only. The number is the producer's own
    // entry, so the owner sees it; it is kept after the scan is destroyed.
    taxIdNumber: v.kind === "TAX_ID" ? (v.taxIdNumber ?? null) : null,
  };
}
