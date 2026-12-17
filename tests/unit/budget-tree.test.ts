import { describe, it, expect } from "vitest";
import { CATEGORY_NAMES } from "@/lib/categories";
import {
  balancedTemplate,
  flatToTree,
  growToHoldFixed,
  resolveTree,
  rollupTree,
  type TreeGroupInput,
} from "@/server/services/budget-tree";
import { trackPlan, type PlanInput, type SpendRow } from "@/server/services/budget-plan.service";

const g = (key: string, parentKey: string | null, name: string, percent: number, payFirst = false): TreeGroupInput => ({
  key,
  parentKey,
  name,
  percent,
  payFirst,
});
const line = (category: string, groupKey: string | null, percent: number | null, limit = 0) => ({
  category,
  groupKey,
  percent,
  limit,
  tier: "FLEXIBLE" as const,
});

describe("resolveTree", () => {
  it("turns percentages into amounts at every level, from income down", () => {
    const r = resolveTree(
      100_000,
      [g("living", null, "Living", 70), g("food", "living", "Food", 50)],
      [line("Groceries", "food", 60), line("Restaurants & Cafes", "food", 40)]
    );
    expect(r.errors).toEqual([]);
    expect(r.groups.map((x) => [x.name, x.amount])).toEqual([
      ["Living", 70_000],
      ["Food", 35_000],
    ]);
    expect(r.lines.map((l) => [l.category, l.limit])).toEqual([
      ["Groceries", 21_000],
      ["Restaurants & Cafes", 14_000],
    ]);
  });

  it("keeps a fixed amount as is, and counts it against its group", () => {
    const r = resolveTree(1000, [g("a", null, "Bills", 50)], [line("Rent & Mortgage", "a", null, 300), line("Water & Waste", "a", 40)]);
    expect(r.errors).toEqual([]);
    expect(r.lines.map((l) => l.limit)).toEqual([300, 200]);
    const over = resolveTree(1000, [g("a", null, "Bills", 50)], [line("Rent & Mortgage", "a", null, 600)]);
    expect(over.errors.join(" ")).toMatch(/Bills/);
  });

  it("rounds to cents", () => {
    const r = resolveTree(1000, [g("a", null, "A", 33.3333)], [line("Groceries", "a", 100)]);
    expect(r.lines[0].limit).toBe(333.33);
  });

  it("rejects buckets that add up to more than 100%", () => {
    const r = resolveTree(1000, [g("a", null, "A", 60), g("b", null, "B", 50)], [line("Groceries", "a", 100), line("Parking", "b", 100)]);
    expect(r.errors.join(" ")).toMatch(/110%/);
  });

  it("allows buckets to add up to less than 100%", () => {
    const r = resolveTree(1000, [g("a", null, "A", 60)], [line("Groceries", "a", 100)]);
    expect(r.errors).toEqual([]);
  });

  it("rejects a group split into more than all of itself", () => {
    const r = resolveTree(1000, [g("a", null, "A", 50), g("b", "a", "B", 70)], [line("Groceries", "b", 100), line("Parking", "a", 50)]);
    expect(r.errors.join(" ")).toMatch(/"A"/);
  });

  it("rejects repeated names, repeated categories and nesting deeper than two levels", () => {
    expect(resolveTree(1000, [g("a", null, "A", 10), g("b", null, "A", 10)], []).errors.join(" ")).toMatch(/"A" appears twice/);
    expect(
      resolveTree(1000, [g("a", null, "A", 50)], [line("Groceries", "a", 50), line("groceries", "a", 50)]).errors.join(" ")
    ).toMatch(/Groceries/);
    expect(
      resolveTree(1000, [g("a", null, "A", 50), g("b", "a", "B", 50), g("c", "b", "C", 50)], []).errors.join(" ")
    ).toMatch(/too deep/);
  });

  it("rejects percentages outside 0–100 and a percent line with no group", () => {
    expect(resolveTree(1000, [g("a", null, "A", 120)], []).errors.length).toBeGreaterThan(0);
    expect(resolveTree(1000, [], [line("Groceries", null, 50)]).errors.join(" ")).toMatch(/Groceries/);
  });

  it("flags a bucket or category with nothing to track under it, separately from real errors", () => {
    const r = resolveTree(1000, [g("a", null, "Living", 70), g("b", "a", "Food", 100), g("c", null, "Giving", 5)], [line("Groceries", "b", 100)]);
    expect(r.errors).toEqual([]);
    expect(r.incomplete.join(" ")).toMatch(/Giving/);
    expect(r.incomplete.join(" ")).not.toMatch(/Food/);
  });

  it("leaves lines outside any group untouched", () => {
    const r = resolveTree(1000, [], [line("Pets", null, null, 40)]);
    expect(r.errors).toEqual([]);
    expect(r.lines[0].limit).toBe(40);
  });
});

