// Pure budget-plan logic: no database, no model. The model only *proposes* numbers and
// advice; everything that has to be right (fitting a plan to income, pace, how much a
// habit costs) is computed here so it can be tested and can't be hallucinated.
import { z } from "zod";
import { CATEGORY_NAMES } from "@/lib/categories";
import { daysBetween } from "@/server/services/pf-cycle.service";

export const TIERS = ["ESSENTIAL", "FLEXIBLE", "DISCRETIONARY"] as const;
export type Tier = (typeof TIERS)[number];

const round2 = (n: number) => Math.round(n * 100) / 100;
const norm = (s: string) => s.trim().toLowerCase();
/** Loose category key: ignores case, spaces and punctuation ("Restaurants & Cafes" = "restaurants cafes"). */
export const categoryKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

export interface PlanLineInput {
  category: string;
  limit: number;
  tier: Tier;
  rationale?: string | null;
  maxPerWeek?: number | null;
}

export interface PlanInput {
  /** "YYYY-MM-DD", first day of the pay month. */
  periodStart: string;
  expectedDays: number;
  expectedIncome: number;
  savingsTarget: number;
  lines: PlanLineInput[];
}

/** One expense (a debit that counts). */
export interface SpendRow {
  date: string; // YYYY-MM-DD
  merchant: string;
  category: string;
  amount: number;
}

// ─── What the model may answer (checked with zod, then normalised) ───────────────────────

const tierFrom = (v: unknown): Tier => {
  const s = String(v ?? "").toUpperCase();
  if (s.startsWith("ESS") || s === "NEED" || s === "NEEDS") return "ESSENTIAL";
  if (s.startsWith("DISC") || s === "WANT" || s === "WANTS") return "DISCRETIONARY";
  return "FLEXIBLE";
};

export const PlanProposalSchema = z.object({
  summary: z.string().default(""),
  expectedIncome: z.coerce.number().default(0),
  savingsTarget: z.coerce.number().default(0),
  lines: z
    .array(
      z.object({
        category: z.string(),
        limit: z.coerce.number(),
        tier: z.string().default("FLEXIBLE"),
        rationale: z.string().nullish(),
        maxPerWeek: z.coerce.number().nullish(),
      })
    )
    .max(40),
});
export type PlanProposal = z.infer<typeof PlanProposalSchema>;

/** Snap a category the model wrote to a known one, else keep a tidy custom name. */
export function snapCategory(raw: unknown, own: readonly string[] = []): string {
  const wanted = norm(String(raw ?? ""));
  if (!wanted) return "Other";
  const exact = (list: readonly string[]) => list.find((c) => norm(c) === wanted);
  const partial = (list: readonly string[]) =>
    wanted.length >= 4 ? list.find((c) => norm(c).includes(wanted) || wanted.includes(norm(c))) : undefined;
  const hit = exact(own) ?? exact(CATEGORY_NAMES) ?? partial(own) ?? partial(CATEGORY_NAMES);
  if (hit) return hit;
  const clean = String(raw).trim().replace(/\s+/g, " ").slice(0, 40);
  return clean || "Other";
}

export interface StatedFigures {
  /** Monthly income the user wrote, or null. */
  income: number | null;
  /** Monthly savings target the user wrote as an amount, or null. */
  savings: number | null;
  /** Savings the user wrote as a percentage of income, or null. */
  savingsPct: number | null;
}

const NUM = String.raw`(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?\s*(k|m|thousand|million|lakh|lac)?`;
const SCALE: Record<string, number> = { k: 1e3, thousand: 1e3, m: 1e6, million: 1e6, lakh: 1e5, lac: 1e5 };
const PER: [RegExp, number][] = [
  [/^\s*(?:\/|per|a|each|every)\s*(?:week|wk)\b|^\s*(?:weekly)\b/i, 52 / 12],
  [/^\s*(?:\/|per|a|each|every)\s*(?:fortnight|2 weeks|two weeks)\b|^\s*(?:biweekly|fortnightly)\b/i, 26 / 12],
  [/^\s*(?:\/|per|a|each|every)\s*(?:year|yr|annum)\b|^\s*(?:yearly|annually|p\.?a\.?)\b/i, 1 / 12],
];

function amountAt(text: string, re: RegExp): { value: number; perMonth: number } | null {
  const m = re.exec(text);
  if (!m) return null;
  const raw = Number(`${m[1].replace(/,/g, "")}${m[2] ? "." + m[2] : ""}`);
  if (!Number.isFinite(raw)) return null;
  const value = raw * (m[3] ? SCALE[m[3].toLowerCase()] : 1);
  const after = text.slice(m.index + m[0].length);
  const per = PER.find(([r]) => r.test(after));
  return { value, perMonth: per ? round2(value * per[1]) : round2(value) };
}

