// Property tests for the multi-level budget: hundreds of random plans and spending, checked against
// invariants that must always hold. A failing run prints its seed, which replays the exact case.
import { describe, it, expect } from "vitest";
import fc from "fast-check";
import {
  balancedTemplate,
  fitGroupOnly,
  flatToTree,
  growToHoldFixed,
  resolveTree,
  rollupTree,
  type TreeGroupInput,
  type TreeLineInput,
  type TreeNode,
} from "@/server/services/budget-tree";
import { applyShareOp, ShareError, type ShareOp } from "@/server/services/budget-share";
import { trackPlan, type PlanInput, type SpendRow, type Tier } from "@/server/services/budget-plan.service";

// ─── A small seeded generator, so a failing seed replays exactly ───────────────────────────
function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)),
    pick: <T,>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)],
    chance: (p: number) => next() < p,
  };
}

const floorN = (n: number, dp: number) => Math.floor(n * 10 ** dp + 1e-9) / 10 ** dp;
const r2 = (n: number) => Math.round(n * 100) / 100;
const TIERS: Tier[] = ["ESSENTIAL", "FLEXIBLE", "DISCRETIONARY"];
const CATS = [
  "Groceries", "Rent & Mortgage", "Fuel & Gas", "Dine Out", "Shopping", "Utilities", "Internet & Phone", "Healthcare",
  "Maid", "Mali", "Car Wash", "Milk Bill", "Charity", "Pharmacy & Drugstore", "Software & Subscriptions", "Books & Courses",
  "Entertainment", "Pet Care", "Gym", "Insurance", "Gifts", "Travel", "Coffee", "Parking",
];

/** Split `total` percent among `n` shares at random, rounded down so they never add up to more. */
function shares(r: ReturnType<typeof rng>, n: number, total: number): number[] {
  const w = Array.from({ length: n }, () => 1 + r.next() * 9);
  const sum = w.reduce((a, b) => a + b, 0);
  return w.map((x) => floorN((x / sum) * total, 6));
}

interface Plan {
  income: number;
  groups: TreeGroupInput[];
  lines: TreeLineInput[];
}

/** A random valid plan: main categories, some subcategories, percent lines and fixed lines that all fit. */
function randomPlan(seed: number): Plan {
  const r = rng(seed);
  const income = r.int(100_00, 5_000_000_00) / 100;
  const groups: TreeGroupInput[] = [];
  const lines: TreeLineInput[] = [];
  const pool = [...CATS].sort(() => r.next() - 0.5);
  let extra = 0;
  const take = () => pool.pop() ?? `Extra ${++extra}`;

  const nTop = r.int(1, 5);
  const topPct = shares(r, nTop, r.int(40, 100));
  topPct.forEach((p, ti) => {
    const top: TreeGroupInput = { key: `t${ti}`, parentKey: null, name: `Main ${ti}`, percent: p, payFirst: r.chance(0.2) };
    groups.push(top);
    const amountTop = (income * p) / 100;
    const nSub = r.chance(0.5) ? r.int(1, 3) : 0;
    const nPctLines = r.int(nSub ? 0 : 1, 3);
    const nChildren = nSub + nPctLines;
    const childShares = nChildren ? shares(r, nChildren, r.int(50, 100)) : [];
    // subcategories first
    for (let s = 0; s < nSub; s++) {
      const sub: TreeGroupInput = { key: `t${ti}s${s}`, parentKey: top.key, name: `Sub ${ti}.${s}`, percent: childShares[s], payFirst: false };
      groups.push(sub);
      const amountSub = (amountTop * sub.percent) / 100;
      const nL = r.int(1, 3);
      const ls = shares(r, nL, r.int(40, 100));
      for (let i = 0; i < nL; i++) {
        lines.push({ category: take(), groupKey: sub.key, percent: ls[i], limit: 0, tier: r.pick(TIERS) });
      }
      if (r.chance(0.4)) {
        // a fixed line that fits in what the percent lines leave
        const room = amountSub * (1 - ls.reduce((a, b) => a + b, 0) / 100);
        lines.push({ category: take(), groupKey: sub.key, percent: null, limit: floorN(room * r.next() * 0.9, 2), tier: r.pick(TIERS) });
      }
    }
    for (let i = 0; i < nPctLines; i++) {
      lines.push({ category: take(), groupKey: top.key, percent: childShares[nSub + i], limit: 0, tier: r.pick(TIERS) });
    }
    if (r.chance(0.3)) {
      const used = childShares.reduce((a, b) => a + b, 0);
      const room = amountTop * (1 - used / 100);
      lines.push({ category: take(), groupKey: top.key, percent: null, limit: floorN(room * r.next() * 0.9, 2), tier: r.pick(TIERS) });
    }
  });
  return { income, groups, lines };
}

