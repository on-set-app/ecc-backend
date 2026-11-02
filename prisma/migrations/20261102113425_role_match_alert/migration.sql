-- CreateTable
CREATE TABLE "RoleMatchAlert" (
    "id" TEXT NOT NULL,
    "roleId" TEXT NOT NULL,
    "talentId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RoleMatchAlert_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RoleMatchAlert_talentId_idx" ON "RoleMatchAlert"("talentId");

-- CreateIndex
CREATE UNIQUE INDEX "RoleMatchAlert_roleId_talentId_key" ON "RoleMatchAlert"("roleId", "talentId");

-- AddForeignKey
ALTER TABLE "RoleMatchAlert" ADD CONSTRAINT "RoleMatchAlert_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "Role"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoleMatchAlert" ADD CONSTRAINT "RoleMatchAlert_talentId_fkey" FOREIGN KEY ("talentId") REFERENCES "TalentProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backfill: every ROLE_MATCHED notification already sent. The old fan-out
-- sent one alert per talent per project (deep-linking one role), so the
-- talent counts as told about every role that project had at that moment.
INSERT INTO "RoleMatchAlert" ("id", "roleId", "talentId", "createdAt")
SELECT
  'rma_' || md5(r."id" || ':' || t."id"),
  r."id",
  t."id",
  MIN(n."createdAt")
FROM "Notification" n
JOIN "TalentProfile" t ON t."userId" = n."userId"
JOIN "Role" linked ON linked."id" = n."subjectId"
JOIN "Role" r ON r."projectId" = linked."projectId" AND r."createdAt" <= n."createdAt"
WHERE n."type" = 'ROLE_MATCHED'
GROUP BY r."id", t."id"
ON CONFLICT ("roleId", "talentId") DO NOTHING;
