// QA: the multi-level (percentage) budget — buckets of income, categories inside them,
// and the transaction categories that get tracked — against a real Postgres.
import { describe, it, expect, beforeAll } from "vitest";
import { db, iso, newUser, today, type QaUser } from "./harness";
import { planForEditing } from "@/server/services/plan-editing";
import { executeToolCall } from "@/server/services/chat.service";
import { addDays, localToday } from "@/server/services/pf-cycle.service";

let u: QaUser;
let other: QaUser;

beforeAll(async () => {
  u = await newUser({ currency: "USD" });
  other = await newUser();
});

const spend = (who: QaUser, merchantName: string, amount: number, category: string, date = iso(today())) =>
  who.api.statementTransactions.create({ date, description: merchantName, merchantName, amount, type: "DEBIT", category });

/** A live plan the way plans were stored before the percentage layout: lines only, no groups. */
const flatActive = (me: QaUser, income: number, savings: number, lines: [string, number, "ESSENTIAL" | "FLEXIBLE" | "DISCRETIONARY"][]) =>
  db.budgetPlan.create({
    data: {
      organisationId: me.orgId,
      periodStart: new Date(iso(today())),
      expectedIncome: income,
      savingsTarget: savings,
      status: "ACTIVE",
      source: "MANUAL",
      lines: { create: lines.map(([category, limit, tier], i) => ({ category, limitAmount: limit, tier, sortOrder: i })) },
    },
  });

type Draft = Awaited<ReturnType<QaUser["api"]["budgetPlans"]["startPercentPlan"]>>;
/** A stored draft, back in the shape saveDraft takes (stored ids stand in for client keys). */
const asSave = (d: Draft) => ({
  id: d.id,
  expectedIncome: d.expectedIncome,
  savingsTarget: d.savingsTarget,
  groups: d.groups.map((g) => ({ key: g.id, parentKey: g.parentId, name: g.name, percent: g.percent, payFirst: g.payFirst })),
  lines: d.lines.map((l) => ({ category: l.category, limit: l.limit, tier: l.tier, groupKey: l.groupId, percent: l.percent })),
});

describe("starting from the balanced split", () => {
  it("makes a draft whose amounts come from income, with nothing tracked until it is confirmed", async () => {
    const me = await newUser();
    const draft = await me.api.budgetPlans.startPercentPlan({ expectedIncome: 100_000 });
    expect(draft.status).toBe("DRAFT");
    const buckets = draft.groups.filter((g) => !g.parentId);
    expect(buckets.map((g) => [g.name, g.percent, g.payFirst])).toEqual([
      ["Living", 70, false],
      ["Growth", 10, false],
      ["Investing", 10, true],
      ["Giving", 5, true],
      ["Self-development", 5, false],
    ]);
    // Living 70% → Housing 30% of that → Rent 100% of that.
    expect(draft.lines.find((l) => l.category === "Rent & Mortgage")!.limit).toBe(21_000);
    expect(draft.lines.find((l) => l.category === "Charity & Donations")!.limit).toBe(5_000);
    const total = draft.lines.reduce((s, l) => s + l.limit, 0);
    expect(Math.abs(total - 100_000)).toBeLessThan(1);

    const cur = await me.api.budgetPlans.current();
    expect(cur.draft?.id).toBe(draft.id);
    expect(cur.tree).toBeNull();
  });

  it("needs an income to split", async () => {
    await expect(u.api.budgetPlans.startPercentPlan({ expectedIncome: 0 })).rejects.toThrow(/income/i);
  });

  it("replaces an older draft", async () => {
    const me = await newUser();
    const first = await me.api.budgetPlans.startPercentPlan({ expectedIncome: 1000 });
    const second = await me.api.budgetPlans.startPercentPlan({ expectedIncome: 2000 });
    expect(await db.budgetPlan.findUnique({ where: { id: first.id } })).toBeNull();
    expect((await me.api.budgetPlans.current()).draft?.id).toBe(second.id);
  });
});

