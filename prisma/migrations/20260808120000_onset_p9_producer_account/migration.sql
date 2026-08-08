-- ON-SET Phase 9 (scope E) — the producer account.
--
-- Two columns the profile has always implied and never held: the company
-- mark a talent recognises, and the year the company has been around. Both
-- nullable, both absent on every existing row — a producer who never says is
-- not the same as a producer founded in year zero.
ALTER TABLE "ProducerProfile" ADD COLUMN "logoUrl" TEXT;
ALTER TABLE "ProducerProfile" ADD COLUMN "foundedYear" INTEGER;
