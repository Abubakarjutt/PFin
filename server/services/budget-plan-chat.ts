import type { PrismaClient } from "@prisma/client";
import { Prisma } from "@prisma/client";
import { dateOf, dayOf, localToday } from "./pf-cycle.service";
import {
  monthlyEquivalent,
  snapCategory,
  trackPlan,
  type PlanInput,
  type SpendRow,
} from "./budget-plan.service";
import { resolveTree, rollupTree } from "./budget-tree";

/**
 * The chat's view of the budget: the ACTIVE plan the Budgets page shows. When there is one,
 * chat reads and edits its lines, so what chat says always matches the page. Without a plan
 * the callers fall back to the older per-category budgets.
 */

async function activePlan(db: PrismaClient, organisationId: string) {
  return db.budgetPlan.findFirst({
    where: { organisationId, status: "ACTIVE" },
    include: { lines: true, groups: true },
    orderBy: { createdAt: "desc" },
  });
}

const toInput = (p: NonNullable<Awaited<ReturnType<typeof activePlan>>>): PlanInput => ({
  periodStart: dayOf(p.periodStart),
  expectedDays: p.expectedDays,
  expectedIncome: Number(p.expectedIncome),
  savingsTarget: Number(p.savingsTarget),
  lines: [...p.lines]
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((l) => ({
      category: l.category,
      limit: Number(l.limitAmount),
      tier: l.tier,
      rationale: l.rationale,
      maxPerWeek: l.maxPerWeek,
    })),
});

export interface PlanBudgetRow {
  category: string;
  limit: number;
  spent: number;
  remaining: number;
  period: "MONTHLY";
  periodStart: string;
  status: string;
  projected: number;
  tier: string;
}

/** A multi-level plan as the model needs to see it: names, shares and money at each level. */
export interface PlanSplit {
  buckets: {
    name: string;
    percentOfIncome: number;
    amount: number;
    spent: number;
    setAsideOnPayday: boolean;
    categories: { name: string; percentOfBucket: number; amount: number; spent: number; tracked: SplitLine[] }[];
    tracked: SplitLine[];
  }[];
  unallocatedPercent: number;
}
type SplitLine = { category: string; percent: number | null; limit: number; spent: number };

export interface PlanBudgetView {
  /** Present when the plan is split into buckets: change it with set_budget_share, add_budget_line, remove_budget_line. */
  split?: PlanSplit;
  budgets: PlanBudgetRow[];
  plan: {
    expectedIncome: number;
    savingsTarget: number;
    totalPlanned: number;
    unallocated: number;
    daysLeft: number;
    status: string;
    unplanned: { category: string; spent: number }[];
  };
}

/** The active plan tracked against this month's transactions, or null without an active plan. */
export async function activeTracking(db: PrismaClient, organisationId: string) {
  const plan = await activePlan(db, organisationId);
  if (!plan) return null;
  const input = toInput(plan);
  const txns = await db.statementTransaction.findMany({
    where: { organisationId, isExcluded: false, date: { gte: dateOf(input.periodStart) } },
    select: { date: true, type: true, amount: true, category: true, merchantName: true },
  });
  let incomeSoFar = 0;
  const rows: SpendRow[] = [];
  for (const t of txns) {
    const amount = Number(t.amount);
    if (t.type === "CREDIT") incomeSoFar += amount;
    else rows.push({ date: dayOf(t.date), merchant: t.merchantName, category: t.category, amount });
  }
  return { input, plan, tracking: trackPlan(input, rows, localToday(), incomeSoFar) };
}