const spelled = (r: ReturnType<typeof rng>, c: string) =>
  r.pick([c, c.toLowerCase(), c.toUpperCase(), ` ${c} `, c]);

function randomRows(seed: number, categories: string[], periodStart: string, today: string, n: number): SpendRow[] {
  const r = rng(seed ^ 0x9e3779b9);
  const days: string[] = [];
  for (let d = 0; d <= 40; d++) days.push(addDay(periodStart, d - 3)); // some before the start, some after today
  const others = ["Petrol", "Other", "Wife Pocket Money", "General Shopping"];
  return Array.from({ length: n }, () => ({
    date: r.pick(days),
    merchant: r.pick(["Mart", "Cafe", "Garage", "Online", "Landlord"]),
    category: r.chance(0.8) ? spelled(r, r.pick(categories)) : r.pick(others),
    amount: r.int(1, 500_000) / 100,
  }));
}
function addDay(day: string, n: number) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const norm = (s: string) => s.trim().toLowerCase();
const flatNodes = (ns: TreeNode[]): TreeNode[] => ns.flatMap((n) => [n, ...flatNodes(n.children)]);

describe("a random plan resolves to amounts that follow its percentages", () => {
  it("every amount is its parent's amount times its percentage, and nothing is over-assigned", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 2 ** 31 }), (seed) => {
        const p = randomPlan(seed);
        const res = resolveTree(p.income, p.groups, p.lines);
        expect(res.errors, `seed ${seed}`).toEqual([]);
        expect(res.incomplete, `seed ${seed}`).toEqual([]);
        const amount = (k: string) => res.groups.find((g) => g.key === k)!.amount;
        for (const g of res.groups) {
          const base = g.parentKey ? amount(g.parentKey) : p.income;
          expect(Math.abs(g.amount - (base * g.percent) / 100), `group ${g.name} seed ${seed}`).toBeLessThan(0.0151); // nearest cent, and at most one cent taken back
          // what sits in the group never adds up to more than the group has
          const inside =
            res.groups.filter((c) => c.parentKey === g.key).reduce((s, c) => s + c.amount, 0) +
            res.lines.filter((l) => l.groupKey === g.key).reduce((s, l) => s + l.limit, 0);
          expect(inside, `group ${g.name} seed ${seed}`).toBeLessThanOrEqual(g.amount + 0.05);
        }
        for (const l of res.lines) {
          if (l.percent != null) {
            expect(Math.abs(l.limit - (amount(l.groupKey!) * l.percent) / 100), `line ${l.category} seed ${seed}`).toBeLessThan(0.0151);
          }
        }
        // the whole plan fits in the income, to the cent: confirming it must never be refused for rounding
        expect(res.lines.reduce((s, l) => s + l.limit, 0), `seed ${seed}`).toBeLessThanOrEqual(p.income + 0.005);
      }),
      { numRuns: 400 }
    );
  });
});

