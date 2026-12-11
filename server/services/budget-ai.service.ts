// The AI budget planner: gathers what the model needs (the user's own history, commitments
// and goals), asks it for a plan or a review, and hands the answer back *checked*. Numbers
// that matter are recomputed in budget-plan.service.ts; nothing here saves anything — the
// router stores a draft and only the user's confirmation makes it live.
import type { PrismaClient } from "@prisma/client";
import { CATEGORY_NAMES } from "@/lib/categories";
import { createLlm, LlmError, type Llm } from "@/server/services/llm";
import { normalisedMonthly } from "@/server/services/easyfinance.service";
import { dateOf, dayOf, listPeriods } from "@/server/services/pf-cycle.service";
import {
  PlanProposalSchema,
  ReviewSchema,
  finaliseReview,
  normaliseProposal,
  parseStatedFigures,
  type NormalisedPlan,
  type PlanInput,
  type Review,
  type Signals,
  type PlanTracking,
} from "@/server/services/budget-plan.service";

export { LlmError };

/** Seam for tests: the one place the router gets a model from. */
export const getLlm = (): Llm => createLlm();

const round2 = (n: number) => Math.round(n * 100) / 100;

type Db = Pick<PrismaClient, "statementTransaction" | "recurringItem" | "goal" | "pfCycle" | "$transaction">;

export interface PlanContext {
  currency: string;
  periodStart: string;
  expectedDays: number;
  /** Average monthly income over recent finished months (0 when there is no history). */
  avgIncome: number;
  incomeSoFar: number;
  /** How many finished months the averages are based on. */
  monthsOfHistory: number;
  history: { category: string; avgMonthly: number; perWeek: number }[];
  commitments: { name: string; monthly: number; category: string | null }[];
  goals: { name: string; remaining: number; targetDate: string | null }[];
}

/**
 * A typical month's income: the median of the finished months that had any income. One
 * unusually large month (a bonus, a one-off transfer) doesn't drag it up the way a mean does.
 */
export function typicalIncome(perMonth: number[]): number {
  const v = perMonth.filter((n) => n > 0).sort((a, b) => a - b);
  if (!v.length) return 0;
  const mid = Math.floor(v.length / 2);
  return round2(v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2);
}

/** The user's finished pay months (most recent first, up to 3) and the open one. */
export async function loadPlanContext(
  db: Db,
  organisationId: string,
  currency: string,
  today: string
): Promise<PlanContext> {
  const periods = await listPeriods(db, organisationId, today);
  const open = periods[periods.length - 1];
  const finished = periods.filter((p) => p.to !== null && p.from < open.from).slice(-3);
  const since = finished[0]?.from ?? open.from;

  const [rows, recurring, goals] = await Promise.all([
    db.statementTransaction.findMany({
      where: { organisationId, isExcluded: false, date: { gte: dateOf(since) } },
      select: { date: true, type: true, amount: true, category: true },
    }),
    db.recurringItem.findMany({
      where: { organisationId, isActive: true, type: "EXPENSE" },
      select: { name: true, amount: true, frequency: true, category: true },
    }),
    db.goal.findMany({
      where: { organisationId, status: "ACTIVE" },
      select: { name: true, targetAmount: true, currentAmount: true, targetDate: true },
    }),
  ]);

  const inRange = (d: string, p: { from: string; to: string | null }) =>
    d >= p.from && (p.to === null || d <= p.to);
  const incomeByMonth = finished.map(() => 0);
  const byCat = new Map<string, { total: number; count: number }>();
  let incomeSoFar = 0;
  for (const r of rows) {
    const d = dayOf(r.date);
    const amount = Number(r.amount);
    if (inRange(d, open)) {
      if (r.type === "CREDIT") incomeSoFar += amount;
      continue;
    }
    if (!finished.some((p) => inRange(d, p))) continue;
    if (r.type === "CREDIT") {
      const i = finished.findIndex((p) => inRange(d, p));
      incomeByMonth[i] += amount;
    } else {
      const cur = byCat.get(r.category) ?? { total: 0, count: 0 };
      cur.total += amount;
      cur.count += 1;
      byCat.set(r.category, cur);
    }
  }
  const months = finished.length;
  const weeks = Math.max(1, months) * (30 / 7);
  return {
    currency,
    periodStart: open.from,
    expectedDays: 30,
    avgIncome: typicalIncome(incomeByMonth),
    incomeSoFar: round2(incomeSoFar),
    monthsOfHistory: months,
    history: [...byCat.entries()]
      .map(([category, v]) => ({
        category,
        avgMonthly: round2(v.total / Math.max(1, months)),
        perWeek: round2(v.count / weeks),
      }))
      .sort((a, b) => b.avgMonthly - a.avgMonthly)
      .slice(0, 20),
    commitments: recurring.map((r) => ({
      name: r.name,
      monthly: round2(normalisedMonthly(Number(r.amount), r.frequency)),
      category: r.category,
    })),
    goals: goals.map((g) => ({
      name: g.name,
      remaining: round2(Math.max(0, Number(g.targetAmount) - Number(g.currentAmount))),
      targetDate: g.targetDate ? dayOf(g.targetDate) : null,
    })),
  };
}

