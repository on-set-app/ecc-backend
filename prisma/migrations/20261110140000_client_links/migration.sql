-- ON-SET 2 (R-18/R-19): client links and the client's picks.
-- Additive only: one enum value, four new tables, their indexes, and
-- cascading foreign keys (a link dies with its project, role or owner; an
-- entry with its application; picks with their submission or entry).
--
-- No secret is stored: the link signature is an HMAC of the id under a key
-- derived from JWT_ACCESS_SECRET. `pin` is a readable 4-digit speed bump.

-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'CLIENT_PICKS_RECEIVED';

-- CreateTable
CREATE TABLE "ClientLink" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "roleId" TEXT NOT NULL,
    "ownerUserId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "includePhotos" BOOLEAN NOT NULL DEFAULT true,
    "includeTapes" BOOLEAN NOT NULL DEFAULT true,
    "includeNotes" BOOLEAN NOT NULL DEFAULT false,
    "pin" TEXT,
    "pinAttempts" INTEGER NOT NULL DEFAULT 0,
    "pinLockedUntil" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "disabledAt" TIMESTAMP(3),
    "viewCount" INTEGER NOT NULL DEFAULT 0,
    "lastViewedAt" TIMESTAMP(3),
    "latestSubmissionAt" TIMESTAMP(3),
    "picksNotifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClientLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClientLinkEntry" (
    "id" TEXT NOT NULL,
    "linkId" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,

    CONSTRAINT "ClientLinkEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClientLinkSubmission" (
    "id" TEXT NOT NULL,
    "linkId" TEXT NOT NULL,
    "reviewerName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClientLinkSubmission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClientLinkPick" (
    "id" TEXT NOT NULL,
    "submissionId" TEXT NOT NULL,
    "entryId" TEXT NOT NULL,
    "favourite" BOOLEAN NOT NULL,
    "comment" TEXT,

    CONSTRAINT "ClientLinkPick_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ClientLink_projectId_createdAt_idx" ON "ClientLink"("projectId", "createdAt");

-- CreateIndex
CREATE INDEX "ClientLink_ownerUserId_idx" ON "ClientLink"("ownerUserId");

-- CreateIndex
CREATE INDEX "ClientLink_roleId_idx" ON "ClientLink"("roleId");

-- CreateIndex
CREATE INDEX "ClientLinkEntry_applicationId_idx" ON "ClientLinkEntry"("applicationId");

-- CreateIndex
CREATE UNIQUE INDEX "ClientLinkEntry_linkId_applicationId_key" ON "ClientLinkEntry"("linkId", "applicationId");

-- CreateIndex
CREATE UNIQUE INDEX "ClientLinkEntry_linkId_position_key" ON "ClientLinkEntry"("linkId", "position");

-- CreateIndex
CREATE INDEX "ClientLinkSubmission_linkId_createdAt_idx" ON "ClientLinkSubmission"("linkId", "createdAt");

-- CreateIndex
CREATE INDEX "ClientLinkPick_entryId_idx" ON "ClientLinkPick"("entryId");

-- CreateIndex
CREATE UNIQUE INDEX "ClientLinkPick_submissionId_entryId_key" ON "ClientLinkPick"("submissionId", "entryId");

-- AddForeignKey
ALTER TABLE "ClientLink" ADD CONSTRAINT "ClientLink_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientLink" ADD CONSTRAINT "ClientLink_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "Role"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientLink" ADD CONSTRAINT "ClientLink_ownerUserId_fkey" FOREIGN KEY ("ownerUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientLinkEntry" ADD CONSTRAINT "ClientLinkEntry_linkId_fkey" FOREIGN KEY ("linkId") REFERENCES "ClientLink"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientLinkEntry" ADD CONSTRAINT "ClientLinkEntry_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "Application"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientLinkSubmission" ADD CONSTRAINT "ClientLinkSubmission_linkId_fkey" FOREIGN KEY ("linkId") REFERENCES "ClientLink"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientLinkPick" ADD CONSTRAINT "ClientLinkPick_submissionId_fkey" FOREIGN KEY ("submissionId") REFERENCES "ClientLinkSubmission"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientLinkPick" ADD CONSTRAINT "ClientLinkPick_entryId_fkey" FOREIGN KEY ("entryId") REFERENCES "ClientLinkEntry"("id") ON DELETE CASCADE ON UPDATE CASCADE;

