-- Update 5: a sender can edit their own chat message for 15 minutes and
-- delete it at any time. Additive only: existing messages are unchanged
-- (the new columns start NULL, the new table starts empty).

-- AlterTable
ALTER TABLE "Message" ADD COLUMN     "deletedAt" TIMESTAMP(3),
ADD COLUMN     "deletedBody" TEXT,
ADD COLUMN     "editedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "MessageEdit" (
    "id" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "replacedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MessageEdit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MessageEdit_messageId_replacedAt_idx" ON "MessageEdit"("messageId", "replacedAt");

-- AddForeignKey
ALTER TABLE "MessageEdit" ADD CONSTRAINT "MessageEdit_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "Message"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Row level security on, as for every table in public (see the
-- 20261222200000_supabase_lockdown migration): no policies, so only the
-- owning role (the API's) can read or write it.
ALTER TABLE "MessageEdit" ENABLE ROW LEVEL SECURITY;
