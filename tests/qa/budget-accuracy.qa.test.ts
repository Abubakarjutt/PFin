// QA: is what the budget shows true? Every number on the Budget page is checked against the raw
// transaction rows, computed independently here, on a real Postgres. Also the create flow end to end,
// and what happens when a transaction is changed afterwards or the same thing is submitted twice.
import { describe, it, expect } from "vitest";
import { db, iso, newUser, today, type QaUser } from "./harness";
import { addDays, localToday } from "@/server/services/pf-cycle.service";

const spend = (who: QaUser, merchantName: string, amount: number, category: string, date = localToday(), type: "DEBIT" | "CREDIT" = "DEBIT") =>
  who.api.statementTransactions.create({ date, description: merchantName, merchantName, amount, type, category });

type Draft = Awaited<ReturnType<QaUser["api"]["budgetPlans"]["startPercentPlan"]>>;
const asSave = (d: Draft) => ({
  id: d.id,
  expectedIncome: d.expectedIncome,
  savingsTarget: d.savingsTarget,
  groups: d.groups.map((g) => ({ key: g.id, parentKey: g.parentId, name: g.name, percent: g.percent, payFirst: g.payFirst })),
  lines: d.lines.map((l) => ({ category: l.category, limit: l.limit, tier: l.tier, groupKey: l.groupId, percent: l.percent })),
});

const key = (s: string) => s.trim().toLowerCase();
const r2 = (n: number) => Math.round(n * 100) / 100;

/** A live balanced plan for a fresh user. */
async function livePlan(income = 100_000) {
  const me = await newUser({ currency: "USD" });
  const d = await me.api.budgetPlans.startPercentPlan({ expectedIncome: income });
  await me.api.budgetPlans.activate({ id: d.id });
  return me;
}

/** What the database says was spent on each category in the plan's window, with no help from the app. */
async function rawSpend(me: QaUser) {
  const cur = await me.api.budgetPlans.current();
  const from = new Date(cur.active!.periodStart);
  const rows = await db.statementTransaction.findMany({
    where: { organisationId: me.orgId, isExcluded: false, type: "DEBIT", date: { gte: from, lte: new Date(cur.today) } },
    select: { category: true, amount: true },
  });
  const byCat = new Map<string, number>();
  for (const r of rows) byCat.set(key(r.category), (byCat.get(key(r.category)) ?? 0) + Number(r.amount));
  return { byCat, total: [...byCat.values()].reduce((a, b) => a + b, 0), count: rows.length };
}

