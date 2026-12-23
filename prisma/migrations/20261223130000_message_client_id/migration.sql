-- Chat send retries: the sender app's own id for a USER message, unique per
-- sender, so a retried POST /v1/threads/:id/messages returns the stored
-- message instead of creating a second one. One nullable column; no existing
-- row changes. NULLs never collide, so every existing row (NULL) fits the
-- unique index.
ALTER TABLE "Message" ADD COLUMN "clientMessageId" TEXT;

CREATE UNIQUE INDEX "Message_fromId_clientMessageId_key" ON "Message"("fromId", "clientMessageId");