/**
 * Pull the income and savings the user wrote ("I earn 5,000 a month", "salary 80k per year",
 * "save 500", "put aside 20%"). The model is told these too, but a small model can drop or
 * change them, so the server applies them itself.
 */
export function parseStatedFigures(text: string): StatedFigures {
  const t = text.replace(/[$£€₨]|rs\.?|pkr|usd|eur|gbp/gi, " ");
  const cur = String.raw`(?:\s*(?:of|is|was|about|around|approximately|roughly|=|:|-)\s*|\s+)`;
  const incomeRe = new RegExp(
    String.raw`\b(?:i\s+(?:earn|make|get|take\s+home|bring\s+home|receive)|my\s+(?:monthly\s+|net\s+|take[- ]home\s+)?(?:income|salary|pay|wage|earnings)|(?:monthly\s+|net\s+|take[- ]home\s+)?(?:income|salary|pay))${cur}` + NUM,
    "i"
  );
  const inc = amountAt(t, incomeRe);

  let savings: number | null = null;
  let savingsPct: number | null = null;
  const pct = /\b(?:save|saving|savings|set\s+aside|put\s+aside|put\s+away)\b[^.\d%]{0,30}?(\d+(?:\.\d+)?)\s*%/i.exec(t);
  if (pct) savingsPct = Math.min(100, Number(pct[1]));
  else {
    const sv = amountAt(
      t,
      new RegExp(String.raw`\b(?:save|saving|savings(?:\s+target|\s+goal)?|set\s+aside|put\s+aside|put\s+away)${cur}(?:at\s+least\s+)?` + NUM, "i")
    );
    if (sv) savings = sv.perMonth;
  }
  return { income: inc && inc.perMonth > 0 ? inc.perMonth : null, savings, savingsPct };
}

/**
 * Carry last month's leftovers into the next plan. A flexible or discretionary line gains what it
 * left unspent and loses what it overspent, by at most half its limit either way. Essentials are
 * left as they are, so rent never shrinks because last month was cheap.
 */
export function carryOver(
  lines: { category: string; limit: number; tier: Tier }[],
  spentByCategory: Map<string, number>
): { lines: { category: string; limit: number }[]; notes: string[] } {
  const notes: string[] = [];
  const out = lines.map((l) => {
    if (l.tier === "ESSENTIAL") return { category: l.category, limit: l.limit };
    const spent = spentByCategory.get(categoryKey(l.category)) ?? 0;
    const delta = Math.max(-l.limit / 2, Math.min(l.limit / 2, l.limit - spent));
    if (Math.abs(delta) < 0.5) return { category: l.category, limit: l.limit };
    const limit = round2(l.limit + delta);
    notes.push(`${l.category}: ${delta > 0 ? "+" : "-"}${round2(Math.abs(delta))} ${delta > 0 ? "left over from" : "taken back for overspending in"} last month.`);
    return { category: l.category, limit };
  });
  return { lines: out, notes };
}

export interface NormalisedPlan {
  expectedIncome: number;
  savingsTarget: number;
  summary: string;
  lines: PlanLineInput[];
  /** Plain-language things the server changed or noticed (shown with the draft). */
  notes: string[];
}

/**
 * Clean a model proposal: known categories, merged duplicates, no negatives, and a total
 * that fits inside income minus the savings target. Over-budget plans are trimmed from the
 * discretionary lines first, then flexible; essentials are never cut.
 */