describe("the numbers shown are the numbers in the transactions", () => {
  it("every debit is counted once: per line, per category, per bucket, outside the plan and in total", async () => {
    const me = await livePlan();
    const lines = (await me.api.budgetPlans.current()).active!.lines;
    const cats = lines.map((l) => l.category);
    const old = addDays(localToday(), -90);

    // a spread of awkward cases
    await spend(me, "A", 10.1, cats[0]);
    await spend(me, "B", 20.2, cats[0].toLowerCase()); // different capitals
    await spend(me, "C", 0.3, cats[0]);
    for (let i = 0; i < 25; i++) await spend(me, `D${i}`, 3.33, cats[1]); // cents that tend to drift
    await spend(me, "E", 1234.56, cats[2]);
    await spend(me, "F", 77, "Some Category Nobody Planned"); // outside the plan
    await spend(me, "G", 5, "Another Unplanned");
    await spend(me, "Salary", 5000, "Income", iso(today()), "CREDIT"); // money in is not spending
    await spend(me, "Ancient", 999, cats[0], old); // before this plan's month
    const excluded = await spend(me, "Skip me", 400, cats[1]);
    await me.api.statementTransactions.toggleExclude({ id: (excluded as { id: string }).id });

    const raw = await rawSpend(me);
    const cur = await me.api.budgetPlans.current();
    const t = cur.tracking!;

    // each planned line equals the database's own sum for that category
    for (const l of t.lines) expect(l.spent, l.category).toBeCloseTo(raw.byCat.get(key(l.category)) ?? 0, 2);
    // nothing planned or unplanned is lost or doubled
    const planned = new Set(t.lines.map((l) => key(l.category)));
    const outside = [...raw.byCat.entries()].filter(([k]) => !planned.has(k)).reduce((s, [, v]) => s + v, 0);
    expect(t.unplanned.reduce((s, u) => s + u.spent, 0)).toBeCloseTo(outside, 2);
    expect(t.totals.spent).toBeCloseTo(raw.total, 2);
    expect(raw.total).toBeCloseTo(10.1 + 20.2 + 0.3 + 25 * 3.33 + 1234.56 + 77 + 5, 2);
    // money in is reported as income, not as spending
    expect(t.totals.incomeSoFar).toBe(5000);

    // the tree agrees at every level
    const tree = cur.tree!;
    const bucketSum = tree.buckets.reduce((s, b) => s + b.spent, 0);
    expect(bucketSum).toBeCloseTo(t.lines.reduce((s, l) => s + l.spent, 0), 2);
    const walk = (n: (typeof tree.buckets)[number]): void => {
      expect(n.spent, n.name).toBeCloseTo(n.lines.reduce((s, l) => s + l.spent, 0) + n.children.reduce((s, c) => s + c.spent, 0), 2);
      expect(n.remaining, n.name).toBeCloseTo(n.amount - n.spent, 2);
      n.children.forEach(walk);
    };
    tree.buckets.forEach(walk);
  });

  it("changing a transaction afterwards moves the spending with it", async () => {
    const me = await livePlan();
    const [a, b] = (await me.api.budgetPlans.current()).active!.lines.map((l) => l.category);
    const tx = (await spend(me, "Shop", 250, a)) as { id: string };
    const spentOf = async (cat: string) => (await me.api.budgetPlans.current()).tracking!.lines.find((l) => l.category === cat)!.spent;
    const outsideOf = async () => (await me.api.budgetPlans.current()).tracking!.unplanned.reduce((s, u) => s + u.spent, 0);

    expect(await spentOf(a)).toBe(250);

    await me.api.statementTransactions.updateCategory({ id: tx.id, category: b }); // recategorised
    expect(await spentOf(a)).toBe(0);
    expect(await spentOf(b)).toBe(250);

    await me.api.statementTransactions.updateCategory({ id: tx.id, category: "Not In The Plan" });
    expect(await spentOf(b)).toBe(0);
    expect(await outsideOf()).toBe(250);

    await me.api.statementTransactions.updateCategory({ id: tx.id, category: a });
    await me.api.statementTransactions.toggleExclude({ id: tx.id }); // excluded
    expect(await spentOf(a)).toBe(0);
    await me.api.statementTransactions.toggleExclude({ id: tx.id }); // included again
    expect(await spentOf(a)).toBe(250);

    await me.api.statementTransactions.deleteTransaction({ id: tx.id });
    expect(await spentOf(a)).toBe(0);
    expect((await me.api.budgetPlans.current()).tracking!.totals.spent).toBe(0);
  });

  it("a status follows the money: on track, watch, over, and the bucket above it follows too", async () => {
    const me = await livePlan(10_000);
    const cur0 = await me.api.budgetPlans.current();
    const line = cur0.active!.lines.find((l) => l.tier !== "ESSENTIAL")!;
    const bucket = cur0.tree!.buckets.find((b) => b.children.some((c) => c.lines.some((x) => x.category === line.category)) || b.lines.some((x) => x.category === line.category))!;
    const status = async () => (await me.api.budgetPlans.current()).tracking!.lines.find((l) => l.category === line.category)!.status;

    expect(await status()).toBe("ON_TRACK");
    await spend(me, "Within", line.limit * 0.5, line.category);
    expect(["ON_TRACK", "WATCH"]).toContain(await status());
    await spend(me, "Past it", line.limit * 0.6, line.category); // 110% of the line
    expect(await status()).toBe("OVER");
    const over = (await me.api.budgetPlans.current()).tree!.buckets.find((b) => b.key === bucket.key)!;
    expect(over.spent).toBeCloseTo(line.limit * 1.1, 2);
  });

  it("another organisation's transactions never leak in", async () => {
    const me = await livePlan();
    const stranger = await newUser();
    const cat = (await me.api.budgetPlans.current()).active!.lines[0].category;
    await spend(stranger, "Theirs", 9999, cat);
    expect((await me.api.budgetPlans.current()).tracking!.totals.spent).toBe(0);
  });

  it("a very large income keeps its cents", async () => {
    const me = await newUser({ currency: "USD" });
    const income = 98_765_432.1;
    const d = await me.api.budgetPlans.startPercentPlan({ expectedIncome: income });
    await me.api.budgetPlans.activate({ id: d.id });
    const cur = await me.api.budgetPlans.current();
    const total = cur.active!.lines.reduce((s, l) => s + l.limit, 0);
    expect(Math.abs(total - income)).toBeLessThan(1);
    for (const b of cur.tree!.buckets) expect(b.amount).toBeCloseTo((income * b.percent) / 100, 1);
    const cat = cur.active!.lines[0].category;
    await spend(me, "Big", 12_345_678.91, cat);
    expect((await me.api.budgetPlans.current()).tracking!.lines.find((l) => l.category === cat)!.spent).toBe(12_345_678.91);
  });
});

