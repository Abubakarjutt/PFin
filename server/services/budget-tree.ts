// The multi-level budget: income is split into buckets by percentage ("Living 70%"),
// a bucket into categories ("Food 25% of Living"), a category into the transaction
// categories the app already tracks ("Groceries 70% of Food").
//
// A plan's lines stay what they always were — one limit per transaction category — so
// tracking, pacing, reviews and rollover keep working. The tree only decides what those
// limits are (from percentages) and rolls spending back up so each level can be seen.
//
// Everything here is pure: no database, no clock.
// Imports only types from the plan service, so the Budget page can run resolveTree in the
// browser to show amounts as the user types.
import type { LineTracking, LineStatus, Tier } from "@/server/services/budget-plan.service";

/** Same loose key as the plan service: case, spaces and punctuation don't matter. */
const categoryKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

const round2 = (n: number) => Math.round(n * 100) / 100;
/** Slack for cents lost to rounding when several percentages are applied in turn. */
const CENTS = 0.05;

export interface TreeGroupInput {
  /** Stable id for this save (a client key or the stored id); lines and children point at it. */
  key: string;
  /** Null for a bucket, a bucket's key for a category. */
  parentKey: string | null;
  name: string;
  /** Share of the parent's amount (of income, for a bucket), 0–100. */
  percent: number;
  /** Set aside on payday, before the rest of the month is spent. Buckets only. */
  payFirst: boolean;
}

export interface TreeLineInput {
  category: string;
  groupKey: string | null;
  /** Share of the group's amount. Null: a fixed `limit`. */
  percent: number | null;
  limit: number;
  tier: Tier;
}

export interface ResolvedGroup extends TreeGroupInput {
  amount: number;
}

export interface ResolvedTree<L extends TreeLineInput> {
  groups: ResolvedGroup[];
  /** Same lines, in order, with `limit` filled in from their percentage. */
  lines: L[];
  /** Mistakes that make the plan unusable. */
  errors: string[];
  /** Fine to keep editing, but not to start: nothing under it can be tracked. */
  incomplete: string[];
}

export function resolveTree<L extends TreeLineInput>(
  income: number,
  groups: TreeGroupInput[],
  lines: L[]
): ResolvedTree<L> {
  const errors: string[] = [];
  const incomplete: string[] = [];
  const byKey = new Map(groups.map((g) => [g.key, g]));
  const amounts = new Map<string, number>();

  // Depth: a bucket, or a category directly inside one.
  const depthOf = (g: TreeGroupInput): number => {
    if (!g.parentKey) return 0;
    const parent = byKey.get(g.parentKey);
    return parent ? depthOf(parent) + 1 : 99;
  };

  const seenNames = new Set<string>();
  for (const g of groups) {
    const name = `${g.parentKey ?? ""}/${g.name.trim().toLowerCase()}`;
    if (seenNames.has(name)) errors.push(`"${g.name}" appears twice`);
    seenNames.add(name);
    if (!(g.percent >= 0 && g.percent <= 100)) errors.push(`"${g.name}" must be between 0% and 100%`);
    const depth = depthOf(g);
    if (depth > 1) errors.push(`"${g.name}" is nested too deep: a main category can hold subcategories, but not subcategories inside subcategories`);
  }

  const topTotal = groups.filter((g) => !g.parentKey).reduce((s, g) => s + g.percent, 0);
  if (topTotal > 100 + 1e-6) errors.push(`Your main categories add up to ${Math.round(topTotal * 100) / 100}% — they can't be more than 100%`);

  const amountOf = (g: TreeGroupInput): number => {
    const known = amounts.get(g.key);
    if (known !== undefined) return known;
    const parentAmount = g.parentKey && byKey.has(g.parentKey) ? amountOf(byKey.get(g.parentKey)!) : income;
    const a = round2((parentAmount * g.percent) / 100);
    amounts.set(g.key, a);
    return a;
  };
  const resolvedGroups: ResolvedGroup[] = groups.map((g) => ({ ...g, amount: depthOf(g) > 1 ? 0 : amountOf(g) }));

  const seenCats = new Map<string, string>();
  const resolvedLines = lines.map((l) => {
    const k = categoryKey(l.category);
    const first = seenCats.get(k);
    if (first) errors.push(`"${first}" appears twice`);
    else seenCats.set(k, l.category);
    if (l.percent == null) return l;
    const parent = l.groupKey ? byKey.get(l.groupKey) : undefined;
    if (!parent) {
      errors.push(`"${l.category}" is set as a percentage but isn't inside a main category or subcategory`);
      return l;
    }
    if (!(l.percent >= 0 && l.percent <= 100)) errors.push(`"${l.category}" must be between 0% and 100%`);
    return { ...l, limit: round2(((amounts.get(parent.key) ?? amountOf(parent)) * l.percent) / 100) };
  });

  for (const g of resolvedGroups) {
    const childGroups = resolvedGroups.filter((c) => c.parentKey === g.key);
    const childLines = resolvedLines.filter((l) => l.groupKey === g.key);
    const used = childGroups.reduce((s, c) => s + c.amount, 0) + childLines.reduce((s, l) => s + l.limit, 0);
    if (used > g.amount + CENTS) errors.push(`"${g.name}" is split into more than it has: ${round2(used)} against ${g.amount}`);
    const hasLeaf = (key: string): boolean =>
      resolvedLines.some((l) => l.groupKey === key) || resolvedGroups.some((c) => c.parentKey === key && hasLeaf(c.key));
    if (!hasLeaf(g.key)) incomplete.push(`"${g.name}" has no categories under it yet, so nothing would count against it`);
  }

  return { groups: resolvedGroups, lines: resolvedLines, errors, incomplete };
}

