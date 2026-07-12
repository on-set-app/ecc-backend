-- Phase 1 of Credits/Productions refactor.
-- Indexes support the public profile panel queries:
--   - GET /v1/public/talents/:id          (credits panel: listCreditsForTalent)
--   - GET /v1/public/talents/:id/credits  (paginated drilldown, same query)
--   - GET /v1/public/producers/:id        (productions panel: aggregate per project)
-- Both queries filter by (subjectId, status='COMPLETED') and sort by completedAt DESC.

-- CreateIndex
CREATE INDEX "Booking_talentId_status_completedAt_idx" ON "Booking"("talentId", "status", "completedAt");

-- CreateIndex
CREATE INDEX "Booking_producerId_status_completedAt_idx" ON "Booking"("producerId", "status", "completedAt");
