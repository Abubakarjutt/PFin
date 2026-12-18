// QA: whole-app number audit. Each test puts rows in the real database and checks
// that the figure a page or the chat reports equals what the rows add up to.
import { describe, it, expect, beforeAll } from "vitest";
import { db, newUser, type QaUser } from "./harness";
import { executeToolCall } from "@/server/services/chat.service";
import { addDays, localToday } from "@/server/services/pf-cycle.service";

let u: QaUser;
beforeAll(async () => {
  u = await newUser();
});

const add = (
  who: QaUser,
  date: string,
  category: string,
  amount: number,
  type: "DEBIT" | "CREDIT" = "DEBIT"
) =>
  who.api.statementTransactions.create({
    date,
    description: category,
    merchantName: category,
    amount,
    type,
    category,
  });

describe("tax report fiscal-year edges", () => {
  it("counts a day in the year it belongs to, whatever time zone the computer is in", async () => {
    const t = await newUser();
    await t.api.org.setTaxJurisdiction({ jurisdiction: "PAK" }); // FY2025 = 1 Jul 2024 – 30 Jun 2025
    for (const [date, amount] of [
      ["2024-06-30", 1], // FY2024
      ["2024-07-01", 10], // first day of FY2025
      ["2025-06-30", 100], // last day of FY2025
      ["2025-07-01", 1000], // FY2026
    ] as const)
      await add(t, date, "Salary & Employment", amount, "CREDIT");

    const fy = (n: number) => t.api.taxReport.get({ fiscalYear: n });
    const r25 = await fy(2025);
    expect(r25.summary.totalIncome).toBe(110);
    expect(r25.periodStart).toBe("2024-07-01");
    expect(r25.periodEnd).toBe("2025-06-30");
    expect((await fy(2024)).summary.totalIncome).toBe(1);
    expect((await fy(2026)).summary.totalIncome).toBe(1000);
    // The drawer lists the same rows the total counted.
    const page = await t.api.taxReport.sectionTransactions({ fiscalYear: 2025, sectionId: "pak_s149" });
    expect(page.total).toBe(2);
    expect((await t.api.taxReport.availableYears()).years).toEqual([2026, 2025, 2024]);
  });
});

describe("watchlists", () => {
  it("count today's spending, and a monthly watch follows the pay month", async () => {
    const t = await newUser();
    const today = localToday();
    const cycleStart = (await t.api.pfCycles.list()).find((p) => p.kind === "open")!.from;
    await add(t, today, "Dining Out", 40);
    await add(t, addDays(cycleStart, -1), "Dining Out", 500); // last month: not this month's
    const w = await t.api.watchlists.create({ name: "Eating out", category: "Dining Out", threshold: 100 });
    const got = (await t.api.watchlists.list({})).find((x) => x.id === w.id)!;
    expect(got.spent).toBe(40);
    expect(got.percentUsed).toBe(40);
    expect(got.isBreached).toBe(false);
  });
});

describe("goals", () => {
  it("never show 100% before the target is reached", async () => {
    const g = await u.api.goals.create({ name: "Bike", targetAmount: 1000, currentAmount: 995 });
    const got = (await u.api.goals.list({})).find((x) => x.id === g.id)!;
    expect(got.progress).toBe(99);
    expect(got.remaining).toBe(5);
  });
});

describe("chat figures match the pages", () => {
  it("a budget counts only its exact category, not names that contain it", async () => {
    const t = await newUser();
    const today = localToday();
    await t.api.budgets.create({ name: "Food", category: "Food", limitAmount: 1000 });
    await add(t, today, "Food", 120);
    await add(t, today, "Food & Dining", 900); // a different category
    const page = (await t.api.budgets.list({}))[0]!;
    const chat = await executeToolCall(db as never, t.orgId, t.userId, { tool: "list_budgets", args: {} });
    const rows = (chat.data as { budgets: { category: string; spent: number }[] }).budgets;
    expect(page.spent).toBe(120);
    expect(rows.find((b) => b.category === "Food")!.spent).toBe(120);
  });

  it("marking a recurring bill paid from the chat keeps month ends in the month", async () => {
    const t = await newUser();
    const made = await executeToolCall(db as never, t.orgId, t.userId, {
      tool: "create_recurring",
      args: { name: "Rent", amount: 500, type: "EXPENSE", frequency: "MONTHLY", nextDueDate: "2025-01-31" },
    });
    const id = (made.data as { id: string }).id;
    const paid = await executeToolCall(db as never, t.orgId, t.userId, {
      tool: "mark_recurring_paid",
      args: { recurringId: id },
    });
    expect((paid.data as { nextDueDate: string }).nextDueDate).toBe("2025-02-28");
  });

  it("changing a cancelled goal's progress doesn't bring it back", async () => {
    const t = await newUser();
    const g = await t.api.goals.create({ name: "Old plan", targetAmount: 100 });
    await t.api.goals.update({ id: g.id, status: "CANCELLED" });
    await executeToolCall(db as never, t.orgId, t.userId, {
      tool: "update_goal_progress",
      args: { goalId: g.id, currentAmount: 50 },
    });
    expect((await db.goal.findUniqueOrThrow({ where: { id: g.id } })).status).toBe("CANCELLED");
  });
});
