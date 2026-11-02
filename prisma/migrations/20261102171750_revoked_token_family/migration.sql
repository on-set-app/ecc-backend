-- CreateTable
CREATE TABLE "RevokedTokenFamily" (
    "family" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RevokedTokenFamily_pkey" PRIMARY KEY ("family")
);

-- CreateIndex
CREATE INDEX "RevokedTokenFamily_expiresAt_idx" ON "RevokedTokenFamily"("expiresAt");