describe("the balanced split starts at any income", () => {
  it("never adds up to more than the income, whatever the cents (rounding used to push it up to 9 cents over)", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1_00, max: 99_999_999_999 }), (cents) => {
        const income = cents / 100;
        const t = balancedTemplate();
        const res = resolveTree(income, t.groups, t.lines);
        expect(res.errors, `income ${income}`).toEqual([]);
        const total = res.lines.reduce((s, l) => s + l.limit, 0);
        expect(total, `income ${income}`).toBeLessThanOrEqual(income + 0.005);
        // and it uses nearly all of it: what is left over is rounding, a few cents
        expect(income - total, `income ${income}`).toBeLessThan(0.5);
      }),
      { numRuns: 3000 }
    );
  });
});

describe("tracking is accurate however the plan is shaped", () => {
  it("every transaction is counted once: per line, per category, per main category and in total", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 2 ** 31 }), fc.integer({ min: 0, max: 60 }), (seed, nRows) => {
        const p = randomPlan(seed);
        const res = resolveTree(p.income, p.groups, p.lines);
        const periodStart = "2026-12-09";
        const today = "2026-12-20";
        const input: PlanInput = {
          periodStart,
          expectedDays: 30,
          expectedIncome: p.income,
          savingsTarget: 0,
          lines: res.lines.map((l) => ({ category: l.category, limit: l.limit, tier: l.tier })),
        };
        const rows = randomRows(seed, p.lines.map((l) => l.category), periodStart, today, nRows);
        const tracking = trackPlan(input, rows, today, 0);
        const tree = rollupTree(res.groups, res.lines, tracking, p.income);

        const inWindow = rows.filter((x) => x.date >= periodStart && x.date <= today);
        const total = inWindow.reduce((s, x) => s + x.amount, 0);

        // each plan line counts exactly its own category's transactions
        for (const l of tracking.lines) {
          const want = inWindow.filter((x) => norm(x.category) === norm(l.category)).reduce((s, x) => s + x.amount, 0);
          expect(Math.abs(l.spent - want), `line ${l.category} seed ${seed}`).toBeLessThan(0.0051);
          expect(l.count).toBe(inWindow.filter((x) => norm(x.category) === norm(l.category)).length);
        }

        // nothing is lost or counted twice: lines + outside the plan = everything in the window
        const lineSpent = tracking.lines.reduce((s, l) => s + l.spent, 0);
        const outside = tracking.unplanned.reduce((s, u) => s + u.spent, 0);
        expect(Math.abs(lineSpent + outside - total), `seed ${seed}`).toBeLessThan(0.01 * (tracking.lines.length + tracking.unplanned.length + 1));
        expect(Math.abs(tracking.totals.spent - total), `seed ${seed}`).toBeLessThan(0.0051);

        // the tree adds up the same spending, level by level
        const topSpent = tree.buckets.reduce((s, b) => s + b.spent, 0) + tree.ungrouped.reduce((s, l) => s + l.spent, 0);
        expect(Math.abs(topSpent - lineSpent), `seed ${seed}`).toBeLessThan(0.01 * (tracking.lines.length + 1));
        for (const n of flatNodes(tree.buckets)) {
          const own = n.lines.reduce((s, l) => s + l.spent, 0);
          const kids = n.children.reduce((s, c) => s + c.spent, 0);
          expect(Math.abs(n.spent - (own + kids)), `node ${n.name} seed ${seed}`).toBeLessThan(0.0051 * (n.lines.length + n.children.length + 1));
          expect(Math.abs(n.remaining - (n.amount - n.spent)), `node ${n.name} seed ${seed}`).toBeLessThan(0.0051);
          // status follows the money: over only when more is spent than the node has
          if (n.spent > n.amount + 0.005) expect(n.status).toBe("OVER");
          else expect(n.status).not.toBe("OVER");
        }
      }),
      { numRuns: 400 }
    );
  });

  it("a month of one-cent transactions adds up to the cent (no floating-point drift)", () => {
    const rows: SpendRow[] = Array.from({ length: 3000 }, (_, i) => ({ date: "2026-12-10", merchant: "m", category: "Groceries", amount: 0.01 + (i % 3) * 0.1 }));
    const want = Math.round(rows.reduce((s, x) => s + Math.round(x.amount * 100), 0)) / 100;
    const t = trackPlan(
      { periodStart: "2026-12-09", expectedDays: 30, expectedIncome: 1e6, savingsTarget: 0, lines: [{ category: "Groceries", limit: 1e5, tier: "FLEXIBLE" }] },
      rows,
      "2026-12-20"
    );
    expect(t.lines[0].spent).toBe(want);
    expect(t.totals.spent).toBe(want);
  });
});