describe("editing the split", () => {
  it("recomputes limits when a percentage or the income changes", async () => {
    const me = await newUser();
    const d = await me.api.budgetPlans.startPercentPlan({ expectedIncome: 1000 });
    const save = asSave(d);
    const living = save.groups.find((g) => g.name === "Living")!;
    living.percent = 60;
    save.groups.find((g) => g.name === "Growth")!.percent = 20;
    save.expectedIncome = 2000;
    const out = await me.api.budgetPlans.saveDraft(save);
    expect(out.expectedIncome).toBe(2000);
    expect(out.groups.find((g) => g.name === "Living")!.percent).toBe(60);
    // 2000 × 60% × 30% × 100%
    expect(out.lines.find((l) => l.category === "Rent & Mortgage")!.limit).toBe(360);
    expect(out.lines.find((l) => l.category === "Professional Services")!.limit).toBe(200);
  });

  it("a line can be a fixed amount inside a group", async () => {
    const me = await newUser();
    const d = await me.api.budgetPlans.startPercentPlan({ expectedIncome: 1000 });
    const save = asSave(d);
    const rent = save.lines.find((l) => l.category === "Rent & Mortgage")!;
    rent.percent = null;
    rent.limit = 150;
    const out = await me.api.budgetPlans.saveDraft(save);
    const stored = out.lines.find((l) => l.category === "Rent & Mortgage")!;
    expect([stored.limit, stored.percent]).toEqual([150, null]);
  });

  it("refuses buckets above 100%, a category split past its bucket, and repeated categories", async () => {
    const me = await newUser();
    const d = await me.api.budgetPlans.startPercentPlan({ expectedIncome: 1000 });

    const tooMuch = asSave(d);
    tooMuch.groups.find((g) => g.name === "Growth")!.percent = 40;
    await expect(me.api.budgetPlans.saveDraft(tooMuch)).rejects.toThrow(/add up to 130%/);

    const overSplit = asSave(d);
    overSplit.groups.find((g) => g.name === "Housing")!.percent = 80;
    await expect(me.api.budgetPlans.saveDraft(overSplit)).rejects.toThrow(/"Living" is split into more than it has/);

    const twice = asSave(d);
    twice.lines.push({ category: "groceries", limit: 5, tier: "FLEXIBLE", groupKey: null, percent: null });
    await expect(me.api.budgetPlans.saveDraft(twice)).rejects.toThrow(/appears twice/);

    // Nothing above was half-saved.
    const cur = (await me.api.budgetPlans.current()).draft!;
    expect(cur.lines.find((l) => l.category === "Rent & Mortgage")!.limit).toBe(210);
  });

  it("will not start a plan with a bucket nothing can be tracked under", async () => {
    const me = await newUser();
    const d = await me.api.budgetPlans.startPercentPlan({ expectedIncome: 1000 });
    const save = asSave(d);
    const giving = save.groups.find((g) => g.name === "Giving")!;
    save.lines = save.lines.filter((l) => l.groupKey !== giving.key);
    await me.api.budgetPlans.saveDraft(save); // fine while it is still a draft
    await expect(me.api.budgetPlans.activate({ id: d.id })).rejects.toThrow(/"Giving" has no categories/);
    expect((await me.api.budgetPlans.current()).active).toBeNull();
  });
});