// ─── Tracking ──────────────────────────────────────────────────────────────────────────

export interface TrackedTreeLine extends LineTracking {
  groupKey: string | null;
  /** Share of its group, when it was set as a percentage. */
  percent: number | null;
}

export interface TreeNode {
  key: string;
  name: string;
  /** 0 bucket, 1 category. */
  depth: 0 | 1;
  /** Share of the parent (of income, for a bucket). */
  percent: number;
  payFirst: boolean;
  amount: number;
  spent: number;
  remaining: number;
  /** spent / amount, not capped. */
  used: number;
  projected: number;
  status: LineStatus;
  /** Spent as a share of income, to set beside `percent`. */
  actualPercent: number;
  /** Part of the amount no category under it has been given. */
  unassigned: number;
  /** Lines directly inside this group. */
  lines: TrackedTreeLine[];
  children: TreeNode[];
}

export interface TreeTracking {
  buckets: TreeNode[];
  /** Lines the plan has outside every bucket. */
  ungrouped: LineTracking[];
  /** Set aside on payday: the buckets marked pay-first. */
  setAside: number;
  /** Income left once those are set aside: what the rest of the month runs on. */
  spendable: number;
  /** Share of income no bucket has been given. */
  unallocatedPercent: number;
}

export function rollupTree(
  groups: ResolvedGroup[],
  lines: Pick<TreeLineInput, "category" | "groupKey" | "percent">[],
  tracking: { lines: LineTracking[] },
  income: number
): TreeTracking {
  const trackedByCat = new Map(tracking.lines.map((l) => [categoryKey(l.category), l]));
  const leaf = new Map<string, TrackedTreeLine>();
  const ungrouped: LineTracking[] = [];
  for (const l of lines) {
    const t = trackedByCat.get(categoryKey(l.category));
    if (!t) continue;
    if (!l.groupKey) ungrouped.push(t);
    else leaf.set(categoryKey(l.category), { ...t, groupKey: l.groupKey, percent: l.percent });
  }

  const build = (g: ResolvedGroup): TreeNode => {
    const children = groups.filter((c) => c.parentKey === g.key).map(build);
    const own = [...leaf.values()].filter((l) => l.groupKey === g.key);
    const spent = round2(own.reduce((s, l) => s + l.spent, 0) + children.reduce((s, c) => s + c.spent, 0));
    const projected = round2(own.reduce((s, l) => s + l.projected, 0) + children.reduce((s, c) => s + c.projected, 0));
    const assigned = own.reduce((s, l) => s + l.limit, 0) + children.reduce((s, c) => s + c.amount, 0);
    const status: LineStatus =
      spent > g.amount + 0.005 ? "OVER" : spent > 0 && projected > g.amount * 1.1 ? "WATCH" : "ON_TRACK";
    return {
      key: g.key,
      name: g.name,
      depth: g.parentKey ? 1 : 0,
      percent: g.percent,
      payFirst: g.payFirst,
      amount: g.amount,
      spent,
      remaining: round2(g.amount - spent),
      used: g.amount > 0 ? round2(spent / g.amount) : 0,
      projected,
      status,
      actualPercent: income > 0 ? round2((spent / income) * 100) : 0,
      unassigned: round2(Math.max(0, g.amount - assigned)),
      lines: own,
      children,
    };
  };

  const buckets = groups.filter((g) => !g.parentKey).map(build);
  const setAside = round2(buckets.filter((b) => b.payFirst).reduce((s, b) => s + b.amount, 0));
  return {
    buckets,
    ungrouped,
    setAside,
    spendable: round2(income - setAside),
    unallocatedPercent: round2(100 - buckets.reduce((s, b) => s + b.percent, 0)),
  };
}