export function normaliseProposal(
  raw: PlanProposal,
  opts: { own?: readonly string[]; fallbackIncome?: number; stated?: StatedFigures } = {}
): NormalisedPlan {
  const notes: string[] = [];
  const stated = opts.stated;
  let income: number;
  if (stated?.income && stated.income > 0) {
    income = stated.income;
    if (raw.expectedIncome > 0 && Math.abs(raw.expectedIncome - income) > 0.5) {
      notes.push(`Your income of ${round2(income)} was used, as you wrote it.`);
    }
  } else {
    income = raw.expectedIncome > 0 ? raw.expectedIncome : (opts.fallbackIncome ?? 0);
    if (!(raw.expectedIncome > 0) && income > 0) {
      notes.push("You didn't say what you earn, so your typical monthly income from past months was used. Tell me your income to change it.");
    }
  }
  income = round2(Math.max(0, income));

  let savings = round2(Math.max(0, raw.savingsTarget));
  if (stated?.savings != null) savings = round2(stated.savings);
  else if (stated?.savingsPct != null) savings = round2((income * stated.savingsPct) / 100);
  if (savings > income) {
    savings = income;
    notes.push("The savings target was higher than income and was capped at income.");
  }

  const merged = new Map<string, PlanLineInput>();
  for (const l of raw.lines) {
    const category = snapCategory(l.category, opts.own);
    const limit = round2(Math.max(0, Number.isFinite(l.limit) ? l.limit : 0));
    const key = norm(category);
    const cur = merged.get(key);
    if (cur) {
      cur.limit = round2(cur.limit + limit);
      continue;
    }
    const mpw = l.maxPerWeek != null && l.maxPerWeek >= 0 ? Math.round(l.maxPerWeek) : null;
    merged.set(key, {
      category,
      limit,
      tier: tierFrom(l.tier),
      rationale: l.rationale?.trim() || null,
      maxPerWeek: mpw,
    });
  }
  const lines = [...merged.values()].filter((l) => l.limit > 0);

  const room = round2(income - savings);
  let over = round2(lines.reduce((s, l) => s + l.limit, 0) - room);
  if (income > 0 && over > 0.005) {
    const before = round2(over);
    for (const tier of ["DISCRETIONARY", "FLEXIBLE"] as const) {
      const group = lines.filter((l) => l.tier === tier);
      const pool = group.reduce((s, l) => s + l.limit, 0);
      if (pool <= 0 || over <= 0.005) continue;
      const take = Math.min(over, pool);
      const factor = (pool - take) / pool;
      for (const l of group) l.limit = round2(l.limit * factor);
      over = round2(lines.reduce((s, l) => s + l.limit, 0) - room);
    }
    notes.push(
      over > 0.005
        ? `Your essential spending alone is ${round2(over)} over what is left after savings. Raise income, lower the savings target, or trim an essential line.`
        : `The first draft was ${before} over your income after savings, so flexible and discretionary lines were scaled down to fit.`
    );
  }

  return {
    expectedIncome: income,
    savingsTarget: savings,
    summary: raw.summary.trim(),
    lines: lines.filter((l) => l.limit > 0),
    notes,
  };
}

/** Per-month equivalent of a budget set for another period (used to import the old budgets). */
export function monthlyEquivalent(amount: number, period: string): number {
  switch (period) {
    case "WEEKLY":
      return round2((amount * 52) / 12);
    case "QUARTERLY":
      return round2(amount / 3);
    case "YEARLY":
      return round2(amount / 12);
    default:
      return round2(amount);
  }
}

// ─── Tracking ──────────────────────────────────────────────────────────────────────────

export type LineStatus = "ON_TRACK" | "WATCH" | "OVER";

export interface LineTracking {
  category: string;
  tier: Tier;
  limit: number;
  spent: number;
  remaining: number;
  /** spent / limit, 0–∞ (not capped). */
  used: number;
  /** Where spending is heading at this pace (essentials are not extrapolated). */
  projected: number;
  status: LineStatus;
  /** What can still be spent per remaining day to stay inside the line (not for essentials). */
  safePerDay: number | null;
  count: number;
  perWeek: number;
  maxPerWeek: number | null;
  overFrequency: boolean;
}

export interface PlanTracking {
  today: string;
  periodStart: string;
  expectedDays: number;
  /** 1-based day of the month, capped at expectedDays. */
  dayNumber: number;
  daysLeft: number;
  /** The month ran past its expected length without being closed. */
  pastEnd: boolean;
  lines: LineTracking[];
  /** Spending in categories the plan has no line for. */
  unplanned: { category: string; spent: number; count: number }[];
  totals: {
    planned: number;
    spent: number;
    remaining: number;
    projected: number;
    income: number;
    incomeSoFar: number;
    saved: number;
    savingsTarget: number;
  };
  /** What can still be spent per day across flexible + discretionary lines. */
  flexibleSafePerDay: number | null;
  status: LineStatus;
}

const inWindow = (r: SpendRow, from: string, to: string) => r.date >= from && r.date <= to;

