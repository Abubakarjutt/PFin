/**
 * EasyFinance module — pure business logic helpers.
 * All functions that touch Prisma accept `db` as a parameter so they can be
 * unit-tested with a mocked client without going through the tRPC middleware.
 */

import type { PrismaClient } from "@prisma/client";

// ─── Shared period helpers ────────────────────────────────────────────────────

export const PERIOD_DAYS: Record<string, number> = {
  WEEKLY: 7,
  MONTHLY: 30,
  QUARTERLY: 91,
  YEARLY: 365,
};

/** Returns the start-of-window Date for a given period, measured back from `now`. */
export function periodFrom(period: string, now: Date): Date {
  const days = PERIOD_DAYS[period] ?? 30;
  return new Date(now.getTime() - days * 86_400_000);
}

// ─── Budget helpers ───────────────────────────────────────────────────────────

/** Clamp utilization to [0, 100]. Rounds down so a budget only reads 100% once it is used up. */
export function calcBudgetUtilization(spent: number, limit: number): number {
  if (limit <= 0) return 0;
  if (spent >= limit) return 100;
  return Math.max(0, Math.floor((spent / limit) * 100));
}

/**
 * How a category/account name is compared when summing spend.
 *  - "exact":    "in this category" — budgets use this so overlapping
 *                categories (e.g. "Food" vs "Food & Dining") don't double-count
 *                when two budgets' spend is added together.
 *  - "contains": substring — watchlists use this ("account names containing…").
 */
export type CategoryMatch = "exact" | "contains";

/**
 * Spending for a category within a period window: business expense lines
 * whose account name matches, plus Personal Finance debits in that category
 * (budgets and watchlists live in the Personal Finance section, so its
 * transactions must count). Shared by both budgets and watchlists.
 */
export async function getSpentForCategory(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: Pick<PrismaClient, "statementTransaction"> | any,
  organisationId: string,
  category: string,
  from: Date,
  now: Date,
  match: CategoryMatch = "contains"
): Promise<number> {
  const personal = await db.statementTransaction.aggregate({
      where: {
        organisationId,
        type: "DEBIT",
        isExcluded: false,
        category: nameFilter(category, match),
        date: { gte: from, lte: now },
      },
      _sum: { amount: true },
  });
  return Number(personal._sum.amount ?? 0);
}

/** Case-insensitive category/account-name comparison. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function nameFilter(category: string, match: CategoryMatch): any {
  return match === "exact"
    ? { equals: category, mode: "insensitive" }
    : { contains: category, mode: "insensitive" };
}

// ─── Goal helpers ─────────────────────────────────────────────────────────────

/**
 * Progress percentage capped at 100. Rounds down: 99.6% saved reads 99%, so a
 * goal only shows 100% once it has really reached its target.
 */
export function calcGoalProgress(current: number, target: number): number {
  if (target <= 0) return 0;
  if (current >= target - 0.001) return 100;
  return Math.max(0, Math.floor((current / target) * 100));
}

/**
 * Returns true when a contribution brings current ≥ target.
 * Uses a 0.001 epsilon to handle floating-point rounding.
 */
export function isGoalComplete(newAmount: number, targetAmount: number): boolean {
  return newAmount >= targetAmount - 0.001;
}

// ─── Recurring-item helpers ───────────────────────────────────────────────────

/**
 * Advance a due-date by exactly one period.
 * Mutates a *copy* of `current` — the original is not changed.
 */
export function nextDueDateAfter(current: Date, frequency: string): Date {
  // Due dates are stored as UTC midnight, so step in UTC; month steps clamp
  // to the month's last day (Jan 31 → Feb 28, not Mar 3).
  const d = new Date(current);
  const addDays = (n: number) => new Date(d.getTime() + n * 86_400_000);
  const addMonths = (n: number) => {
    const y = d.getUTCFullYear();
    const m = d.getUTCMonth() + n;
    const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    const out = new Date(d);
    out.setUTCFullYear(y, m, Math.min(d.getUTCDate(), lastDay));
    return out;
  };
  switch (frequency) {
    case "DAILY":
      return addDays(1);
    case "WEEKLY":
      return addDays(7);
    case "FORTNIGHTLY":
      return addDays(14);
    case "MONTHLY":
      return addMonths(1);
    case "QUARTERLY":
      return addMonths(3);
    case "YEARLY":
      return addMonths(12);
    default:
      return d; // unknown frequency — unchanged
  }
}

/** Multipliers to convert any frequency to a monthly equivalent (a year is 365 days, 52 weeks). */
export const MONTHLY_FACTOR: Record<string, number> = {
  DAILY: 365 / 12,
  WEEKLY: 52 / 12,
  FORTNIGHTLY: 26 / 12,
  MONTHLY: 1,
  QUARTERLY: 1 / 3,
  YEARLY: 1 / 12,
};

/** Amount * monthly factor (unrounded; callers round the totals they show). */
export function normalisedMonthly(amount: number, frequency: string): number {
  return amount * (MONTHLY_FACTOR[frequency] ?? 1);
}

export interface RecurringSummaryInput {
  amount: number;
  frequency: string;
  type: string;
}

/** Aggregate active items into monthly income / expense / net. */
export function calcRecurringSummary(items: RecurringSummaryInput[]): {
  monthlyIncome: number;
  monthlyExpense: number;
  monthlyNet: number;
} {
  let income = 0;
  let expense = 0;
  for (const item of items) {
    const monthly = normalisedMonthly(item.amount, item.frequency);
    if (item.type === "INCOME") income += monthly;
    else expense += monthly;
  }
  return {
    monthlyIncome: Math.round(income * 100) / 100,
    monthlyExpense: Math.round(expense * 100) / 100,
    monthlyNet: Math.round((income - expense) * 100) / 100,
  };
}

/** Derive isDue and daysUntilDue relative to `now`. */
export function calcDueStatus(
  nextDueDate: Date,
  now: Date
): { isDue: boolean; daysUntilDue: number } {
  const msUntil = new Date(nextDueDate).getTime() - now.getTime();
  return {
    isDue: msUntil <= 0,
    daysUntilDue: Math.ceil(msUntil / 86_400_000),
  };
}

// ─── Watchlist helpers ────────────────────────────────────────────────────────

/** Whether `spent` exceeds `threshold`, and how far through (%). */
export function calcWatchlistStatus(
  spent: number,
  threshold: number
): { isBreached: boolean; percentUsed: number } {
  return {
    isBreached: spent > threshold,
    percentUsed: threshold > 0 ? Math.round((spent / threshold) * 100) : 0,
  };
}