describe("creating a plan end to end", () => {
  it("start, edit, confirm: every figure follows from income and percentages, and only confirming goes live", async () => {
    const me = await newUser({ currency: "USD" });
    const d = await me.api.budgetPlans.startPercentPlan({ expectedIncome: 5000 });
    expect((await me.api.budgetPlans.current()).tracking).toBeNull(); // a draft tracks nothing

    // edit: more income, a different split of Living
    const save = asSave(d);
    save.expectedIncome = 6000;
    const living = save.groups.find((g) => g.name === "Living")!;
    living.percent = 60;
    await me.api.budgetPlans.saveDraft(save);
    const edited = (await me.api.budgetPlans.current()).draft!;
    const livingNow = edited.groups.find((g) => g.name === "Living")!;
    expect(livingNow.percent).toBe(60);
    expect(edited.expectedIncome).toBe(6000);
    // the lines inside Living shrank with it; others did not move
    const before = Object.fromEntries(d.lines.map((l) => [l.category, l.limit]));
    const inLiving = (id: string | null): boolean => {
      const g = edited.groups.find((x) => x.id === id);
      return !!g && (g.id === livingNow.id || inLiving(g.parentId));
    };
    for (const l of edited.lines) {
      const was = before[l.category];
      if (!inLiving(l.groupId)) expect(l.limit).toBeCloseTo((was / 5000) * 6000, 1); // income rose 20%
    }
    expect((await me.api.budgetPlans.current()).active).toBeNull();

    await me.api.budgetPlans.activate({ id: d.id });
    const cur = await me.api.budgetPlans.current();
    expect(cur.draft).toBeNull();
    expect(cur.active!.expectedIncome).toBe(6000);
    expect(cur.tree!.buckets.find((b) => b.name === "Living")!.amount).toBeCloseTo(3600, 1);
    expect(cur.tracking!.totals.planned).toBeCloseTo(cur.active!.lines.reduce((s, l) => s + l.limit, 0), 2);
  });

  it("a refused edit leaves the live plan exactly as it was", async () => {
    const me = await livePlan();
    const snap = async () => JSON.stringify((await me.api.budgetPlans.current()).active!.lines.map((l) => [l.category, l.limit, l.percent]));
    const before = await snap();

    const draft = await me.api.budgetPlans.startEdit();
    const bad = asSave(draft);
    bad.groups.find((g) => !g.parentKey)!.percent = 150; // not allowed
    await expect(me.api.budgetPlans.saveDraft(bad)).rejects.toThrow();
    await expect(me.api.budgetPlans.activate({ id: draft.id })).resolves.toBeDefined(); // the untouched copy is valid
    // …but the refused save didn't change anything that was live before
    expect(await snap()).toBe(before);
  });

  it("confirming the same draft twice at once leaves exactly one live plan", async () => {
    const me = await newUser({ currency: "USD" });
    const d = await me.api.budgetPlans.startPercentPlan({ expectedIncome: 4000 });
    const results = await Promise.allSettled([me.api.budgetPlans.activate({ id: d.id }), me.api.budgetPlans.activate({ id: d.id })]);
    expect(results.some((r) => r.status === "fulfilled")).toBe(true);
    expect(await db.budgetPlan.count({ where: { organisationId: me.orgId, status: "ACTIVE" } })).toBe(1);
    const lines = await db.budgetPlanLine.findMany({ where: { plan: { organisationId: me.orgId, status: "ACTIVE" } } });
    const keys = lines.map((l) => key(l.category));
    expect(new Set(keys).size).toBe(keys.length); // no category tracked twice
  });

  it("an edited copy, confirmed, replaces the live plan and keeps tracking its month's spending", async () => {
    const me = await livePlan();
    const cat = (await me.api.budgetPlans.current()).active!.lines[0].category;
    await spend(me, "Before edit", 120, cat);

    const draft = await me.api.budgetPlans.startEdit();
    const save = asSave(draft);
    save.groups.find((g) => g.name === "Growth")!.percent = 5;
    await me.api.budgetPlans.saveDraft(save);
    await me.api.budgetPlans.activate({ id: draft.id });

    expect(await db.budgetPlan.count({ where: { organisationId: me.orgId, status: "ACTIVE" } })).toBe(1);
    const t = (await me.api.budgetPlans.current()).tracking!;
    expect(t.lines.find((l) => l.category === cat)!.spent).toBe(120); // same month, same spending
  });

  it("a new category typed into the plan tracks the transactions of that name, and only those", async () => {
    const me = await livePlan();
    await spend(me, "Early", 40, "Padel Club"); // before the category is in the plan: outside it
    expect((await me.api.budgetPlans.current()).tracking!.unplanned.find((u) => u.category === "Padel Club")!.spent).toBe(40);

    const draft = await me.api.budgetPlans.startEdit();
    const save = asSave(draft);
    const growth = save.groups.find((g) => g.name === "Growth")!;
    // Growth is fully split already: free ten points of its first category's share and give it to the new one
    const first = save.lines.find((l) => l.groupKey === growth.key)!;
    first.percent = first.percent! - 10;
    save.lines.push({ category: "Padel Club", limit: 0, tier: "DISCRETIONARY", groupKey: growth.key, percent: 10 });
    await me.api.budgetPlans.saveDraft(save);
    await me.api.budgetPlans.activate({ id: draft.id });

    const t = (await me.api.budgetPlans.current()).tracking!;
    expect(t.lines.find((l) => l.category === "Padel Club")!.spent).toBe(40);
    expect(t.unplanned.find((u) => u.category === "Padel Club")).toBeUndefined();
    await spend(me, "Later", 25, "padel club"); // capitals don't matter
    expect((await me.api.budgetPlans.current()).tracking!.lines.find((l) => l.category === "Padel Club")!.spent).toBe(65);
  });
});