describe("small chat edits never leave an invalid plan or touch what they shouldn't", () => {
  const nameOf = (p: Plan, r: ReturnType<typeof rng>) => {
    const all = [...p.groups.map((g) => g.name), ...p.lines.map((l) => l.category)];
    return r.pick(all);
  };

  it("a refused edit changes nothing; an accepted one leaves a valid plan and moves only its own subtree", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 2 ** 31 }), fc.integer({ min: 1, max: 2 ** 31 }), (seed, opSeed) => {
        const p = randomPlan(seed);
        const r = rng(opSeed);
        const before = JSON.stringify(p);
        const kind = r.pick(["set", "set", "add", "remove", "rename"] as const);
        let op: ShareOp;
        if (kind === "set") {
          op = { kind: "set", name: nameOf(p, r), percent: r.int(0, 100), takeFrom: r.chance(0.5) ? nameOf(p, r) : undefined };
        } else if (kind === "add") {
          op = { kind: "add", category: r.pick(["Brand New", "Maid", "Zebra Food", "Groceries"]), group: nameOf(p, r), percent: r.int(1, 30), takeFrom: r.chance(0.5) ? nameOf(p, r) : undefined };
        } else if (kind === "remove") {
          op = { kind: "remove", category: nameOf(p, r) };
        } else {
          op = { kind: "rename", name: nameOf(p, r), newName: r.pick(["Zed", "Main 0", "Essentials"]) };
        }
        let out: ReturnType<typeof applyShareOp> | null = null;
        try {
          out = applyShareOp(p, op);
        } catch (e) {
          // only the plan's own refusals are allowed, never a crash
          expect(e, `seed ${seed}/${opSeed} ${JSON.stringify(op)}`).toBeInstanceOf(ShareError);
        }
        expect(JSON.stringify(p), "the input plan must not be modified").toBe(before);
        if (!out) return;
        const res = resolveTree(p.income, out.groups, out.lines);
        expect(res.errors, `seed ${seed}/${opSeed} ${JSON.stringify(op)}`).toEqual([]);
        expect(res.incomplete, `seed ${seed}/${opSeed} ${JSON.stringify(op)}`).toEqual([]);
        expect(out.lines.reduce((s, l) => s + l.limit, 0)).toBeLessThanOrEqual(p.income + 0.05);
        // the response's amounts agree with a fresh calculation
        for (const l of out.lines) {
          const again = res.lines.find((x) => x.category === l.category)!;
          expect(Math.abs(l.limit - again.limit)).toBeLessThan(0.0051);
        }
      }),
      { numRuns: 600 }
    );
  });

  it("changing a main category's share leaves the lines of every other main category exactly as they were", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 2 ** 31 }), fc.integer({ min: 0, max: 100 }), (seed, pct) => {
        const p = randomPlan(seed);
        if (p.groups.filter((g) => !g.parentKey).length < 2) return;
        const target = p.groups.find((g) => !g.parentKey)!;
        let out;
        try {
          out = applyShareOp(p, { kind: "set", name: target.name, percent: pct });
        } catch (e) {
          expect(e).toBeInstanceOf(ShareError);
          return;
        }
        const before = resolveTree(p.income, p.groups, p.lines);
        const under = new Set([target.key, ...p.groups.filter((g) => g.parentKey === target.key).map((g) => g.key)]);
        for (const l of before.lines.filter((x) => !under.has(x.groupKey ?? ""))) {
          const after = out.lines.find((x) => x.category === l.category)!;
          expect(after.limit, `${l.category} seed ${seed}`).toBeCloseTo(l.limit, 2);
        }
      }),
      { numRuns: 300 }
    );
  });
});

