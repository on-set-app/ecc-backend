-- =============================================================================
-- UX phase B6: project team (docs/ux-phase/B6-project-team.md).
--   * ProjectMember: a producer account on another producer's project with a
--     permission (EDITOR, REVIEWER, VIEWER). The owner is implicit (the user
--     behind Project.producerId) and never a row.
--   * ProjectInvite: an invite by email, so an address without an account can
--     be invited and join after sign-up.
--   * NotificationType gains PROJECT_TEAM_INVITE and PROJECT_TEAM_JOINED.
-- Additive only: two enums, two tables, cascading foreign keys, two appended
-- notification types. No existing row changes, so there is nothing to map or
-- backfill. Rollback: drop the two tables and the two new enum types (the
-- appended NotificationType values stay, unused, as Postgres cannot drop an
-- enum value without rebuilding the type).
-- DDL generated with `prisma migrate diff`; the partial unique index at the
-- end is hand-written (Prisma cannot express it; schema.prisma says so).
-- =============================================================================

-- CreateEnum
CREATE TYPE "ProjectMemberPermission" AS ENUM ('EDITOR', 'REVIEWER', 'VIEWER');

-- CreateEnum
CREATE TYPE "ProjectInviteStatus" AS ENUM ('PENDING', 'ACCEPTED', 'DECLINED', 'REVOKED', 'EXPIRED');

-- AlterEnum (appended; neither value is used inside this migration)
ALTER TYPE "NotificationType" ADD VALUE 'PROJECT_TEAM_INVITE';
ALTER TYPE "NotificationType" ADD VALUE 'PROJECT_TEAM_JOINED';

-- CreateTable
CREATE TABLE "ProjectMember" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "permission" "ProjectMemberPermission" NOT NULL,
    "invitedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProjectMember_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProjectInvite" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "permission" "ProjectMemberPermission" NOT NULL,
    "status" "ProjectInviteStatus" NOT NULL DEFAULT 'PENDING',
    "invitedByUserId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "sendCount" INTEGER NOT NULL DEFAULT 1,
    "lastSentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "respondedAt" TIMESTAMP(3),
    "acceptedUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProjectInvite_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ProjectMember_userId_idx" ON "ProjectMember"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectMember_projectId_userId_key" ON "ProjectMember"("projectId", "userId");

-- CreateIndex
CREATE INDEX "ProjectInvite_projectId_status_idx" ON "ProjectInvite"("projectId", "status");

-- CreateIndex
CREATE INDEX "ProjectInvite_email_status_idx" ON "ProjectInvite"("email", "status");

-- CreateIndex
CREATE INDEX "ProjectInvite_invitedByUserId_createdAt_idx" ON "ProjectInvite"("invitedByUserId", "createdAt");

-- AddForeignKey
ALTER TABLE "ProjectMember" ADD CONSTRAINT "ProjectMember_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectMember" ADD CONSTRAINT "ProjectMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectInvite" ADD CONSTRAINT "ProjectInvite_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- One PENDING invite per project and email. Two concurrent invites to the
-- same address cannot both be created; once an invite is answered, revoked or
-- marked EXPIRED, a new one may be sent.
CREATE UNIQUE INDEX "ProjectInvite_projectId_email_pending_key"
  ON "ProjectInvite"("projectId", "email")
  WHERE "status" = 'PENDING';
