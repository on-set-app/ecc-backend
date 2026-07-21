-- Discovery feed: open roles ordered by recency. A backward scan of this
-- composite serves `closedAt IS NULL ORDER BY createdAt DESC, id DESC`.
CREATE INDEX "Role_closedAt_createdAt_id_idx" ON "Role"("closedAt", "createdAt", "id");

-- Producer talent search filters `categories @> ARRAY[...]` (Prisma `has`);
-- array containment requires GIN — B-tree cannot serve it.
CREATE INDEX "TalentProfile_categories_idx" ON "TalentProfile" USING GIN ("categories");
