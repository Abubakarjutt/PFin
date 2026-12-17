// QA: the AI budget planner. The model is stubbed (it's the only thing that is); everything
// else — drafts, the user's confirmation, tracking, review caching, rollover, isolation —
// runs against a real Postgres.
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { db, iso, newUser, today, type QaUser } from "./harness";
import { executeToolCall } from "@/server/services/chat.service";
import { addDays, localToday } from "@/server/services/pf-cycle.service";

const model = vi.hoisted(() => ({ next: [] as unknown[], calls: [] as { system: string; user: string }[], fail: null as string | null }));

vi.mock("@/server/services/llm", async (orig) => {
  const actual = await orig<typeof import("@/server/services/llm")>();
  return {
    ...actual,
    createLlm: () => ({
      async generateJson(schema: { parse: (v: unknown) => unknown }, prompt: { system: string; user: string }) {
        model.calls.push(prompt);
        if (model.fail) throw new actual.LlmError(model.fail);
        return schema.parse(model.next.shift());
      },
    }),
  };
});

const PLAN = {
  summary: "Rent first, then food, with a cap on eating out.",
  expectedIncome: 3000,
  savingsTarget: 600,
  lines: [
    { category: "Rent & Mortgage", limit: 1200, tier: "ESSENTIAL", rationale: "Fixed" },
    { category: "Groceries", limit: 500, tier: "ESSENTIAL" },
    { category: "Restaurants & Cafes", limit: 300, tier: "DISCRETIONARY", maxPerWeek: 1, rationale: "Cut back" },
    { category: "Pets", limit: 100, tier: "FLEXIBLE" },
  ],
};

let u: QaUser;
let other: QaUser;

const spend = (merchantName: string, amount: number, category: string, date = iso(today())) =>
  u.api.statementTransactions.create({ date, description: merchantName, merchantName, amount, type: "DEBIT", category });

beforeAll(async () => {
  u = await newUser({ currency: "USD" });
  other = await newUser();
});

beforeEach(() => {
  model.next = [];
  model.calls = [];
  model.fail = null;
});

