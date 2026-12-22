-- UX phase B8 (2 of 4, see 20261221180000_ux_b8_settings): "Report a
-- concern". ReportSubjectType gains GENERAL, ReportReason gains
-- SUSPICIOUS_CASTING and PRIVACY_CONCERN (appended), subjectId becomes
-- nullable, NULL exactly for GENERAL (the CHECK). The CHECK compares
-- "subjectType"::text: GENERAL is added in this same transaction and Postgres
-- refuses the enum literal before its ADD VALUE commits. Every existing row
-- has a subject and is not GENERAL, so it validates; the previous revision
-- writes a subjectId on every report, so its writes hold it too.

SET lock_timeout = '5s';

-- AlterEnum (appended; nothing below uses the new values)
ALTER TYPE "ReportReason" ADD VALUE 'SUSPICIOUS_CASTING';
ALTER TYPE "ReportReason" ADD VALUE 'PRIVACY_CONCERN';

-- AlterEnum (appended; the CHECK below names GENERAL as text only)
ALTER TYPE "ReportSubjectType" ADD VALUE 'GENERAL';

-- AlterTable
ALTER TABLE "Report" ALTER COLUMN "subjectId" DROP NOT NULL;

-- CHECK: no subject exactly on a GENERAL report
ALTER TABLE "Report"
  ADD CONSTRAINT "Report_subject_general_check"
  CHECK (("subjectType"::text = 'GENERAL') = ("subjectId" IS NULL))
  NOT VALID;
ALTER TABLE "Report" VALIDATE CONSTRAINT "Report_subject_general_check";
