-- Shares are stored to six decimals so an amount typed into the budget comes back exact.
-- Widening is safe to repeat: a column already NUMERIC(9,6) is left as it is.
ALTER TABLE "BudgetPlanGroup" ALTER COLUMN "percent" TYPE DECIMAL(9,6);
ALTER TABLE "BudgetPlanLine" ALTER COLUMN "percent" TYPE DECIMAL(9,6);
