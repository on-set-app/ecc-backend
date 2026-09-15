-- Admin suspension: a suspended account can sign in and read, but cannot write.
ALTER TABLE "User" ADD COLUMN "suspendedAt" TIMESTAMP(3);
ALTER TABLE "User" ADD COLUMN "suspendedBy" TEXT;
ALTER TABLE "User" ADD COLUMN "suspensionReason" TEXT;
CREATE INDEX "User_suspendedAt_idx" ON "User"("suspendedAt");
