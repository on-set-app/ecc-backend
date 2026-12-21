-- UX phase B1 (sign-in): 6-digit account codes, the email-verification flag
-- and the sign-up age tick. Additive only. Generated with `prisma migrate diff`.
--
-- * AccountCode: one live code per (account, purpose) for a password reset or
--   an email verification. Only the HMAC of the code is stored.
-- * User.emailVerificationRequired: every existing row gets false, so every
--   account created before this release counts as verified without an
--   invented emailVerifiedAt. Only a password sign-up from now on sets true.
-- * ConsentDoc gains SIGNUP_AGE_CONFIRMATION (no existing row changes).
-- The new column has a constant default (a catalog change, no table rewrite).
-- The lock timeout makes a busy "User" (the column and the foreign key briefly
-- lock it) fail the deploy fast instead of queueing every query behind it.
--
-- To reverse: DROP TABLE "AccountCode"; DROP TYPE "AccountCodePurpose";
-- ALTER TABLE "User" DROP COLUMN "emailVerificationRequired"; the enum value
-- can stay (Postgres cannot drop one; nothing reads it once the code is gone).

SET lock_timeout = '5s';

-- CreateEnum
CREATE TYPE "AccountCodePurpose" AS ENUM ('PASSWORD_RESET', 'EMAIL_VERIFICATION');

-- AlterEnum
ALTER TYPE "ConsentDoc" ADD VALUE 'SIGNUP_AGE_CONFIRMATION';

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "emailVerificationRequired" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "AccountCode" (
    "userId" TEXT NOT NULL,
    "purpose" "AccountCodePurpose" NOT NULL,
    "codeHash" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "lastSentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AccountCode_pkey" PRIMARY KEY ("userId","purpose")
);

-- CreateIndex
CREATE INDEX "AccountCode_expiresAt_idx" ON "AccountCode"("expiresAt");

-- AddForeignKey
ALTER TABLE "AccountCode" ADD CONSTRAINT "AccountCode_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

