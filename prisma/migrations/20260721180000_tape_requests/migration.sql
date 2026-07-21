-- Sprint 11: self-tape (audition tape) requests
ALTER TYPE "NotificationType" ADD VALUE 'TAPE_REQUESTED';
ALTER TYPE "NotificationType" ADD VALUE 'TAPE_SUBMITTED';
ALTER TYPE "NotificationType" ADD VALUE 'TAPE_DECLINED';
ALTER TYPE "NotificationType" ADD VALUE 'TAPE_CANCELLED';

CREATE TYPE "TapeRequestStatus" AS ENUM ('REQUESTED', 'SUBMITTED', 'DECLINED', 'CANCELLED');

CREATE TABLE "TapeRequest" (
    "id" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "talentId" TEXT NOT NULL,
    "producerId" TEXT NOT NULL,
    "instructions" TEXT NOT NULL,
    "sides" TEXT,
    "dueAt" TIMESTAMP(3),
    "status" "TapeRequestStatus" NOT NULL DEFAULT 'REQUESTED',
    "videoUrl" TEXT,
    "thumbUrl" TEXT,
    "durationMs" INTEGER,
    "declineReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "submittedAt" TIMESTAMP(3),
    "declinedAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),

    CONSTRAINT "TapeRequest_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "TapeRequest_applicationId_status_idx" ON "TapeRequest"("applicationId", "status");
CREATE INDEX "TapeRequest_talentId_status_createdAt_idx" ON "TapeRequest"("talentId", "status", "createdAt");
CREATE INDEX "TapeRequest_producerId_createdAt_idx" ON "TapeRequest"("producerId", "createdAt");

ALTER TABLE "TapeRequest" ADD CONSTRAINT "TapeRequest_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "Application"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TapeRequest" ADD CONSTRAINT "TapeRequest_talentId_fkey" FOREIGN KEY ("talentId") REFERENCES "TalentProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TapeRequest" ADD CONSTRAINT "TapeRequest_producerId_fkey" FOREIGN KEY ("producerId") REFERENCES "ProducerProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;