export function trackPlan(
  plan: PlanInput,
  rows: SpendRow[],
  today: string,
  incomeSoFar = 0
): PlanTracking {
  const rawElapsed = Math.max(1, daysBetween(plan.periodStart, today));
  const dayNumber = Math.min(rawElapsed, plan.expectedDays);
  const daysLeft = Math.max(0, plan.expectedDays - rawElapsed);
  const fraction = dayNumber / plan.expectedDays;
  const weeks = Math.max(dayNumber / 7, 1);
  const spend = rows.filter((r) => inWindow(r, plan.periodStart, today));

  const byCat = new Map<string, { spent: number; count: number; label: string }>();
  for (const r of spend) {
    const k = norm(r.category);
    const cur = byCat.get(k) ?? { spent: 0, count: 0, label: r.category };
    cur.spent += r.amount;
    cur.count += 1;
    byCat.set(k, cur);
  }

  const planned = new Set<string>();
  const lines: LineTracking[] = plan.lines.map((l) => {
    const k = norm(l.category);
    planned.add(k);
    const got = byCat.get(k) ?? { spent: 0, count: 0, label: l.category };
    const spent = round2(got.spent);
    const projected =
      l.tier === "ESSENTIAL" ? spent : round2(fraction > 0 ? spent / fraction : spent);
    let status: LineStatus = "ON_TRACK";
    if (spent > l.limit + 0.005) status = "OVER";
    else if (spent > 0 && projected > l.limit * (l.tier === "ESSENTIAL" ? 1.25 : 1.1)) status = "WATCH";
    const perWeek = round2(got.count / weeks);
    return {
      category: l.category,
      tier: l.tier,
      limit: l.limit,
      spent,
      remaining: round2(l.limit - spent),
      used: l.limit > 0 ? round2(spent / l.limit) : 0,
      projected,
      status,
      safePerDay:
        l.tier === "ESSENTIAL" || daysLeft === 0 ? null : round2(Math.max(0, l.limit - spent) / daysLeft),
      count: got.count,
      perWeek,
      maxPerWeek: l.maxPerWeek ?? null,
      overFrequency: l.maxPerWeek != null && perWeek > l.maxPerWeek + 0.0001 && got.count >= 2,
    };
  });

  const unplanned = [...byCat.entries()]
    .filter(([k]) => !planned.has(k))
    .map(([, v]) => ({ category: v.label, spent: round2(v.spent), count: v.count }))
    .sort((a, b) => b.spent - a.spent);

  const spent = round2(spend.reduce((s, r) => s + r.amount, 0));
  const plannedTotal = round2(plan.lines.reduce((s, l) => s + l.limit, 0));
  const unplannedSpent = unplanned.reduce((s, u) => s + u.spent, 0);
  const projected = round2(lines.reduce((s, l) => s + l.projected, 0) + unplannedSpent);
  const flexLines = lines.filter((l) => l.tier !== "ESSENTIAL");
  const flexRemaining = flexLines.reduce((s, l) => s + Math.max(0, l.remaining), 0);

  const status: LineStatus = lines.some((l) => l.status === "OVER")
    ? "OVER"
    : lines.some((l) => l.status === "WATCH") || projected > plannedTotal * 1.05
      ? "WATCH"
      : "ON_TRACK";

  return {
    today,
    periodStart: plan.periodStart,
    expectedDays: plan.expectedDays,
    dayNumber,
    daysLeft,
    pastEnd: rawElapsed > plan.expectedDays,
    lines,
    unplanned,
    totals: {
      planned: plannedTotal,
      spent,
      remaining: round2(plannedTotal - spent),
      projected,
      income: plan.expectedIncome,
      incomeSoFar: round2(incomeSoFar),
      saved: round2(incomeSoFar - spent),
      savingsTarget: plan.savingsTarget,
    },
    flexibleSafePerDay: daysLeft > 0 ? round2(flexRemaining / daysLeft) : null,
    status,
  };
}

// ─── Habits: how often, how much ───────────────────────────────────────────────────────

export interface HabitStat {
  /** A merchant or a category name. */
  name: string;
  kind: "merchant" | "category";
  /** For a merchant: its most common category. */
  category: string;
  count: number;
  total: number;
  avgTicket: number;
  perWeek: number;
  tier: Tier | null;
}

export interface Signals {
  merchants: HabitStat[];
  categories: HabitStat[];
  /** Repeated, non-essential habits: 3+ times and at least twice a week, biggest first. */
  frequent: HabitStat[];
}