describe("the next month", () => {
  it("last month's spending stops counting, and this month's starts from zero", async () => {
    const me = await livePlan();
    const cat = (await me.api.budgetPlans.current()).active!.lines[0].category;
    await me.api.pfCycles.setStart({ startDate: addDays(localToday(), -20) });
    await spend(me, "Old", 300, cat, addDays(localToday(), -10));
    // the plan must have started with that month for the spending to count
    await me.api.budgetPlans.rollOver({});
    expect((await me.api.budgetPlans.current()).tracking!.lines.find((l) => l.category === cat)!.spent).toBe(300);

    await me.api.pfCycles.close({});
    const r = await me.api.budgetPlans.rollOver({});
    expect(r).toBeDefined();
    const t = (await me.api.budgetPlans.current()).tracking!;
    expect(t.lines.find((l) => l.category === cat)!.spent).toBe(0);
    await spend(me, "New", 55, cat);
    expect((await me.api.budgetPlans.current()).tracking!.lines.find((l) => l.category === cat)!.spent).toBe(55);
  });

  it("rolling over twice at once makes one new plan, not two", async () => {
    const me = await livePlan();
    await me.api.pfCycles.setStart({ startDate: addDays(localToday(), -12) });
    await me.api.pfCycles.close({});
    const results = await Promise.allSettled([me.api.budgetPlans.rollOver({}), me.api.budgetPlans.rollOver({})]);
    expect(results.some((r) => r.status === "fulfilled")).toBe(true);
    expect(await db.budgetPlan.count({ where: { organisationId: me.orgId, status: "ACTIVE" } })).toBe(1);
  });
});