describe("balancedTemplate", () => {
  const t = balancedTemplate();
  const tops = t.groups.filter((x) => !x.parentKey);

  it("is the 70 / 10 / 10 / 5 / 5 split, with investing and giving set aside on payday", () => {
    expect(tops.map((x) => [x.name, x.percent, x.payFirst])).toEqual([
      ["Living", 70, false],
      ["Growth", 10, false],
      ["Investing", 10, true],
      ["Giving", 5, true],
      ["Self-development", 5, false],
    ]);
  });

  it("splits every group completely, and every line is a real category used once", () => {
    for (const grp of t.groups) {
      const inside =
        t.groups.filter((x) => x.parentKey === grp.key).reduce((s, x) => s + x.percent, 0) +
        t.lines.filter((l) => l.groupKey === grp.key).reduce((s, l) => s + (l.percent ?? 0), 0);
      expect(inside, grp.name).toBeCloseTo(100, 6);
    }
    const names = t.lines.map((l) => l.category);
    expect(new Set(names).size).toBe(names.length);
    for (const n of names) expect(CATEGORY_NAMES as readonly string[]).toContain(n);
  });

  it("resolves cleanly for any income, with a line under every group", () => {
    const r = resolveTree(120_000, t.groups, t.lines);
    expect(r.errors).toEqual([]);
    expect(r.incomplete).toEqual([]);
    expect(r.groups.find((x) => x.name === "Living")?.amount).toBe(84_000);
    expect(r.lines.reduce((s, l) => s + l.limit, 0)).toBeCloseTo(120_000, 0);
  });
});

