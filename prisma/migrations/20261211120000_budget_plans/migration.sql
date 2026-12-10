-- CreateEnum
CREATE TYPE "BudgetPlanStatus" AS ENUM ('DRAFT', 'ACTIVE', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "SpendTier" AS ENUM ('ESSENTIAL', 'FLEXIBLE', 'DISCRETIONARY');

-- CreateTable
CREATE TABLE "BudgetPlan" (
    "id" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "periodStart" DATE NOT NULL,
    "expectedDays" INTEGER NOT NULL DEFAULT 30,
    "instructions" TEXT NOT NULL DEFAULT '',
    "expectedIncome" DECIMAL(19,4) NOT NULL,
    "savingsTarget" DECIMAL(19,4) NOT NULL DEFAULT 0,
    "summary" TEXT,
    "status" "BudgetPlanStatus" NOT NULL DEFAULT 'DRAFT',
    "source" TEXT NOT NULL DEFAULT 'AI',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BudgetPlan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BudgetPlanLine" (
    "id" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "limitAmount" DECIMAL(19,4) NOT NULL,
    "tier" "SpendTier" NOT NULL DEFAULT 'FLEXIBLE',
    "rationale" TEXT,
    "maxPerWeek" INTEGER,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "BudgetPlanLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BudgetReview" (
    "id" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "asOf" DATE NOT NULL,
    "payload" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BudgetReview_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "BudgetPlan_organisationId_status_idx" ON "BudgetPlan"("organisationId", "status");

-- CreateIndex
CREATE INDEX "BudgetPlanLine_planId_idx" ON "BudgetPlanLine"("planId");

-- CreateIndex
CREATE INDEX "BudgetReview_organisationId_idx" ON "BudgetReview"("organisationId");

-- CreateIndex
CREATE UNIQUE INDEX "BudgetReview_planId_asOf_key" ON "BudgetReview"("planId", "asOf");

-- AddForeignKey
ALTER TABLE "BudgetPlan" ADD CONSTRAINT "BudgetPlan_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BudgetPlanLine" ADD CONSTRAINT "BudgetPlanLine_planId_fkey" FOREIGN KEY ("planId") REFERENCES "BudgetPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BudgetReview" ADD CONSTRAINT "BudgetReview_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BudgetReview" ADD CONSTRAINT "BudgetReview_planId_fkey" FOREIGN KEY ("planId") REFERENCES "BudgetPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;