describe("spending filed under a category the plan doesn't track", () => {
  it("shows outside the plan, and moving it makes the budget count it (Petrol -> Fuel & Gas)", async () => {
    const me = await livePlan();
    const fuel = "Fuel & Gas";
    await spend(me, "Fuel Station", 6900, "Petrol");
    await spend(me, "Car", 14000, "petrol "); // different capitals and a stray space
    await spend(me, "Old fuel", 111, "Petrol", addDays(localToday(), -90)); // an earlier month stays as it was

    const before = (await me.api.budgetPlans.current()).tracking!;
    expect(before.lines.find((l) => l.category === fuel)!.spent).toBe(0);
    expect(before.unplanned.find((u) => key(u.category) === "petrol")!.spent).toBe(20900);

    const r = await me.api.budgetPlans.moveSpending({ from: "Petrol", to: "fuel & gas" });
    expect(r.moved).toBe(2);
    const after = (await me.api.budgetPlans.current()).tracking!;
    expect(after.lines.find((l) => l.category === fuel)!.spent).toBe(20900);
    expect(after.unplanned.find((u) => key(u.category) === "petrol")).toBeUndefined();
    // the whole month's total is unchanged: nothing lost, nothing counted twice
    expect(after.totals.spent).toBe(before.totals.spent);
    // the old month's row was not touched
    expect(await db.statementTransaction.count({ where: { organisationId: me.orgId, category: "Petrol" } })).toBe(1);
  });

  it("refuses to move into something the plan doesn't track, or onto itself, and changes nothing", async () => {
    const me = await livePlan();
    await spend(me, "Fuel Station", 500, "Petrol");
    await expect(me.api.budgetPlans.moveSpending({ from: "Petrol", to: "Nonexistent Line" })).rejects.toThrow(/isn't a category your plan tracks/);
    await expect(me.api.budgetPlans.moveSpending({ from: "Fuel & Gas", to: "fuel & gas" })).rejects.toThrow(/already/);
    expect((await me.api.budgetPlans.current()).tracking!.unplanned.find((u) => key(u.category) === "petrol")!.spent).toBe(500);
  });

  it("only moves your own organisation's spending", async () => {
    const me = await livePlan();
    const stranger = await newUser();
    await spend(stranger, "Theirs", 777, "Petrol");
    expect((await me.api.budgetPlans.moveSpending({ from: "Petrol", to: "Fuel & Gas" })).moved).toBe(0);
    expect(await db.statementTransaction.count({ where: { organisationId: stranger.orgId, category: "Petrol" } })).toBe(1);
  });

  it("has nothing to move for a plan that isn't live", async () => {
    const me = await newUser();
    await expect(me.api.budgetPlans.moveSpending({ from: "A", to: "B" })).rejects.toThrow(/no live plan/i);
  });
});