describe("rollupTree", () => {
  const income = 1000;
  const groups = [g("living", null, "Living", 70), g("food", "living", "Food", 50), g("give", null, "Giving", 10, true)];
  const lines = [line("Groceries", "food", 60), line("Restaurants & Cafes", "food", 40), line("Rent & Mortgage", "living", 50), line("Charity & Donations", "give", 100)];
  const resolved = resolveTree(income, groups, lines);
  const plan: PlanInput = {
    periodStart: "2026-12-01",
    expectedDays: 30,
    expectedIncome: income,
    savingsTarget: 0,
    lines: resolved.lines.map((l) => ({ category: l.category, limit: l.limit, tier: l.tier })),
  };
  const spend = (category: string, amount: number): SpendRow => ({ date: "2026-12-05", merchant: "x", category, amount });
  const tracked = (rows: SpendRow[]) => trackPlan(plan, rows, "2026-12-10");
  const roll = (rows: SpendRow[]) => rollupTree(resolved.groups, resolved.lines, tracked(rows), income);

  it("adds each transaction to its subcategory, category and bucket", () => {
    const r = roll([spend("Groceries", 100), spend("Restaurants & Cafes", 50), spend("Rent & Mortgage", 350), spend("Charity & Donations", 30)]);
    const living = r.buckets.find((b) => b.name === "Living")!;
    const food = living.children[0];
    expect(food.name).toBe("Food");
    expect(food.lines.map((l) => [l.category, l.spent])).toEqual([["Groceries", 100], ["Restaurants & Cafes", 50]]);
    expect(food.spent).toBe(150);
    expect(living.spent).toBe(500);
    expect(living.lines.map((l) => l.category)).toEqual(["Rent & Mortgage"]);
    expect(r.buckets.find((b) => b.name === "Giving")!.spent).toBe(30);
  });

  it("reports amount, left, planned vs actual share of income, and what is unassigned", () => {
    const r = roll([spend("Groceries", 100)]);
    const living = r.buckets.find((b) => b.name === "Living")!;
    expect(living.amount).toBe(700);
    expect(living.remaining).toBe(600);
    expect(living.percent).toBe(70);
    expect(living.actualPercent).toBe(10);
    expect(living.unassigned).toBe(0);
    expect(r.unallocatedPercent).toBe(20);
  });

  it("marks a group OVER once spending passes what it was given, even if no single line is", () => {
    const status = (rows: SpendRow[]) => roll(rows).buckets.find((b) => b.name === "Living")!.status;
    expect(status([spend("Groceries", 100)])).toBe("ON_TRACK");
    // 640 of 700 is inside the amount but, ten days in, heading well past it.
    expect(status([spend("Groceries", 200), spend("Restaurants & Cafes", 100), spend("Rent & Mortgage", 340)])).toBe("WATCH");
    // Each line is inside its own limit; together they pass the bucket's.
    const over = roll([spend("Groceries", 210), spend("Restaurants & Cafes", 140), spend("Rent & Mortgage", 351)]);
    expect(over.buckets.find((b) => b.name === "Living")!.status).toBe("OVER");
  });

  it("separates what is set aside on payday from what is left to spend", () => {
    const r = roll([]);
    expect(r.setAside).toBe(100);
    expect(r.spendable).toBe(900);
  });

  it("returns lines that sit outside every group", () => {
    const solo = resolveTree(income, groups, [...lines, line("Pets", null, null, 40)]);
    const r = rollupTree(solo.groups, solo.lines, trackPlan({ ...plan, lines: solo.lines.map((l) => ({ category: l.category, limit: l.limit, tier: l.tier })) }, [spend("Pets", 10)], "2026-12-10"), income);
    expect(r.ungrouped.map((l) => [l.category, l.spent])).toEqual([["Pets", 10]]);
  });
});

describe("flatToTree", () => {
  const flat = [
    { category: "Rent & Mortgage", limit: 30_000, tier: "ESSENTIAL" as const },
    { category: "Groceries", limit: 9_999.99, tier: "ESSENTIAL" as const },
    { category: "Restaurants & Cafes", limit: 7_000, tier: "FLEXIBLE" as const },
    { category: "Entertainment", limit: 3_333.33, tier: "DISCRETIONARY" as const },
  ];

  it("groups lines by type of spending and keeps every limit exactly", () => {
    const t = flatToTree(100_000, flat);
    expect(t.groups.map((g) => g.name)).toEqual(["Essentials", "Flexible", "Discretionary"]);
    const r = resolveTree(100_000, t.groups, t.lines);
    expect(r.errors).toEqual([]);
    expect(r.incomplete).toEqual([]);
    expect(r.lines.map((l) => l.limit)).toEqual([30_000, 9_999.99, 7_000, 3_333.33]);
  });

  it("rounds a share up so its lines always fit, even when they do not divide evenly", () => {
    const t = flatToTree(30_000, [{ category: "A", limit: 10_000.01, tier: "FLEXIBLE" }, { category: "B", limit: 5_000.02, tier: "FLEXIBLE" }]);
    expect(resolveTree(30_000, t.groups, t.lines).errors).toEqual([]);
  });

  it("leaves out types with nothing in them", () => {
    expect(flatToTree(1000, [{ category: "A", limit: 100, tier: "FLEXIBLE" }]).groups.map((g) => g.name)).toEqual(["Flexible"]);
  });
});

