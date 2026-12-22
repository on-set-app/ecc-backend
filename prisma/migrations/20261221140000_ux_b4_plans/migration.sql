-- UX phase B4: a plan per account, FREE or PRO, set from the app with no
-- payment (docs/ux-phase/B4-plans.md). Stacked on B5 (stored ticks).
--
-- Additive only:
--   1. AccountPlan (new); User gains plan NOT NULL DEFAULT 'FREE' and a
--      nullable planChangedAt. Every existing account becomes FREE with no
--      change time: the mapping is "no plan" -> FREE. Postgres 11+ adds a
--      column with a constant default without rewriting the table.
--   2. PlanChange (new): one row per change, for audit. A CHECK refuses a
--      row whose from and to are the same plan.
--   3. ConsentContextType gains PLAN_CHANGE (ADD VALUE, appended; nothing
--      below uses it), the context of the plan confirmation tick.
--
-- Reverse: DROP TABLE "PlanChange"; ALTER TABLE "User" DROP COLUMN "plan",
-- DROP COLUMN "planChangedAt"; DROP TYPE "AccountPlan". Postgres cannot drop
-- an enum value; an unused PLAN_CHANGE is harmless.
--
-- The lock timeout makes a busy "User" (the new column and the foreign key
-- briefly lock it) fail the deploy fast instead of queueing every query
-- behind it.

SET lock_timeout = '5s';

-- CreateEnum
CREATE TYPE "AccountPlan" AS ENUM ('FREE', 'PRO');

-- AlterEnum (the new value is not used inside this migration)
ALTER TYPE "ConsentContextType" ADD VALUE 'PLAN_CHANGE';

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "plan" "AccountPlan" NOT NULL DEFAULT 'FREE',
ADD COLUMN     "planChangedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "PlanChange" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "fromPlan" "AccountPlan" NOT NULL,
    "toPlan" "AccountPlan" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PlanChange_pkey" PRIMARY KEY ("id")
);

-- Hand-written (Prisma has no CHECK constraints): a change changes the plan.
ALTER TABLE "PlanChange" ADD CONSTRAINT "PlanChange_changes_plan_check"
  CHECK ("fromPlan" <> "toPlan");

-- CreateIndex
CREATE INDEX "PlanChange_userId_createdAt_idx" ON "PlanChange"("userId", "createdAt");

-- AddForeignKey
ALTER TABLE "PlanChange" ADD CONSTRAINT "PlanChange_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
