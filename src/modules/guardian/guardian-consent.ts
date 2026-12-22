import type { Prisma, VerificationStatus } from "@prisma/client";

/**
 * UX phase B7: a guardian-managed profile's consent follows its guardian's
 * own ID verification (the talent NATIONAL_ID / PASSPORT check the account
 * holder files, which stamps idVerifiedAt). Called wherever that check
 * decides, in the same transaction. Every other profile is left alone.
 *
 * `keepIfVerified`: a manual rejection of a later attempt does not take back
 * an approval the guardian already holds (idVerifiedAt stays set too).
 */
export async function followGuardianVerificationInTx(
  tx: Prisma.TransactionClient,
  userId: string,
  status: VerificationStatus,
  opts: { readonly keepIfVerified?: boolean } = {},
): Promise<void> {
  await tx.talentProfile.updateMany({
    where: {
      userId,
      deletedAt: null,
      guardianSetupAt: { not: null },
      ...(opts.keepIfVerified && { idVerifiedAt: null }),
    },
    data: { guardianConsentStatus: status },
  });
}