describe("growToHoldFixed", () => {
  const fixed = (c: string, groupKey: string, limit: number) => ({ category: c, groupKey, percent: null as number | null, limit });

  it("raises a main category just enough to hold its fixed amounts, and never lowers one", () => {
    const groups = [g("a", null, "Essentials", 60), g("b", null, "Flexible", 10)];
    const out = growToHoldFixed(800, groups, [fixed("Groceries", "a", 600), fixed("Dine Out", "b", 20)]);
    expect(out.raised).toEqual(["Essentials"]);
    expect(out.groups.find((x) => x.name === "Essentials")!.percent).toBeCloseTo(75, 4); // 600 of 800
    expect(out.groups.find((x) => x.name === "Flexible")!.percent).toBe(10); // 80 already holds 20
  });

  it("counts the share that percentage lines already take", () => {
    const groups = [g("a", null, "Living", 10)];
    const lines = [fixed("Rent", "a", 50), { category: "Food", groupKey: "a", percent: 50 as number | null, limit: 0 }];
    // Food takes half, so the fixed 50 must fit in the other half: Living has to be 100.
    expect(growToHoldFixed(1000, groups, lines).groups[0].percent).toBeCloseTo(10, 4);
    expect(growToHoldFixed(100, groups, lines).groups[0].percent).toBeCloseTo(100, 4);
  });

  it("holds the fixed amounts of a subcategory through its main category", () => {
    const groups = [g("a", null, "Living", 10), g("s", "a", "Food", 50)];
    const out = growToHoldFixed(1000, groups, [fixed("Groceries", "s", 200)]);
    // Food is half of Living and must hold 200, so Living needs 400 = 40%.
    expect(out.groups.find((x) => x.name === "Living")!.percent).toBeCloseTo(40, 4);
  });

  it("a subcategory grows inside a main category that can't grow, when its neighbours leave room", () => {
    // Living already has all the income. Food (40% of it) must hold a fixed 500, which at the new
    // income of 1000 is 50%: it takes the 10% that Transport leaves free.
    const groups = [g("l", null, "Living", 100), g("f", "l", "Food", 40), g("t", "l", "Transport", 30)];
    const out = growToHoldFixed(1000, groups, [fixed("Groceries", "f", 500)]);
    expect(out.groups.find((x) => x.name === "Food")!.percent).toBeCloseTo(50, 4);
    expect(out.groups.find((x) => x.name === "Transport")!.percent).toBe(30);
    expect(out.raised).toEqual(["Food"]);
  });

  it("a subcategory is left alone when the room still wouldn't make it fit (and growing twice changes nothing)", () => {
    const groups = [g("l", null, "Living", 100), g("f", "l", "Food", 40), g("t", "l", "Transport", 59.999998)];
    const once = growToHoldFixed(1000, groups, [fixed("Groceries", "f", 900)]);
    expect(once.groups.find((x) => x.name === "Food")!.percent).toBe(40);
    expect(growToHoldFixed(1000, once.groups, [fixed("Groceries", "f", 900)]).groups).toEqual(once.groups);
  });
});

describe("a flat plan that spends all of its income", () => {
  it("converts to main categories that don't add up to more than 100%", () => {
    // Rounding each share up used to give 100.000002%, which the plan then refused.
    const flat = [
      { category: "Groceries", limit: 4808, tier: "DISCRETIONARY" as const },
      { category: "Charity", limit: 23999.96, tier: "ESSENTIAL" as const },
      { category: "Rent & Mortgage", limit: 71432.67, tier: "DISCRETIONARY" as const },
      { category: "Car Wash", limit: 70576.49, tier: "ESSENTIAL" as const },
      { category: "Internet & Phone", limit: 56065.82, tier: "FLEXIBLE" as const },
      { category: "Pet Care", limit: 20925.35, tier: "FLEXIBLE" as const },
      { category: "Software & Subscriptions", limit: 69477.2, tier: "ESSENTIAL" as const },
      { category: "Gym", limit: 38802.26, tier: "DISCRETIONARY" as const },
      { category: "Coffee", limit: 58735.95, tier: "ESSENTIAL" as const },
      { category: "Travel", limit: 21745.92, tier: "ESSENTIAL" as const },
    ];
    const income = flat.reduce((s, l) => s + l.limit, 0);
    const tree = flatToTree(income, flat);
    expect(tree.groups.reduce((s, x) => s + x.percent, 0)).toBeLessThanOrEqual(100);
    const res = resolveTree(income, tree.groups, tree.lines);
    expect(res.errors).toEqual([]);
    for (const l of flat) expect(res.lines.find((x) => x.category === l.category)!.limit).toBe(l.limit);
  });
});