// ─── The starting split ────────────────────────────────────────────────────────────────

type Seed = { key: string; parent?: string; name: string; percent: number; payFirst?: boolean };
type LineSeed = [category: string, group: string, percent: number, tier: Tier];

const SEEDS: Seed[] = [
  { key: "living", name: "Living", percent: 70 },
  { key: "housing", parent: "living", name: "Housing", percent: 30 },
  { key: "food", parent: "living", name: "Food & Dining", percent: 22 },
  { key: "utilities", parent: "living", name: "Utilities", percent: 12 },
  { key: "transport", parent: "living", name: "Transport", percent: 12 },
  { key: "health", parent: "living", name: "Health & Fitness", percent: 5 },
  { key: "education", parent: "living", name: "Education", percent: 9 },
  { key: "extras", parent: "living", name: "Everyday extras", percent: 10 },
  { key: "growth", name: "Growth", percent: 10 },
  { key: "investing", name: "Investing", percent: 10, payFirst: true },
  { key: "giving", name: "Giving", percent: 5, payFirst: true },
  { key: "self", name: "Self-development", percent: 5 },
];

const LINE_SEEDS: LineSeed[] = [
  ["Rent & Mortgage", "housing", 100, "ESSENTIAL"],
  ["Groceries", "food", 70, "ESSENTIAL"],
  ["Restaurants & Cafes", "food", 30, "DISCRETIONARY"],
  ["Electricity & Gas", "utilities", 40, "ESSENTIAL"],
  ["Internet & Phone", "utilities", 30, "ESSENTIAL"],
  ["Water & Waste", "utilities", 15, "ESSENTIAL"],
  ["Mobile Top-Up", "utilities", 15, "ESSENTIAL"],
  ["Fuel & Gas", "transport", 70, "ESSENTIAL"],
  ["Public Transit", "transport", 15, "ESSENTIAL"],
  ["Vehicle Maintenance", "transport", 15, "ESSENTIAL"],
  ["Doctor & Medical", "health", 50, "ESSENTIAL"],
  ["Pharmacy & Drugstore", "health", 30, "ESSENTIAL"],
  ["Gym & Fitness", "health", 20, "FLEXIBLE"],
  ["Tuition & Schools", "education", 100, "ESSENTIAL"],
  ["General Shopping", "extras", 40, "DISCRETIONARY"],
  ["Clothing & Apparel", "extras", 20, "DISCRETIONARY"],
  ["Movies & Streaming", "extras", 20, "DISCRETIONARY"],
  ["Hair & Beauty", "extras", 20, "DISCRETIONARY"],
  ["Professional Services", "growth", 50, "FLEXIBLE"],
  ["Software & Subscriptions", "growth", 30, "FLEXIBLE"],
  ["Office Supplies", "growth", 20, "FLEXIBLE"],
  ["Investments & Trading", "investing", 100, "ESSENTIAL"],
  ["Charity & Donations", "giving", 100, "ESSENTIAL"],
  ["Books & Courses", "self", 100, "FLEXIBLE"],
];