const SYSTEM_PLAN =
  "You are a careful personal-budgeting assistant. You build a realistic one-month budget from the " +
  "user's own words and their real spending history. Answer only with JSON that matches the schema.";

export function planPrompt(
  ctx: PlanContext,
  instructions: string,
  base?: { expectedIncome: number; savingsTarget: number; lines: { category: string; limit: number; tier: string }[] } | null
) {
  const stated = parseStatedFigures(instructions);
  const data = {
    currency: ctx.currency,
    monthLengthDays: ctx.expectedDays,
    ...(stated.income ? { incomeStatedByUser: stated.income } : {}),
    ...(stated.savings != null ? { savingsStatedByUser: stated.savings } : {}),
    ...(stated.savingsPct != null ? { savingsPercentStatedByUser: stated.savingsPct } : {}),
    typicalMonthlyIncomeFromHistory: ctx.avgIncome || null,
    monthsOfHistory: ctx.monthsOfHistory,
    incomeReceivedSoFarThisMonth: ctx.incomeSoFar,
    averageMonthlySpendingByCategory: ctx.history,
    fixedCommitmentsPerMonth: ctx.commitments,
    savingsGoals: ctx.goals,
    ...(base ? { currentPlanToAdjust: base } : {}),
  };
  return {
    system: SYSTEM_PLAN,
    user: [
      "USER INSTRUCTIONS (follow these first):",
      instructions.trim() || "(none given — build a sensible balanced plan)",
      "",
      "DATA:",
      JSON.stringify(data),
      "",
      "RULES:",
      `- One line per spending category, limits are for one month in ${ctx.currency}.`,
      "- Use these category names where they fit: " + CATEGORY_NAMES.join(", ") + ". Use a short custom name only if none fit.",
      "- expectedIncome: if incomeStatedByUser is present use exactly that number. Otherwise use typicalMonthlyIncomeFromHistory. Never invent a larger income.",
      "- If savingsStatedByUser or savingsPercentStatedByUser is present, savingsTarget must match it.",
      "- Size every limit from the user's real averageMonthlySpendingByCategory, then adjust toward the goal; do not hand out equal round amounts.",
      "- savingsTarget is money set aside, not a spending line.",
      "- The limits plus savingsTarget must not be more than expectedIncome.",
      "- tier: ESSENTIAL (rent, utilities, basic groceries, transport to work, debt, insurance, medicine), " +
        "DISCRETIONARY (eating out, entertainment, shopping, subscriptions you could drop), FLEXIBLE (everything else).",
      "- maxPerWeek: for a habit category the user wants to curb (eating out, ride-sharing, takeaway), the most visits or purchases per week. Leave it out otherwise.",
      "- rationale: one short sentence per line. summary: two sentences at most.",
    ].join("\n"),
  };
}