describe("converting and re-fitting plans keeps every amount", () => {
  it("a flat plan becomes a valid tree with each limit unchanged", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 2 ** 31 }), (seed) => {
        const r = rng(seed);
        const n = r.int(1, 14);
        const cats = [...CATS].sort(() => r.next() - 0.5).slice(0, n);
        const flat = cats.map((category) => ({ category, limit: r.int(1, 90_000_00) / 100, tier: r.pick(TIERS) }));
        const total = flat.reduce((s, l) => s + l.limit, 0);
        const income = Math.max(total, r.int(100_00, 9_000_000_00) / 100);
        const tree = flatToTree(income, flat);
        const res = resolveTree(income, tree.groups, tree.lines);
        expect(res.errors, `seed ${seed} income ${income} total ${total} :: ${JSON.stringify(flat)} :: ${JSON.stringify(tree.groups)}`).toEqual([]);
        for (const l of flat) expect(res.lines.find((x) => x.category === l.category)!.limit).toBe(l.limit);
        expect(tree.groups.reduce((s, g) => s + g.percent, 0)).toBeLessThanOrEqual(100.0001);
      }),
      { numRuns: 400 }
    );
  });

  it("after income changes, growing categories keeps every fixed amount, or says the plan cannot fit", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 2 ** 31 }), fc.double({ min: 0.3, max: 3, noNaN: true }), (seed, factor) => {
        const p = randomPlan(seed);
        const base = resolveTree(p.income, p.groups, p.lines);
        const lines = p.lines.map((l, i) => ({ ...l, limit: base.lines[i].limit }));
        const income = r2(p.income * factor);
        const grown = growToHoldFixed(income, p.groups, lines);
        const res = resolveTree(income, grown.groups, lines);
        const topTotal = grown.groups.filter((g) => !g.parentKey).reduce((s, g) => s + g.percent, 0);
        const hasSubs = p.groups.some((g) => g.parentKey);
        // a category that had to be grown all the way to 100% may still not hold what is in it: that is a refusal
        const capped = grown.groups.some((g) => !g.parentKey && g.percent >= 100 - 1e-9);
        if (!hasSubs && topTotal <= 100.0001 && !capped) {
          // a single level that fits must come out valid, with no fixed line moved
          expect(res.errors, `seed ${seed} x${factor}`).toEqual([]);
          for (const l of lines.filter((x) => x.percent == null)) {
            expect(res.lines.find((x) => x.category === l.category)!.limit).toBe(l.limit);
          }
        }
        // however it is nested, a refusal is only ever the "this can't fit" kind, never a malformed plan
        for (const e of res.errors) expect(e, `seed ${seed} x${factor}`).toMatch(/split into more than|more than 100%/);
        // and growing is settled in one go: doing it again changes nothing
        const again = growToHoldFixed(income, grown.groups, lines);
        expect(again.groups.map((g) => g.percent), `seed ${seed} x${factor}`).toEqual(grown.groups.map((g) => g.percent));
        // categories are only ever made bigger
        for (const g of grown.groups) expect(g.percent).toBeGreaterThanOrEqual(p.groups.find((x) => x.key === g.key)!.percent - 1e-9);
      }),
      { numRuns: 400 }
    );
  });
});

