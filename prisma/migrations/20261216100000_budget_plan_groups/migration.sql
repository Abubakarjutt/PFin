-- AlterTable
ALTER TABLE "BudgetPlanLine" ADD COLUMN     "groupId" TEXT,
ADD COLUMN     "percent" DECIMAL(7,4);

-- CreateTable
CREATE TABLE "BudgetPlanGroup" (
    "id" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "parentId" TEXT,
    "name" TEXT NOT NULL,
    "percent" DECIMAL(7,4) NOT NULL,
    "payFirst" BOOLEAN NOT NULL DEFAULT false,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "BudgetPlanGroup_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "BudgetPlanGroup_planId_idx" ON "BudgetPlanGroup"("planId");

-- CreateIndex
CREATE INDEX "BudgetPlanGroup_parentId_idx" ON "BudgetPlanGroup"("parentId");

-- CreateIndex
CREATE INDEX "BudgetPlanLine_groupId_idx" ON "BudgetPlanLine"("groupId");

-- AddForeignKey
ALTER TABLE "BudgetPlanLine" ADD CONSTRAINT "BudgetPlanLine_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "BudgetPlanGroup"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BudgetPlanGroup" ADD CONSTRAINT "BudgetPlanGroup_planId_fkey" FOREIGN KEY ("planId") REFERENCES "BudgetPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BudgetPlanGroup" ADD CONSTRAINT "BudgetPlanGroup_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "BudgetPlanGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;