/** Ask for a plan, then clean it up. Throws LlmError when the model can't be reached or answers badly. */
export async function proposePlan(
  llm: Llm,
  ctx: PlanContext,
  instructions: string,
  own: readonly string[],
  base?: Parameters<typeof planPrompt>[2]
): Promise<NormalisedPlan> {
  const raw = await llm.generateJson(PlanProposalSchema, planPrompt(ctx, instructions, base), { creative: true });
  const plan = normaliseProposal(raw, {
    own,
    fallbackIncome: ctx.avgIncome || ctx.incomeSoFar,
    stated: parseStatedFigures(instructions),
  });
  if (!plan.lines.length) throw new LlmError("The AI didn't produce any budget lines. Try describing your income and goals in a bit more detail.");
  return plan;
}

const SYSTEM_REVIEW =
  "You are a practical, non-judgemental money coach. You look at one month of spending against the user's " +
  "budget and point out habits worth changing. Use only the merchants and categories in the data. " +
  "Answer only with JSON that matches the schema.";

export function reviewPrompt(plan: PlanInput, tracking: PlanTracking, signals: Signals, instructions: string, currency: string) {
  const data = {
    currency,
    day: `${tracking.dayNumber} of ${tracking.expectedDays}`,
    daysLeft: tracking.daysLeft,
    plan: {
      expectedIncome: plan.expectedIncome,
      savingsTarget: plan.savingsTarget,
      lines: tracking.lines.map((l) => ({
        category: l.category,
        tier: l.tier,
        limit: l.limit,
        spent: l.spent,
        projectedByMonthEnd: l.projected,
        status: l.status,
        timesPerWeek: l.perWeek,
        plannedMaxPerWeek: l.maxPerWeek,
      })),
    },
    spendingOutsideThePlan: tracking.unplanned.slice(0, 6),
    savedSoFar: tracking.totals.saved,
    repeatedHabits: signals.frequent.map((h) => ({
      name: h.name,
      kind: h.kind,
      category: h.category,
      times: h.count,
      timesPerWeek: h.perWeek,
      averageEach: h.avgTicket,
      total: h.total,
    })),
    topMerchants: signals.merchants.slice(0, 8).map((m) => ({ name: m.name, category: m.category, times: m.count, total: m.total })),
  };
  return {
    system: SYSTEM_REVIEW,
    user: [
      "THE USER'S GOAL FOR THIS PLAN:",
      instructions.trim() || "(not stated)",
      "",
      "DATA:",
      JSON.stringify(data),
      "",
      "RULES:",
      "- headline: one sentence on how the month is going. assessment: two or three sentences.",
      "- actions: at most 5, most valuable first. Each target must be a merchant or category name that appears in the data, spelled exactly the same.",
      "- verdict for each target: UNPRODUCTIVE (money that gives little lasting value or the user can clearly cut), NEUTRAL, or PRODUCTIVE (worth keeping).",
      "- advice: one concrete step the user can take this week. Prefer reducing how OFTEN they spend (targetPerWeek) over vague tips.",
      "- targetPerWeek: a realistic lower number of times per week, only when you suggest cutting frequency.",
      "- Do not invent numbers; do not do arithmetic. wins: up to 3 things that are going well.",
    ].join("\n"),
  };
}

export async function reviewMonth(
  llm: Llm,
  plan: PlanInput,
  tracking: PlanTracking,
  signals: Signals,
  instructions: string,
  currency: string
): Promise<Review> {
  const raw = await llm.generateJson(ReviewSchema, reviewPrompt(plan, tracking, signals, instructions, currency), {
    creative: true,
  });
  return finaliseReview(raw, signals, tracking.daysLeft);
}
