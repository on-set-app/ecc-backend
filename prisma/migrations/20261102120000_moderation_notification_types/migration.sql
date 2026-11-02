-- QA 2026-11-02 (moderation slice): moderation-outcome notification types.
-- The lifecycle slice adds the same values; IF NOT EXISTS keeps this harmless
-- if both land, and this whole migration can be dropped at merge in favour of
-- theirs.
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PROJECT_APPROVED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PROJECT_REJECTED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'MODERATION_WARNING';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'CONTENT_HIDDEN';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'CONTENT_RESTORED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'REPORT_RESOLVED';