describe("tracking every transaction through the levels", () => {
  it("rolls spending up from subcategory to category to bucket, and shows what is outside the plan", async () => {
    const me = await newUser({ currency: "USD" });
    const d = await me.api.budgetPlans.startPercentPlan({ expectedIncome: 10_000 });
    await me.api.budgetPlans.activate({ id: d.id });

    await spend(me, "Metro", 400, "Groceries");
    await spend(me, "Corner Cafe", 100, "Restaurants & Cafes");
    await spend(me, "Landlord", 3000, "Rent & Mortgage");
    await spend(me, "Mosque", 200, "Charity & Donations");
    await spend(me, "Arcade", 55, "Parking"); // no line anywhere

    const cur = await me.api.budgetPlans.current();
    const tree = cur.tree!;
    expect(tree).not.toBeNull();

    const living = tree.buckets.find((b) => b.name === "Living")!;
    expect(living.amount).toBe(7000);
    expect(living.spent).toBe(3500);
    expect(living.remaining).toBe(3500);
    expect(living.actualPercent).toBe(35);
    const food = living.children.find((c) => c.name === "Food & Dining")!;
    expect(food.amount).toBe(1540); // 22% of 7000
    expect(food.spent).toBe(500);
    expect(food.lines.map((l) => [l.category, l.spent, l.limit])).toEqual([
      ["Groceries", 400, 1078],
      ["Restaurants & Cafes", 100, 462],
    ]);
    expect(tree.buckets.find((b) => b.name === "Giving")!.spent).toBe(200);

    expect(tree.setAside).toBe(1500); // Investing 10% + Giving 5%
    expect(tree.spendable).toBe(8500);
    expect(tree.unallocatedPercent).toBe(0);
    expect(cur.tracking!.unplanned.map((x) => [x.category, x.spent])).toEqual([["Parking", 55]]);
    // The overall totals still add up with the flat tracking.
    expect(cur.tracking!.totals.spent).toBe(3755);
  });

  it("does not count excluded transactions or another user's", async () => {
    const me = await newUser();
    const d = await me.api.budgetPlans.startPercentPlan({ expectedIncome: 1000 });
    await me.api.budgetPlans.activate({ id: d.id });
    await spend(other, "Someone else", 999, "Groceries");
    const t = await spend(me, "Metro", 50, "Groceries");
    expect((await me.api.budgetPlans.current()).tree!.buckets[0].spent).toBe(50);
    await db.statementTransaction.update({ where: { id: t.id }, data: { isExcluded: true } });
    expect((await me.api.budgetPlans.current()).tree!.buckets[0].spent).toBe(0);
  });
});

describe("the next month and chat edits keep the structure", () => {
  it("rolling over keeps the buckets, and follows a new income through the percentages", async () => {
    const me = await newUser();
    const d = await me.api.budgetPlans.startPercentPlan({ expectedIncome: 1000 });
    await me.api.budgetPlans.activate({ id: d.id });
    await me.api.pfCycles.setStart({ startDate: addDays(localToday(), -10) });
    await me.api.pfCycles.close({});
    await me.api.budgetPlans.rollOver({ expectedIncome: 2000 });

    const cur = await me.api.budgetPlans.current();
    expect(cur.needsRollover).toBe(false);
    expect(cur.active!.expectedIncome).toBe(2000);
    expect(cur.active!.groups).toHaveLength(d.groups.length);
    expect(cur.active!.lines.find((l) => l.category === "Rent & Mortgage")!.limit).toBe(420); // 2000 × 21%
    expect(cur.tree!.buckets.find((b) => b.name === "Living")!.amount).toBe(1400);
    expect(cur.tree!.buckets.find((b) => b.name === "Investing")!.payFirst).toBe(true);
  });

  it("a carried-over leftover turns that one line into a fixed amount and leaves the rest on percentages", async () => {
    const me = await newUser();
    const d = await me.api.budgetPlans.startPercentPlan({ expectedIncome: 1000 });
    // Leave 10% of Food & Dining unassigned: a leftover is only carried into a category that has room for it.
    const save = asSave(d);
    save.lines.find((l) => l.category === "Groceries")!.percent = 60;
    await me.api.budgetPlans.saveDraft(save);
    await me.api.budgetPlans.activate({ id: d.id });
    await me.api.pfCycles.setStart({ startDate: addDays(localToday(), -10) });
    await spend(me, "Cafe", 10, "Restaurants & Cafes", addDays(localToday(), -5));
    await me.api.pfCycles.close({});
    const r = await me.api.budgetPlans.rollOver({ carry: true });
    expect(r.notes.join(" ")).toMatch(/Restaurants & Cafes: \+/);
    const lines = (await me.api.budgetPlans.current()).active!.lines;
    const cafe = lines.find((l) => l.category === "Restaurants & Cafes")!;
    expect(cafe.percent).toBeNull();
    expect(cafe.limit).toBeGreaterThan(46.2); // 1000 × 70% × 22% × 30%, plus what was left over (up to the room there)
    expect(cafe.limit).toBeLessThanOrEqual(46.2 + 15.4 + 0.01); // never more than the 10% of Food & Dining that was free
    expect(lines.find((l) => l.category === "Rent & Mortgage")!.percent).toBe(100);
  });

  it("a chat edit to a line keeps it in its category, as a fixed amount if the number changed", async () => {
    const me = await newUser();
    const d = await me.api.budgetPlans.startPercentPlan({ expectedIncome: 1000 });
    await me.api.budgetPlans.activate({ id: d.id });
    const { basis } = await planForEditing(db, me.orgId);
    const cur = (await me.api.budgetPlans.current()).active!;
    const lines = cur.lines.map((l) => ({
      category: l.category,
      limit: l.category === "Groceries" ? 100 : l.limit,
      tier: l.tier,
      rationale: null,
      maxPerWeek: null,
    }));
    await me.api.budgetPlans.applyPanel({ basis, expectedIncome: 1000, savingsTarget: 0, lines, start: true });
    const now = (await me.api.budgetPlans.current()).active!;
    const groceries = now.lines.find((l) => l.category === "Groceries")!;
    expect([groceries.limit, groceries.percent]).toEqual([100, null]);
    expect(groceries.groupId).not.toBeNull();
    expect(now.lines.find((l) => l.category === "Rent & Mortgage")!.percent).toBe(100);
    expect(now.groups).toHaveLength(d.groups.length);
    const living = (await me.api.budgetPlans.current()).tree!.buckets.find((b) => b.name === "Living")!;
    expect(living.children.find((c) => c.name === "Food & Dining")!.lines.map((l) => l.category)).toContain("Groceries");
  });
});