/**
 * A starting point: 70% to living, 10% to growing income, 10% to investing, 5% to
 * giving and 5% to learning, with investing and giving set aside on payday. Every
 * number is the user's to change before the plan starts.
 */
export function balancedTemplate(): { groups: TreeGroupInput[]; lines: TreeLineInput[] } {
  return {
    groups: SEEDS.map((s) => ({
      key: s.key,
      parentKey: s.parent ?? null,
      name: s.name,
      percent: s.percent,
      payFirst: s.payFirst ?? false,
    })),
    lines: LINE_SEEDS.map(([category, groupKey, percent, tier]) => ({ category, groupKey, percent, limit: 0, tier })),
  };
}

// ─── From a flat plan ──────────────────────────────────────────────────────────────────

const TIER_GROUPS: { tier: Tier; name: string }[] = [
  { tier: "ESSENTIAL", name: "Essentials" },
  { tier: "FLEXIBLE", name: "Flexible" },
  { tier: "DISCRETIONARY", name: "Discretionary" },
];

/**
 * A flat plan (one limit per category) as a tree: one main category per type of spending, holding its
 * lines as fixed amounts, so every limit stays exactly what it was. A main category's share is rounded up
 * to the stored precision, so its lines always fit inside it.
 */
export function flatToTree<L extends { category: string; limit: number; tier: Tier }>(
  income: number,
  lines: L[]
): { groups: TreeGroupInput[]; lines: (L & TreeLineInput)[] } {
  const groups: TreeGroupInput[] = [];
  const out: (L & TreeLineInput)[] = [];
  for (const { tier, name } of TIER_GROUPS) {
    const mine = lines.filter((l) => l.tier === tier);
    if (!mine.length) continue;
    const total = mine.reduce((s, l) => s + l.limit, 0);
    const key = `tier-${tier}`;
    const percent = income > 0 ? Math.min(100, Math.ceil((total / income) * 100 * 1e6) / 1e6) : 0;
    groups.push({ key, parentKey: null, name, percent, payFirst: false });
    for (const l of mine) out.push({ ...l, groupKey: key, percent: null });
  }
  return { groups, lines: out };
}

/**
 * When income moves, the main categories move with it but fixed amounts inside them don't. This raises a main
 * category just enough to hold the fixed amounts in it (and in its subcategories), never lowering one.
 * Returns the names it raised.
 */
export function growToHoldFixed(
  income: number,
  groups: TreeGroupInput[],
  lines: Pick<TreeLineInput, "groupKey" | "percent" | "limit">[]
): { groups: TreeGroupInput[]; raised: string[] } {
  const share = (key: string) =>
    groups.filter((g) => g.parentKey === key).reduce((s, g) => s + g.percent, 0) +
    lines.filter((l) => l.groupKey === key && l.percent != null).reduce((s, l) => s + (l.percent ?? 0), 0);
  const need = (g: TreeGroupInput): number => {
    const fixed = lines.filter((l) => l.groupKey === g.key && l.percent == null).reduce((s, l) => s + l.limit, 0);
    const room = 1 - share(g.key) / 100;
    const own = fixed > 0 ? (room > 1e-9 ? fixed / room : Infinity) : 0;
    const subs = groups
      .filter((c) => c.parentKey === g.key)
      .map((c) => {
        const n = need(c);
        return n > 0 ? (c.percent > 0 ? (n * 100) / c.percent : Infinity) : 0;
      });
    return Math.max(own, ...subs);
  };
  const raised: string[] = [];
  const out = groups.map((g) => {
    if (g.parentKey || income <= 0) return g;
    const n = need(g);
    if (!Number.isFinite(n) || n <= 0) return g;
    const wanted = Math.min(100, Math.ceil(((n / income) * 100) * 1e6) / 1e6);
    if (wanted <= g.percent + 1e-9) return g;
    raised.push(g.name);
    return { ...g, percent: wanted };
  });
  return { groups: out, raised };
}