describe("Shrink/Grow to fit resizes only the one group", () => {
  it("everything else keeps its exact amount, fixed lines stay fixed, and the group takes the new size", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 2 ** 31 }), fc.integer({ min: 0, max: 1000 }), fc.integer({ min: 0, max: 50 }), (seed, which, more) => {
        const p = randomPlan(seed);
        const before = resolveTree(p.income, p.groups, p.lines);
        const target = p.groups[which % p.groups.length];
        const rg = before.groups.find((x) => x.key === target.key)!;
        const contents =
          before.groups.filter((c) => c.parentKey === target.key).reduce((t, c) => t + c.amount, 0) +
          before.lines.reduce((t, l) => (l.groupKey === target.key ? t + l.limit : t), 0);
        if (contents <= 0) return;
        // what the buttons do (resize to what is inside), and a little bigger than that
        const amount = r2(contents * (1 + more / 100));
        const fit = fitGroupOnly(p.income, p.groups, p.lines, target.key, amount);
        expect(fit, `seed ${seed}`).not.toBeNull();

        const groups = p.groups.map((g) => (fit!.groups.has(g.key) ? { ...g, percent: fit!.groups.get(g.key)! } : g));
        const lines = p.lines.map((l, i) => (fit!.lines.has(i) ? { ...l, percent: fit!.lines.get(i)! } : l));
        const after = resolveTree(p.income, groups, lines);

        const parentAmount = rg.parentKey ? before.groups.find((x) => x.key === rg.parentKey)!.amount : p.income;
        const step = parentAmount * 1e-8 + 0.021; // six-decimal percentages can't land closer than this
        // a group can't be bigger than what it sits in
        const want = Math.min(amount, parentAmount);
        expect(Math.abs(after.groups.find((x) => x.key === target.key)!.amount - want), `the group, seed ${seed}`).toBeLessThanOrEqual(step);
        // when the parent has the room, the plan is still valid; when it doesn't, saying so is the right answer
        const parentContents = rg.parentKey
          ? before.groups.filter((c) => c.parentKey === rg.parentKey).reduce((t, c) => t + c.amount, 0) +
            before.lines.reduce((t, l) => (l.groupKey === rg.parentKey ? t + l.limit : t), 0)
          : before.groups.filter((c) => !c.parentKey).reduce((t, c) => t + c.amount, 0);
        if (parentContents - rg.amount + amount <= parentAmount - 0.05) {
          expect(after.errors, `seed ${seed} ${target.name} -> ${amount} :: ${JSON.stringify(after.errors)}`).toEqual([]);
        }
        // every other group keeps its amount, wherever it sits
        for (const g of before.groups) {
          if (g.key === target.key) continue;
          expect(Math.abs(after.groups.find((x) => x.key === g.key)!.amount - g.amount), `group ${g.name}, seed ${seed}`).toBeLessThanOrEqual(step);
        }
        // every line keeps its limit, and a fixed line is still fixed
        before.lines.forEach((l, i) => {
          expect(Math.abs(after.lines[i].limit - l.limit), `line ${l.category}, seed ${seed}`).toBeLessThanOrEqual(step);
          if (p.lines[i].percent == null) expect(lines[i].percent).toBeNull();
        });
        // nothing outside the group and what is inside it had a percentage touched
        const touchedG = new Set(fit!.groups.keys());
        for (const g of p.groups) if (!touchedG.has(g.key)) expect(groups.find((x) => x.key === g.key)!.percent).toBe(g.percent);
      }),
      { numRuns: 800 }
    );
  });

  it("a typed amount comes back to the cent at ordinary incomes, and within income x 5e-9 at huge ones", () => {
    fc.assert(
      fc.property(fc.integer({ min: 100_00, max: 99_999_999_99 }), fc.integer({ min: 1, max: 9999 }), (incomeCents, share) => {
        const income = incomeCents / 100;
        const t = balancedTemplate();
        const typed = r2((income * share) / 10000); // a share between 0.01% and 99.99% of income
        if (typed <= 0) return;
        const living = t.groups.find((g) => g.key === "living")!;
        const fit = fitGroupOnly(income, t.groups, t.lines, living.key, typed)!;
        const groups = t.groups.map((g) => (fit.groups.has(g.key) ? { ...g, percent: fit.groups.get(g.key)! } : g));
        const lines = t.lines.map((l, i) => (fit.lines.has(i) ? { ...l, percent: fit.lines.get(i)! } : l));
        const got = resolveTree(income, groups, lines).groups.find((g) => g.key === "living")!.amount;
        expect(Math.abs(got - typed), `income ${income} typed ${typed}`).toBeLessThanOrEqual(income * 5.1e-9 + 0.0051);
      }),
      { numRuns: 1500 }
    );
  });
});
