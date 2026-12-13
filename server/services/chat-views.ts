// The panels the chat can show. Figures come from the same code the pages use, so chat
// and pages always agree. Each view also returns a short text summary for the model.
import type { PrismaClient } from "@prisma/client";
import { makeSurface, type ChatSurfaceRecord } from "@/lib/a2ui/catalog";
import { activeTracking } from "./budget-plan-chat";
import { planForEditing } from "./plan-editing";
import { addDays, localToday } from "./pf-cycle.service";
import { executeToolCall, type ToolResult } from "./chat.service";

export const CHAT_VIEWS = ["budget", "spending", "plan", "uncategorised", "bills"] as const;
export type ChatView = (typeof CHAT_VIEWS)[number];

export const isChatView = (v: unknown): v is ChatView => (CHAT_VIEWS as readonly unknown[]).includes(v);

/** A request to make or change the month's plan, which the plan panel answers. */
export const asksToPlan = (message: string) =>
  /\b(plan|draft|make|create|set ?up|build|redo|change)\s+(me\s+)?((a|an|my|the|this|next)\s+)?(new\s+)?(monthly\s+)?(budget|month|spending plan)\b/i.test(
    message
  );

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
    const limits = await db.budget.count({ where: { organisationId, isArchived: false } });
    return {
      surface: makeSurface("Notice", {
        title: "No monthly plan yet",
        body: limits
          ? "You have category limits, but no plan for the month. Make one on the Budgets page and it will show here."
          : "Plan this month on the Budgets page and it will show here.",
        href: "/budgets",
        linkLabel: "Open Budgets",
      }),
      summary: limits
        ? "There is no monthly budget plan yet, only category limits."
        : "There is no active budget plan yet.",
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

const SHOWN = 10;

async function uncategorisedView(db: PrismaClient, organisationId: string): Promise<BuiltView> {
  const where = { organisationId, needsCategory: true, isExcluded: false };
  const [total, txns] = await Promise.all([
    db.statementTransaction.count({ where }),
    db.statementTransaction.findMany({ where, orderBy: [{ date: "desc" }, { id: "asc" }], take: SHOWN }),
  ]);
  if (!total) {
    return {
      surface: makeSurface("Notice", { title: "Everything has a category", body: "Nothing is waiting for you." }),
      summary: "No transactions are waiting for a category.",
    };
  }
  return {
    surface: makeSurface("FixCategories", {
      currency: await currencyOf(db, organisationId),
      total,
      rows: txns.map((t) => ({
        id: t.id,
        title: t.merchantName || t.description,
        date: t.date.toISOString().slice(0, 10),
        amount: Number(t.amount),
        income: t.type === "CREDIT",
        rememberLabel: t.ruleKind && t.ruleMatchKey ? (t.ruleLabel ?? t.merchantName) : null,
      })),
    }),
    summary: `${total} transaction(s) need a category; the list is on screen.`,
  };
}

async function billsView(db: PrismaClient, organisationId: string): Promise<BuiltView> {
  const today = localToday();
  const items = await db.recurringItem.findMany({
    where: {
      organisationId,
      isActive: true,
      type: "EXPENSE",
      nextDueDate: { lte: new Date(`${addDays(today, 30)}T23:59:59.999Z`) },
    },
    orderBy: { nextDueDate: "asc" },
    take: 20,
  });
  if (!items.length) {
    return {
      surface: makeSurface("Notice", {
        title: "No bills due",
        body: "Nothing recurring is due in the next 30 days.",
        href: "/recurring",
        linkLabel: "Open Recurring",
      }),
      summary: "No recurring payments are due in the next 30 days.",
    };
  }
  const rows = items.map((i) => {
    const dueDate = i.nextDueDate.toISOString().slice(0, 10);
    return { id: i.id, name: i.name, amount: Number(i.amount), dueDate, overdue: dueDate < today };
  });
  return {
    surface: makeSurface("BillsDue", { currency: await currencyOf(db, organisationId), rows }),
    summary: `Due within 30 days: ${rows.slice(0, 5).map((r) => `${r.name} ${r.amount} on ${r.dueDate}`).join(", ")}.`,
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
  if (view === "uncategorised") return uncategorisedView(db, organisationId);
  if (view === "bills") return billsView(db, organisationId);
  const report = await executeToolCall(db, organisationId, userId, { tool: "get_spending_report", args: {} });
  return spendingFromReport(db, organisationId, report);
}