describe("planning with the model", () => {
  it("turns instructions into a DRAFT, never a live plan, and shows nothing as tracked yet", async () => {
    model.next = [PLAN];
    const { draft, notes } = await u.api.budgetPlans.generate({ instructions: "I earn 3000, save 20%, eat out less" });
    expect(draft.status).toBe("DRAFT");
    expect(draft.lines.map((l) => l.category)).toEqual(["Rent & Mortgage", "Groceries", "Restaurants & Cafes", "Pets"]);
    expect(notes).toEqual([]);
    expect(model.calls[0].user).toContain("I earn 3000, save 20%, eat out less");

    const cur = await u.api.budgetPlans.current();
    expect(cur.active).toBeNull();
    expect(cur.tracking).toBeNull();
    expect(cur.draft?.id).toBe(draft.id);
  });

  it("a custom category in a draft becomes a category you can file transactions under", async () => {
    const cats = await u.api.statementTransactions.categories();
    expect(cats.own).toContain("Pets");
  });

  it("scales an over-income answer down and says so", async () => {
    model.next = [{ ...PLAN, lines: [...PLAN.lines, { category: "Entertainment", limit: 5000, tier: "DISCRETIONARY" }].map((l) => ({ ...l })) }];
    const { draft, notes } = await u.api.budgetPlans.generate({ instructions: "x" });
    const total = draft.lines.reduce((s, l) => s + l.limit, 0);
    expect(total + draft.savingsTarget).toBeLessThanOrEqual(draft.expectedIncome + 0.01);
    expect(notes.join(" ")).toMatch(/scaled down/);
    expect(draft.lines.find((l) => l.category === "Rent & Mortgage")!.limit).toBe(1200);
  });

  it("a new draft replaces the old one, and the model being down leaves things as they were", async () => {
    model.next = [PLAN];
    const first = (await u.api.budgetPlans.generate({ instructions: "a" })).draft;
    model.fail = "Can't reach the local AI engine (Ollama). Check that it's running in Settings.";
    await expect(u.api.budgetPlans.generate({ instructions: "b" })).rejects.toThrow(/Ollama/);
    expect((await u.api.budgetPlans.current()).draft?.id).toBe(first.id);
    model.fail = null;
    model.next = [PLAN];
    const second = (await u.api.budgetPlans.generate({ instructions: "c" })).draft;
    expect(second.id).not.toBe(first.id);
    expect(await db.budgetPlan.count({ where: { organisationId: u.orgId, status: "DRAFT" } })).toBe(1);
  });

  it("refuses an answer with no lines", async () => {
    model.next = [{ ...PLAN, lines: [] }];
    await expect(u.api.budgetPlans.generate({ instructions: "x" })).rejects.toThrow(/didn't produce any budget lines/);
  });
});

describe("confirming and tracking", () => {
  it("edits a draft, refuses one that exceeds income, then goes live and archives the previous plan", async () => {
    model.next = [PLAN];
    const { draft } = await u.api.budgetPlans.generate({ instructions: "x" });
    const lines = draft.lines.map(({ category, limit, tier, rationale, maxPerWeek }) => ({ category, limit, tier, rationale, maxPerWeek }));

    await expect(
      u.api.budgetPlans.saveDraft({ id: draft.id, expectedIncome: 3000, savingsTarget: 600, lines: [...lines, { category: "Groceries", limit: 1, tier: "ESSENTIAL" }] })
    ).rejects.toThrow(/twice/);

    const tooBig = lines.map((l) => (l.category === "Pets" ? { ...l, limit: 900 } : l));
    await u.api.budgetPlans.saveDraft({ id: draft.id, expectedIncome: 3000, savingsTarget: 600, lines: tooBig });
    await expect(u.api.budgetPlans.activate({ id: draft.id })).rejects.toThrow(/more than your income/);

    await u.api.budgetPlans.saveDraft({ id: draft.id, expectedIncome: 3000, savingsTarget: 600, lines });
    await u.api.budgetPlans.activate({ id: draft.id });
    const cur = await u.api.budgetPlans.current();
    expect(cur.active?.id).toBe(draft.id);
    expect(cur.draft).toBeNull();
    expect(cur.tracking?.totals.planned).toBe(2100);

    // The live plan is split by percentage, so the AI can't draft a new one over it; it changes by editing.
    await expect(u.api.budgetPlans.generate({ instructions: "again", adjust: true })).rejects.toThrow(/split by percentage/);
    const next = await u.api.budgetPlans.startEdit();
    await u.api.budgetPlans.activate({ id: next.id });
    expect(await db.budgetPlan.count({ where: { organisationId: u.orgId, status: "ACTIVE" } })).toBe(1);
    expect((await db.budgetPlan.findUniqueOrThrow({ where: { id: draft.id } })).status).toBe("ARCHIVED");
  });

  it("tracks real spending against the live plan: pace, frequency and spending outside it", async () => {
    await spend("Landlord", 1200, "Rent & Mortgage");
    for (let i = 0; i < 3; i++) await spend("Cafe Nero", 40, "Restaurants & Cafes");
    await spend("Gadget Shop", 90, "Electronics & Tech");
    const { tracking, signals } = await u.api.budgetPlans.current();
    const line = (c: string) => tracking!.lines.find((l) => l.category === c)!;
    expect(line("Rent & Mortgage")).toMatchObject({ spent: 1200, status: "ON_TRACK" });
    expect(line("Restaurants & Cafes")).toMatchObject({ spent: 120, count: 3 });
    expect(line("Restaurants & Cafes").overFrequency).toBe(true); // cap is 1 a week
    expect(tracking!.unplanned).toEqual([{ category: "Electronics & Tech", spent: 90, count: 1 }]);
    expect(tracking!.totals.spent).toBe(1410);
    expect(signals!.merchants.find((m) => m.name === "Cafe Nero")).toMatchObject({ count: 3, total: 120 });
  });
});

describe("review", () => {
  const REVIEW = {
    headline: "Eating out is running hot.",
    assessment: "Three cafe visits already.",
    wins: ["Rent paid"],
    actions: [
      { target: "Cafe Nero", verdict: "unproductive", advice: "Brew at home on weekdays", targetPerWeek: 1 },
      { target: "Made Up Merchant", verdict: "unproductive", advice: "invented", targetPerWeek: 0 },
    ],
  };

  it("keeps advice about real habits, works out the saving itself and caches it for the day", async () => {
    model.next = [REVIEW];
    const r = await u.api.budgetPlans.review({});
    expect(r.actions.map((a) => a.target)).toEqual(["Cafe Nero"]);
    expect(r.actions[0].verdict).toBe("UNPRODUCTIVE");
    expect(r.actions[0].estimatedSaving).toBeGreaterThan(0);
    expect(model.calls).toHaveLength(1);

    const again = await u.api.budgetPlans.review({});
    expect(again).toEqual(r);
    expect(model.calls).toHaveLength(1); // cached
    expect((await u.api.budgetPlans.current()).review).toEqual(r);

    model.next = [{ ...REVIEW, headline: "Fresh take" }];
    expect((await u.api.budgetPlans.review({ refresh: true })).headline).toBe("Fresh take");
    expect(model.calls).toHaveLength(2);
  });

  it("surfaces a model failure as a clear message", async () => {
    model.fail = "The AI took too long to answer.";
    await expect(u.api.budgetPlans.review({ refresh: true })).rejects.toThrow(/too long/);
  });

  it("needs a live plan and some spending", async () => {
    await expect(other.api.budgetPlans.review({})).rejects.toThrow(/Start a plan first/);
    model.next = [PLAN];
    const { draft } = await other.api.budgetPlans.generate({ instructions: "x" });
    await other.api.budgetPlans.activate({ id: draft.id });
    await expect(other.api.budgetPlans.review({})).rejects.toThrow(/no spending/);
  });
});

describe("rolling over, importing and isolation", () => {
  it("carries the live plan into the next pay month once the month is closed", async () => {
    const me = await newUser();
    model.next = [PLAN];
    const { draft } = await me.api.budgetPlans.generate({ instructions: "x" });
    await me.api.budgetPlans.activate({ id: draft.id });
    expect((await me.api.budgetPlans.current()).needsRollover).toBe(false);

    await me.api.pfCycles.setStart({ startDate: addDays(localToday(), -10) });
    const before = (await me.api.budgetPlans.current()).openPeriodStart;
    await me.api.pfCycles.close({});
    const cur = await me.api.budgetPlans.current();
    expect(cur.openPeriodStart > before).toBe(true);
    expect(cur.needsRollover).toBe(true);

    await me.api.budgetPlans.rollOver();
    const after = await me.api.budgetPlans.current();
    expect(after.needsRollover).toBe(false);
    expect(after.active?.periodStart).toBe(cur.openPeriodStart);
    expect(after.active?.lines).toHaveLength(4);
    expect((await db.budgetPlan.findUniqueOrThrow({ where: { id: draft.id } })).status).toBe("ARCHIVED");
  });

  it("rolls over with new income and carried leftovers, fitting the plan to the income", async () => {
    const me = await newUser();
    model.next = [PLAN];
    const { draft } = await me.api.budgetPlans.generate({ instructions: "x" });
    await me.api.budgetPlans.activate({ id: draft.id });
    await me.api.pfCycles.setStart({ startDate: addDays(localToday(), -10) });
    await me.api.statementTransactions.create({
      date: addDays(localToday(), -5), description: "Cafe", merchantName: "Cafe", amount: 100, type: "DEBIT", category: "Restaurants & Cafes",
    });
    await me.api.pfCycles.close({});
    const r = await me.api.budgetPlans.rollOver({ carry: true, expectedIncome: 2600 });
    expect(r.notes.join(" ")).toMatch(/Income set to 2600/);
    const cur = await me.api.budgetPlans.current();
    expect(cur.active!.expectedIncome).toBe(2600);
    const total = cur.active!.lines.reduce((s, l) => s + l.limit, 0);
    expect(total + cur.active!.savingsTarget).toBeLessThanOrEqual(2600.05);
    expect(cur.active!.lines.find((l) => l.category === "Rent & Mortgage")!.limit).toBe(1200);
    // 100 of 300 spent on eating out last month: the 200 left over is carried (capped at half), then scaled to fit.
    expect(r.notes.join(" ")).toMatch(/Restaurants & Cafes: \+150/);
  });

  it("history shows plan vs actual for a closed month", async () => {
    const me = await newUser();
    expect(await me.api.budgetPlans.history()).toEqual({ months: [], repeatOver: [] });
    model.next = [PLAN];
    const { draft } = await me.api.budgetPlans.generate({ instructions: "x" });
    await me.api.budgetPlans.activate({ id: draft.id });
    await me.api.pfCycles.setStart({ startDate: addDays(localToday(), -10) });
    await me.api.statementTransactions.create({
      date: addDays(localToday(), -5), description: "Mart", merchantName: "Mart", amount: 650, type: "DEBIT", category: "Groceries",
    });
    await me.api.pfCycles.close({});
    await me.api.budgetPlans.rollOver();
    const h = await me.api.budgetPlans.history();
    expect(h.months).toHaveLength(1);
    expect(h.months[0].lines.find((l) => l.category === "Groceries")).toMatchObject({ limit: 500, spent: 650, over: true });
  });

  it("imports the old category budgets once, as the first live plan", async () => {
    const me = await newUser();
    await me.api.budgets.create({ name: "Food", category: "Groceries", limitAmount: 400 });
    await me.api.budgets.create({ name: "Taxi", category: "Ride-sharing & Taxis", limitAmount: 25, period: "WEEKLY" });
    expect((await me.api.budgetPlans.current()).legacyBudgets).toBe(2);

    expect(await me.api.budgetPlans.importLegacy()).toEqual({ imported: 2 });
    const cur = await me.api.budgetPlans.current();
    expect(cur.active?.source).toBe("LEGACY");
    expect(cur.active?.lines.map((l) => [l.category, l.limit])).toEqual([["Groceries", 400], ["Ride-sharing & Taxis", 108.33]]);
    expect(cur.legacyBudgets).toBe(0);
    expect(await me.api.budgetPlans.importLegacy()).toEqual({ imported: 0 });
    expect(await db.budget.count({ where: { organisationId: me.orgId, isArchived: false } })).toBe(0);
  });

  it("starts a blank plan by hand with no model involved", async () => {
    const me = await newUser();
    const blank = await me.api.budgetPlans.startBlank({ expectedIncome: 1000 });
    expect(blank.source).toBe("MANUAL");
    await expect(me.api.budgetPlans.activate({ id: blank.id })).rejects.toThrow(/at least one category/);
    await me.api.budgetPlans.saveDraft({ id: blank.id, expectedIncome: 1000, savingsTarget: 100, lines: [{ category: "Groceries", limit: 400, tier: "ESSENTIAL" }] });
    await me.api.budgetPlans.activate({ id: blank.id });
    expect((await me.api.budgetPlans.current()).active?.lines).toHaveLength(1);
    expect(model.calls).toHaveLength(0);
  });

  it("discards a draft, and nobody can touch another organisation's plans", async () => {
    model.next = [PLAN];
    const stranger = await newUser(); // no live plan yet, so the AI may draft for them
    const other = stranger;
    const { draft } = await other.api.budgetPlans.generate({ instructions: "x" });
    await expect(u.api.budgetPlans.activate({ id: draft.id })).rejects.toThrow(/not found/i);
    await expect(u.api.budgetPlans.discardDraft({ id: draft.id })).rejects.toThrow(/not found/i);
    await expect(
      u.api.budgetPlans.saveDraft({ id: draft.id, expectedIncome: 1, savingsTarget: 0, lines: [] })
    ).rejects.toThrow(/not found/i);
    await other.api.budgetPlans.discardDraft({ id: draft.id });
    expect((await other.api.budgetPlans.current()).draft).toBeNull();
  });
});

describe("chat reads and edits the active plan", () => {
  it("list_budgets shows the plan's lines and spend; set_budget changes the plan line", async () => {
    const me = await newUser({ currency: "USD" });
    model.next = [PLAN];
    const { draft } = await me.api.budgetPlans.generate({ instructions: "x" });
    await me.api.budgetPlans.activate({ id: draft.id });
    await me.api.statementTransactions.create({
      date: iso(today()), description: "Mart", merchantName: "Mart", amount: 120, type: "DEBIT", category: "Groceries",
    });
    const run = (tool: string, args: Record<string, unknown> = {}) =>
      executeToolCall(db, me.orgId, me.userId, { tool, args });

    const list = await run("list_budgets");
    const data = list.data as { budgets: { category: string; limit: number; spent: number }[]; plan: { expectedIncome: number } };
    expect(data.plan.expectedIncome).toBe(3000);
    expect(data.budgets.find((b) => b.category === "Groceries")).toMatchObject({ limit: 500, spent: 120 });

    const set = await run("set_budget", { category: "groceries", limitAmount: 450 });
    expect(set.success).toBe(true);
    expect(set.data).toMatchObject({ category: "Groceries", limitAmount: 450, action: "updated", was: 500 });
    const cur = await me.api.budgetPlans.current();
    expect(cur.active!.lines.find((l) => l.category === "Groceries")!.limit).toBe(450);

    const over = await run("set_budget", { category: "Travel", limitAmount: 5000 });
    expect((over.data as { warning?: string }).warning).toMatch(/more than income minus savings/);
  });
});