/** Per-line spend and status for the active plan, or null when there is no active plan. */
export async function planBudgetView(db: PrismaClient, organisationId: string): Promise<PlanBudgetView | null> {
  const active = await activeTracking(db, organisationId);
  if (!active) return null;
  const { input, tracking: tr, plan } = active;
  const r2 = (n: number) => Math.round(n * 100) / 100;
  let split: PlanSplit | undefined;
  if (plan.groups.length) {
    const groups = [...plan.groups].sort((a, b) => a.sortOrder - b.sortOrder).map((g) => ({ key: g.id, parentKey: g.parentId, name: g.name, percent: Number(g.percent), payFirst: g.payFirst }));
    const lines = plan.lines.map((l) => ({ category: l.category, groupKey: l.groupId, percent: l.percent == null ? null : Number(l.percent), limit: Number(l.limitAmount), tier: l.tier }));
    const rolled = rollupTree(resolveTree(input.expectedIncome, groups, lines).groups, lines, tr, input.expectedIncome);
    const tracked = (ls: { category: string; percent: number | null; limit: number; spent: number }[]): SplitLine[] =>
      ls.map((l) => ({ category: l.category, percent: l.percent, limit: r2(l.limit), spent: r2(l.spent) }));
    split = {
      buckets: rolled.buckets.map((b) => ({
        name: b.name,
        percentOfIncome: b.percent,
        amount: b.amount,
        spent: b.spent,
        setAsideOnPayday: b.payFirst,
        categories: b.children.map((c) => ({ name: c.name, percentOfBucket: c.percent, amount: c.amount, spent: c.spent, tracked: tracked(c.lines) })),
        tracked: tracked(b.lines),
      })),
      unallocatedPercent: rolled.unallocatedPercent,
    };
  }
  return {
    ...(split ? { split } : {}),
    budgets: tr.lines.map((l) => ({
      category: l.category,
      limit: l.limit,
      spent: r2(l.spent),
      remaining: r2(Math.max(0, l.limit - l.spent)),
      period: "MONTHLY" as const,
      periodStart: input.periodStart,
      status: l.status,
      projected: r2(l.projected),
      tier: l.tier,
    })),
    plan: {
      expectedIncome: input.expectedIncome,
      savingsTarget: input.savingsTarget,
      totalPlanned: r2(tr.totals.planned),
      unallocated: r2(input.expectedIncome - input.savingsTarget - tr.totals.planned),
      daysLeft: tr.daysLeft,
      status: tr.status,
      unplanned: tr.unplanned.slice(0, 5).map((u) => ({ category: u.category, spent: r2(u.spent) })),
    },
  };
}

/**
 * Set one line's monthly limit on the active plan (adds the line if it is new). Returns null
 * when there is no active plan so the caller can use the older budgets instead.
 */
export async function setPlanLine(
  db: PrismaClient,
  organisationId: string,
  args: { category: string; limitAmount: number; period?: string }
): Promise<{ category: string; limitAmount: number; period: "MONTHLY"; action: "updated" | "created"; was: number | null; warning?: string } | null> {
  const plan = await activePlan(db, organisationId);
  if (!plan) return null;
  const monthly = monthlyEquivalent(args.limitAmount, args.period ?? "MONTHLY");
  const category = snapCategory(args.category, plan.lines.map((l) => l.category));
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const existing = plan.lines.find((l) => norm(l.category) === norm(category));
  if (existing) {
    // An amount asked for in the chat is a fixed amount: it no longer follows a percentage.
    await db.budgetPlanLine.update({ where: { id: existing.id }, data: { limitAmount: new Prisma.Decimal(monthly), percent: null } });
  } else {
    await db.budgetPlanLine.create({
      data: {
        planId: plan.id,
        category,
        limitAmount: new Prisma.Decimal(monthly),
        tier: "FLEXIBLE",
        sortOrder: plan.lines.length,
      },
    });
  }
  const total =
    plan.lines.reduce((s, l) => s + (l === existing ? monthly : Number(l.limitAmount)), 0) + (existing ? 0 : monthly);
  const room = Number(plan.expectedIncome) - Number(plan.savingsTarget);
  return {
    category: existing?.category ?? category,
    limitAmount: monthly,
    period: "MONTHLY",
    action: existing ? "updated" : "created",
    was: existing ? Number(existing.limitAmount) : null,
    ...(total > room + 0.005
      ? { warning: `The limits now total ${Math.round(total * 100) / 100}, which is ${Math.round((total - room) * 100) / 100} more than income minus savings (${Math.round(room * 100) / 100}).` }
      : {}),
  };
}