describe("the chat adjusts categories, and only that", () => {
  const live = async (income = 10_000) => {
    const me = await newUser();
    const d = await me.api.budgetPlans.startPercentPlan({ expectedIncome: income });
    await me.api.budgetPlans.activate({ id: d.id });
    const call = (tool: string, args: Record<string, unknown>) => executeToolCall(db, me.orgId, me.userId, { tool, args });
    return { me, d, call };
  };
  const line = async (me: QaUser, category: string) => (await me.api.budgetPlans.current()).active!.lines.find((l) => l.category === category)!;

  it("list_budgets shows the split so the model can name things", async () => {
    const { call } = await live();
    const r = await call("list_budgets", {});
    const split = (r.data as { split: { buckets: { name: string; amount: number; categories: { name: string; tracked: { category: string }[] }[] }[] } }).split;
    expect(split.buckets.map((b) => b.name)).toEqual(["Living", "Growth", "Investing", "Giving", "Self-development"]);
    expect(split.buckets[0].amount).toBe(7000);
    expect(split.buckets[0].categories.find((c) => c.name === "Food & Dining")!.tracked.map((t) => t.category)).toEqual(["Groceries", "Restaurants & Cafes"]);
  });

  it("moves share between two categories, and the tracking follows", async () => {
    const { me, call } = await live();
    await spend(me, "Metro", 100, "Groceries");
    const r = await call("set_budget_share", { name: "Groceries", percent: 80, takeFrom: "Restaurants & Cafes" });
    expect(r.success).toBe(true);
    expect((r.data as { summary: string }).summary).toMatch(/Groceries 70% → 80% \(1078 → 1232\); Restaurants & Cafes 30% → 20%/);
    expect((await line(me, "Groceries")).limit).toBe(1232);
    expect((await line(me, "Restaurants & Cafes")).limit).toBe(308);
    const food = (await me.api.budgetPlans.current()).tree!.buckets[0].children.find((c) => c.name === "Food & Dining")!;
    expect(food.amount).toBe(1540); // the category itself did not move
    expect(food.lines.find((l) => l.category === "Groceries")!.spent).toBe(100);
  });

  it("a bucket's share changes everything under it", async () => {
    const { me, call } = await live();
    await call("set_budget_share", { name: "Growth", percent: 8 });
    expect((await line(me, "Professional Services")).limit).toBe(400); // 10000 × 8% × 50%
  });

  it("refuses what would break the plan, changes nothing, and says why", async () => {
    const { me, call } = await live();
    const r = await call("set_budget_share", { name: "Growth", percent: 40 });
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/add up to 130%/);
    expect((await me.api.budgetPlans.current()).active!.groups.find((g) => g.name === "Growth")!.percent).toBe(10);
    expect((await call("set_budget_share", { name: "Pets", percent: 3 })).error).toMatch(/Couldn't find "Pets"/);
  });

  it("adds and removes a tracked category", async () => {
    const { me, call } = await live();
    const add = await call("add_budget_line", { category: "Parking", group: "Transport", percent: 10, takeFrom: "Fuel & Gas" });
    expect(add.success).toBe(true);
    expect((await line(me, "Parking")).limit).toBe(84);
    await spend(me, "Garage", 20, "Parking");
    const tr = (await me.api.budgetPlans.current()).tree!;
    expect(tr.buckets[0].children.find((c) => c.name === "Transport")!.lines.find((l) => l.category === "Parking")!.spent).toBe(20);

    const rm = await call("remove_budget_line", { category: "Parking" });
    expect(rm.success).toBe(true);
    expect((await me.api.budgetPlans.current()).active!.lines.some((l) => l.category === "Parking")).toBe(false);
    expect((await call("remove_budget_line", { category: "Charity & Donations" })).error).toMatch(/no categories/);
  });

  it("an amount asked for with set_budget is a fixed amount, not a stale percentage", async () => {
    const { me, call } = await live();
    await call("set_budget", { category: "Groceries", limitAmount: 900 });
    const g = await line(me, "Groceries");
    expect([g.limit, g.percent]).toEqual([900, null]);
    // A later save or rollover must not snap it back to the percentage.
    const d = await me.api.budgetPlans.startEdit();
    expect(d.lines.find((l) => l.category === "Groceries")!.limit).toBe(900);
  });

  it("renames and creates categories through the chat, with tracking following", async () => {
    const { me, call } = await live();
    const rn = await call("rename_budget_group", { name: "Food & Dining", newName: "Eating" });
    expect(rn.success).toBe(true);
    expect((rn.data as { summary: string }).summary).toBe("Food & Dining renamed to Eating");
    const add = await call("add_budget_group", { name: "Pets", parent: "Living", category: "Pet Care", percent: 4, takeFrom: "Everyday extras" });
    expect(add.success).toBe(true);
    await spend(me, "Vet", 150, "Pet Care");
    const living = (await me.api.budgetPlans.current()).tree!.buckets[0];
    expect(living.children.map((c) => c.name)).toContain("Eating");
    const pets = living.children.find((c) => c.name === "Pets")!;
    expect([pets.amount, pets.spent, pets.lines[0].category]).toEqual([280, 150, "Pet Care"]);
    const main = await call("add_budget_group", { name: "Fun", category: "Entertainment", percent: 5, takeFrom: "Growth" });
    expect(main.success).toBe(true);
    const tree = (await me.api.budgetPlans.current()).tree!;
    expect(tree.buckets.map((b) => b.name)).toContain("Fun");
    expect(tree.buckets.find((b) => b.name === "Growth")!.percent).toBe(5);
  });

  it("a flat plan, live or draft, is converted to the percentage layout with every limit kept", async () => {
    const me = await newUser();
    await flatActive(me, 5000, 500, [["Groceries", 600, "ESSENTIAL"], ["Restaurants & Cafes", 250.5, "FLEXIBLE"]]);
    expect((await me.api.budgetPlans.current()).tree).toBeNull();

    const r = await me.api.budgetPlans.convertFlat();
    expect(r.converted).toBe(1);
    const cur = await me.api.budgetPlans.current();
    expect(cur.tree!.buckets.map((b) => [b.name, b.amount])).toEqual([["Essentials", 600], ["Flexible", 250.5]]);
    expect(cur.active!.lines.map((l) => [l.category, l.limit])).toEqual([["Groceries", 600], ["Restaurants & Cafes", 250.5]]);
    expect((await me.api.budgetPlans.convertFlat()).converted).toBe(0); // nothing left to convert

    // Tracking keeps working, and the converted plan can be edited like any other.
    await spend(me, "Metro", 100, "Groceries");
    expect((await me.api.budgetPlans.current()).tree!.buckets[0].spent).toBe(100);
    const d = await me.api.budgetPlans.startEdit();
    expect(d.groups).toHaveLength(2);
  });

  it("a flat draft that is over its income is converted with the income raised to fit", async () => {
    const me = await newUser();
    const d = await me.api.budgetPlans.startBlank({ expectedIncome: 100 });
    await me.api.budgetPlans.saveDraft({ id: d.id, expectedIncome: 100, savingsTarget: 0, lines: [{ category: "Groceries", limit: 400, tier: "ESSENTIAL" }] });
    await me.api.budgetPlans.convertFlat();
    const cur = await me.api.budgetPlans.current();
    expect(cur.draft!.expectedIncome).toBe(400);
    expect(cur.draft!.groups).toHaveLength(1);
  });

  it("a savings target that doesn't fit is refused with the numbers, and lowering it lets the plan start", async () => {
    const me = await newUser();
    const flat = await me.api.budgetPlans.startBlank({ expectedIncome: 1000 });
    await me.api.budgetPlans.saveDraft({ id: flat.id, expectedIncome: 1000, savingsTarget: 300, lines: [{ category: "Groceries", limit: 600, tier: "ESSENTIAL" }] });
    await me.api.budgetPlans.activate({ id: flat.id });
    await me.api.budgetPlans.convertFlat();
    const d = await me.api.budgetPlans.startEdit();
    expect(d.savingsTarget).toBe(300); // carried over from the flat plan, and shown in the editor
    const save = asSave(d);
    save.groups[0].percent = 90;
    save.lines[0].limit = 900; // 900 + the 300 target is more than 1000
    await me.api.budgetPlans.saveDraft(save);
    await expect(me.api.budgetPlans.activate({ id: d.id })).rejects.toThrow(/limits \(900\) plus your savings target \(300\) come to 1200.*lower the savings target/i);
    await me.api.budgetPlans.saveDraft({ ...save, savingsTarget: 100 });
    await me.api.budgetPlans.activate({ id: d.id });
    expect((await me.api.budgetPlans.current()).active!.savingsTarget).toBe(100);
  });

  it("a plan that goes live is split at once, from the editor, the chat panel or the old budgets", async () => {
    const me = await newUser();
    const d = await me.api.budgetPlans.startBlank({ expectedIncome: 1000 });
    await me.api.budgetPlans.saveDraft({ id: d.id, expectedIncome: 1000, savingsTarget: 0, lines: [{ category: "Groceries", limit: 400, tier: "ESSENTIAL" }] });
    await me.api.budgetPlans.activate({ id: d.id });
    const cur = await me.api.budgetPlans.current();
    expect(cur.tree!.buckets.map((b) => b.name)).toEqual(["Essentials"]); // no convertFlat needed
    expect(cur.active!.lines[0].limit).toBe(400);

    const legacy = await newUser();
    await legacy.api.budgets.create({ name: "Food", category: "Groceries", limitAmount: 400 });
    await legacy.api.budgetPlans.importLegacy();
    const imp = await legacy.api.budgetPlans.current();
    expect(imp.tree!.buckets[0].amount).toBe(400);
    expect((await legacy.api.budgetPlans.convertFlat()).converted).toBe(0);

    const panel = await newUser();
    await panel.api.budgetPlans.applyPanel({
      basis: (await planForEditing(db, panel.orgId)).basis,
      expectedIncome: 2000,
      savingsTarget: 0,
      lines: [{ category: "Groceries", limit: 500, tier: "ESSENTIAL" }],
      start: true,
    });
    expect((await panel.api.budgetPlans.current()).tree!.buckets[0].name).toBe("Essentials");
  });

  it("rolling a converted plan over to a lower income grows its main category to hold the fixed amounts", async () => {
    const me = await newUser();
    const d = await me.api.budgetPlans.startBlank({ expectedIncome: 1000 });
    await me.api.budgetPlans.saveDraft({ id: d.id, expectedIncome: 1000, savingsTarget: 0, lines: [{ category: "Groceries", limit: 600, tier: "ESSENTIAL" }, { category: "Dine Out", limit: 100, tier: "FLEXIBLE" }] });
    await me.api.budgetPlans.activate({ id: d.id });
    await me.api.pfCycles.setStart({ startDate: addDays(localToday(), -10) });
    await me.api.pfCycles.close({});
    const r = await me.api.budgetPlans.rollOver({ expectedIncome: 800 });
    expect(r.notes.join(" ")).toMatch(/Essentials.* made bigger/);
    const cur = await me.api.budgetPlans.current();
    const ess = cur.tree!.buckets.find((b) => b.name === "Essentials")!;
    expect(ess.amount).toBeGreaterThanOrEqual(600); // it still holds Groceries
    expect(cur.active!.lines.find((l) => l.category === "Groceries")!.limit).toBe(600);
  });

  it("a rollover that can't fit says why and leaves the live plan alone", async () => {
    const me = await newUser();
    const d = await me.api.budgetPlans.startBlank({ expectedIncome: 1000 });
    await me.api.budgetPlans.saveDraft({ id: d.id, expectedIncome: 1000, savingsTarget: 0, lines: [{ category: "Groceries", limit: 600, tier: "ESSENTIAL" }, { category: "Rent & Mortgage", limit: 300, tier: "ESSENTIAL" }] });
    await me.api.budgetPlans.activate({ id: d.id });
    await me.api.pfCycles.setStart({ startDate: addDays(localToday(), -10) });
    await me.api.pfCycles.close({});
    await expect(me.api.budgetPlans.rollOver({ expectedIncome: 500 })).rejects.toThrow(/raise the income/i);
    expect((await me.api.budgetPlans.current()).needsRollover).toBe(true); // still the old month's plan
  });

  it("a plan that isn't split yet, or no plan, gets a clear refusal", async () => {
    const me = await newUser();
    const call = (args: Record<string, unknown>) => executeToolCall(db, me.orgId, me.userId, { tool: "set_budget_share", args });
    expect((await call({ name: "Groceries", percent: 5 })).error).toMatch(/don't have a live budget plan/);
    await flatActive(me, 1000, 0, [["Groceries", 300, "ESSENTIAL"]]);
    expect((await call({ name: "Groceries", percent: 5 })).error).toMatch(/isn't split into main categories/);
  });

  it("the AI cannot draft a new plan over a split one", async () => {
    const { me } = await live();
    await expect(me.api.budgetPlans.generate({ instructions: "cut everything" })).rejects.toThrow(/split by percentage/);
    await expect(me.api.budgetPlans.generate({ instructions: "x", adjust: true })).rejects.toThrow(/Edit plan/);
  });

  it("Edit plan opens a copy with the same structure; confirming it replaces the live plan", async () => {
    const { me, d } = await live();
    const draft = await me.api.budgetPlans.startEdit();
    expect(draft.status).toBe("DRAFT");
    expect(draft.groups.map((g) => [g.name, g.percent])).toEqual(d.groups.map((g) => [g.name, g.percent]));
    expect(draft.lines.map((l) => [l.category, l.limit])).toEqual(d.lines.map((l) => [l.category, l.limit]));
    const save = asSave(draft);
    save.groups.find((g) => g.name === "Growth")!.percent = 5;
    await me.api.budgetPlans.saveDraft(save);
    await me.api.budgetPlans.activate({ id: draft.id });
    const cur = await me.api.budgetPlans.current();
    expect(cur.draft).toBeNull();
    expect(cur.tree!.buckets.find((b) => b.name === "Growth")!.amount).toBe(500);
    await expect(newUser().then((o) => o.api.budgetPlans.startEdit())).rejects.toThrow(/no live plan/);
  });
});
