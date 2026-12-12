// The panels the chat can show. Figures come from the same code the pages use, so chat
// and pages always agree. Each view also returns a short text summary for the model.
import type { PrismaClient } from "@prisma/client";
import { makeSurface, type ChatSurfaceRecord } from "@/lib/a2ui/catalog";
import { activeTracking } from "./budget-plan-chat";
import { planForEditing } from "./plan-editing";
import { localToday } from "./pf-cycle.service";
import { executeToolCall, type ToolResult } from "./chat.service";

export const CHAT_VIEWS = ["budget", "spending", "plan"] as const;
export type ChatView = (typeof CHAT_VIEWS)[number];

export const isChatView = (v: unknown): v is ChatView => (CHAT_VIEWS as readonly unknown[]).includes(v);

export interface BuiltView {
  surface: ChatSurfaceRecord;
  summary: string;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

async function currencyOf(db: PrismaClient, organisationId: string) {
  const org = await db.organisation.findUniqueOrThrow({ where: { id: organisationId }, select: { currency: true } });
  return org.currency;
}

async function budgetView(db: PrismaClient, organisationId: string): Promise<BuiltView> {
  const active = await activeTracking(db, organisationId);
  if (!active) {
    return {
      surface: makeSurface("Notice", {
        title: "No budget plan yet",
        body: "Plan this month on the Budgets page and it will show here.",
        href: "/budgets",
        linkLabel: "Open Budgets",
      }),
      summary: "There is no active budget plan yet.",
    };
  }
  const t = active.tracking;
  const over = t.lines.filter((l) => l.status === "OVER").map((l) => l.category);
  const data = {
    asOf: localToday(),
    currency: await currencyOf(db, organisationId),
    safePerDay: t.flexibleSafePerDay == null ? null : r2(t.flexibleSafePerDay),
    status: t.status,
    dayNumber: t.dayNumber,
    expectedDays: t.expectedDays,
    daysLeft: t.daysLeft,
    spent: r2(t.totals.spent),
    planned: r2(t.totals.planned),
    lines: t.lines.map((l) => ({ category: l.category, spent: r2(l.spent), limit: l.limit, status: l.status })),
  };
  return {
    surface: makeSurface("BudgetOverview", data),
    summary: `Spent ${data.spent} of ${data.planned} planned, day ${data.dayNumber} of ${data.expectedDays}. Safe to spend per day: ${data.safePerDay ?? "n/a"}. Over limit: ${over.join(", ") || "none"}.`,
  };
}

async function planView(db: PrismaClient, organisationId: string): Promise<BuiltView> {
  const { kind, plan, basis } = await planForEditing(db, organisationId);
  const data = {
    basis,
    kind,
    currency: await currencyOf(db, organisationId),
    income: plan ? Number(plan.expectedIncome) : 0,
    savings: plan ? Number(plan.savingsTarget) : 0,
    lines: (plan?.lines ?? []).map((l) => ({
      category: l.category,
      limit: Number(l.limitAmount),
      tier: l.tier,
      rationale: l.rationale,
      maxPerWeek: l.maxPerWeek,
    })),
  };
  const what = { draft: "the unfinished draft plan", active: "this month's plan", new: "a new, empty plan" }[kind];
  return {
    surface: makeSurface("PlanBuilder", data),
    summary: `An editor for ${what} is on screen. Nothing is saved until the user presses a button in it.`,
  };
}

interface Report {
  period: string;
  income: number;
  spent: number;
  items: { name: string; total: number; sharePct: number; count: number }[];
  otherItems: number;
}

/** The panel for a spending report the model (or a chip) has already run. */
export async function spendingFromReport(
  db: PrismaClient,
  organisationId: string,
  result: ToolResult
): Promise<BuiltView | null> {
  if (!result.success) return null;
  const d = result.data as Report & { showing: string };
  if (d.showing !== "spending") return null;
  const period = d.period.startsWith("current month") ? "This pay month" : d.period;
  return {
    surface: makeSurface("SpendingBreakdown", {
      currency: await currencyOf(db, organisationId),
      period,
      spent: d.spent,
      income: d.income,
      items: d.items.map(({ name, total, sharePct, count }) => ({ name, total, sharePct, count })),
      otherItems: d.otherItems,
    }),
    summary: `${period}: spent ${d.spent}, income ${d.income}. Biggest: ${d.items
      .slice(0, 3)
      .map((i) => `${i.name} ${i.total}`)
      .join(", ") || "nothing yet"}.`,
  };
}

export async function buildView(
  db: PrismaClient,
  organisationId: string,
  userId: string,
  view: ChatView
): Promise<BuiltView | null> {
  if (view === "budget") return budgetView(db, organisationId);
  if (view === "plan") return planView(db, organisationId);
  const report = await executeToolCall(db, organisationId, userId, { tool: "get_spending_report", args: {} });
  return spendingFromReport(db, organisationId, report);
}
