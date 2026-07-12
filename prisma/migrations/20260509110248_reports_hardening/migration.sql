-- Reports Phase 1 — schema hardening: enums, FKs, priority, flagged.

-- Drop the loose existing Report (no production data; the model was placeholder).
DROP TABLE IF EXISTS "Report";

CREATE TYPE "ReportSubjectType" AS ENUM ('TALENT_PROFILE','PRODUCER_PROFILE','PROJECT','MESSAGE');
CREATE TYPE "ReportReason" AS ENUM ('SPAM','HARASSMENT','FAKE_PROFILE','OFF_PLATFORM_CONTACT','INAPPROPRIATE_CONTENT','MINOR_SAFETY','OTHER');
CREATE TYPE "ReportStatus" AS ENUM ('OPEN','REVIEWING','RESOLVED','DISMISSED');
CREATE TYPE "ReportPriority" AS ENUM ('NORMAL','HIGH','URGENT');

CREATE TABLE "Report" (
  "id"             TEXT PRIMARY KEY,
  "reporterId"     TEXT NOT NULL,
  "subjectType"    "ReportSubjectType" NOT NULL,
  "subjectId"      TEXT NOT NULL,
  "reason"         "ReportReason" NOT NULL,
  "notes"          TEXT,
  "flagged"        BOOLEAN NOT NULL DEFAULT false,
  "status"         "ReportStatus" NOT NULL DEFAULT 'OPEN',
  "priority"       "ReportPriority" NOT NULL DEFAULT 'NORMAL',
  "resolvedAt"     TIMESTAMP(3),
  "resolvedBy"     TEXT,
  "resolutionNote" TEXT,
  "createdAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Report_reporter_fk" FOREIGN KEY ("reporterId") REFERENCES "User"("id") ON DELETE CASCADE,
  CONSTRAINT "Report_resolver_fk" FOREIGN KEY ("resolvedBy") REFERENCES "User"("id") ON DELETE SET NULL
);

CREATE INDEX "Report_subject_status_idx" ON "Report"("subjectType","subjectId","status");
CREATE INDEX "Report_status_priority_createdAt_idx" ON "Report"("status","priority","createdAt");
CREATE INDEX "Report_reporter_createdAt_idx" ON "Report"("reporterId","createdAt");
