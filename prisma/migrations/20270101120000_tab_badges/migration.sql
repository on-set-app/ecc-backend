-- Update 5 tab counts (GET /v1/me/badges). Two nullable columns, no
-- backfill: NULL means "never opened", so every invitation still waiting and
-- every applicant not yet opened counts until the first seen call.

-- When the talent last opened the invitations list (tab "roles").
ALTER TABLE "TalentProfile" ADD COLUMN "invitationsSeenAt" TIMESTAMP(3);

-- When the producer last cleared the Projects tab count as a whole.
ALTER TABLE "ProducerProfile" ADD COLUMN "applicantsSeenAt" TIMESTAMP(3);
