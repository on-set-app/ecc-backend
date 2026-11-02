-- 2026-11-02: talents and producers sign in with email + one-time code.
--
-- Additive: two nullable columns on User, two new tables, and a
-- case-insensitive unique index on User.email. Phone-only rows (and the dev
-- seeds) stay valid; nothing is dropped.

-- -----------------------------------------------------------------------------
-- 1. Verification stamps. phoneVerifiedAt is deliberately NOT backfilled: the
--    phone is now typed in onboarding and never SMS-checked, so the column
--    stays NULL and no surface may claim a verified phone.
-- -----------------------------------------------------------------------------
ALTER TABLE "User" ADD COLUMN     "emailVerifiedAt" TIMESTAMP(3),
ADD COLUMN     "phoneVerifiedAt" TIMESTAMP(3);

-- -----------------------------------------------------------------------------
-- 2. Login codes and request limits (were Redis keys).
-- -----------------------------------------------------------------------------
CREATE TABLE "EmailOtp" (
    "email" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "lastSentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmailOtp_pkey" PRIMARY KEY ("email")
);

CREATE TABLE "AuthRateLimit" (
    "key" TEXT NOT NULL,
    "count" INTEGER NOT NULL,
    "windowStart" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AuthRateLimit_pkey" PRIMARY KEY ("key")
);

CREATE INDEX "EmailOtp_expiresAt_idx" ON "EmailOtp"("expiresAt");

CREATE INDEX "AuthRateLimit_windowStart_idx" ON "AuthRateLimit"("windowStart");

-- -----------------------------------------------------------------------------
-- 3. Case-insensitive email uniqueness.
--    Existing addresses (admins, seeds) are normalised the same way the DTO
--    edge normalises new ones. If two rows differ only by case the index
--    build below fails loudly rather than guessing which account wins.
--    Hand-written: Prisma's schema language cannot express an expression
--    index, so it is intentionally absent from schema.prisma.
-- -----------------------------------------------------------------------------
UPDATE "User"
SET "email" = lower(btrim("email"))
WHERE "email" IS NOT NULL AND "email" <> lower(btrim("email"));

CREATE UNIQUE INDEX "User_email_lower_key" ON "User" (lower("email"));