export function spendingSignals(plan: PlanInput, rows: SpendRow[], today: string): Signals {
  const dayNumber = Math.min(Math.max(1, daysBetween(plan.periodStart, today)), plan.expectedDays);
  const weeks = Math.max(dayNumber / 7, 1);
  const spend = rows.filter((r) => inWindow(r, plan.periodStart, today));
  const tierOf = new Map(plan.lines.map((l) => [norm(l.category), l.tier] as const));

  const mk = (kind: HabitStat["kind"], group: Map<string, SpendRow[]>): HabitStat[] =>
    [...group.entries()].map(([, rs]) => {
      const total = rs.reduce((s, r) => s + r.amount, 0);
      const cats = new Map<string, number>();
      for (const r of rs) cats.set(r.category, (cats.get(r.category) ?? 0) + 1);
      const category = [...cats.entries()].sort((a, b) => b[1] - a[1])[0][0];
      return {
        name: kind === "merchant" ? rs[0].merchant : rs[0].category,
        kind,
        category,
        count: rs.length,
        total: round2(total),
        avgTicket: round2(total / rs.length),
        perWeek: round2(rs.length / weeks),
        tier: tierOf.get(norm(category)) ?? null,
      };
    });

  const group = (key: (r: SpendRow) => string) => {
    const m = new Map<string, SpendRow[]>();
    for (const r of spend) {
      const k = norm(key(r));
      if (!k) continue;
      m.set(k, [...(m.get(k) ?? []), r]);
    }
    return m;
  };
  const byTotal = (a: HabitStat, b: HabitStat) => b.total - a.total || a.name.localeCompare(b.name);
  const merchants = mk("merchant", group((r) => r.merchant)).sort(byTotal);
  const categories = mk("category", group((r) => r.category)).sort(byTotal);
  const frequent = [...merchants, ...categories]
    .filter((h) => h.tier !== "ESSENTIAL" && h.count >= 3 && h.perWeek >= 2)
    .sort(byTotal)
    .slice(0, 8);
  return { merchants, categories, frequent };
}

// ─── Review (model advice, numbers by us) ──────────────────────────────────────────────

const verdictFrom = (v: unknown): "UNPRODUCTIVE" | "NEUTRAL" | "PRODUCTIVE" => {
  const s = String(v ?? "").toUpperCase();
  if (s.startsWith("UNPROD") || s === "WASTE" || s === "WASTEFUL") return "UNPRODUCTIVE";
  if (s.startsWith("PROD") || s === "ESSENTIAL" || s === "VALUABLE") return "PRODUCTIVE";
  return "NEUTRAL";
};

export const ReviewSchema = z.object({
  headline: z.string().default(""),
  assessment: z.string().default(""),
  actions: z
    .array(
      z.object({
        target: z.string(),
        verdict: z.string().default("NEUTRAL"),
        advice: z.string(),
        targetPerWeek: z.coerce.number().nullish(),
      })
    )
    .max(8)
    .default([]),
  wins: z.array(z.string()).max(4).default([]),
});
export type RawReview = z.infer<typeof ReviewSchema>;

export interface ReviewAction {
  target: string;
  kind: "merchant" | "category";
  category: string;
  verdict: "UNPRODUCTIVE" | "NEUTRAL" | "PRODUCTIVE";
  advice: string;
  currentPerWeek: number;
  targetPerWeek: number | null;
  avgTicket: number;
  /** What cutting to the target frequency would save over the rest of the month. */
  estimatedSaving: number | null;
}

export interface Review {
  headline: string;
  assessment: string;
  actions: ReviewAction[];
  wins: string[];
}

/**
 * Keep only advice about things that really appear in this month's spending, and work out
 * the saving ourselves from the habit's own numbers — never from the model's arithmetic.
 */
export function finaliseReview(raw: RawReview, signals: Signals, daysLeft: number): Review {
  const stats = [...signals.merchants, ...signals.categories];
  const find = (name: string) => stats.find((s) => norm(s.name) === norm(name));
  const weeksLeft = daysLeft / 7;
  const seen = new Set<string>();
  const actions: ReviewAction[] = [];
  for (const a of raw.actions) {
    const stat = find(a.target);
    if (!stat || seen.has(`${stat.kind}:${norm(stat.name)}`)) continue;
    seen.add(`${stat.kind}:${norm(stat.name)}`);
    const t = a.targetPerWeek != null && a.targetPerWeek >= 0 ? a.targetPerWeek : null;
    const saving =
      t != null && t < stat.perWeek ? round2((stat.perWeek - t) * stat.avgTicket * weeksLeft) : null;
    actions.push({
      target: stat.name,
      kind: stat.kind,
      category: stat.category,
      verdict: verdictFrom(a.verdict),
      advice: a.advice.trim(),
      currentPerWeek: stat.perWeek,
      targetPerWeek: t,
      avgTicket: stat.avgTicket,
      estimatedSaving: saving,
    });
  }
  return {
    headline: raw.headline.trim(),
    assessment: raw.assessment.trim(),
    actions,
    wins: raw.wins.map((w) => w.trim()).filter(Boolean),
  };
}
