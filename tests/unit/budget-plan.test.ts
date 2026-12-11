import { describe, it, expect } from "vitest";
import {
  PlanProposalSchema,
  finaliseReview,
  carryOver,
  monthlyEquivalent,
  normaliseProposal,
  parseStatedFigures,
  snapCategory,
  spendingSignals,
  trackPlan,
  type PlanInput,
  type SpendRow,
} from "@/server/services/budget-plan.service";

const proposal = (o: Partial<ReturnType<typeof PlanProposalSchema.parse>> = {}) =>
  PlanProposalSchema.parse({ summary: "s", expectedIncome: 3000, savingsTarget: 600, lines: [], ...o });

describe("normaliseProposal", () => {
  it("snaps categories, merges duplicates and drops empty lines", () => {
    const n = normaliseProposal(
      proposal({
        lines: [
          { category: "groceries", limit: 400, tier: "essential" },
          { category: "Groceries", limit: 100, tier: "ESSENTIAL" },
          { category: "Pets", limit: 50, tier: "wants" },
          { category: "Parking", limit: 0, tier: "FLEXIBLE" },
        ],
      })
    );
    expect(n.lines.map((l) => [l.category, l.limit, l.tier])).toEqual([
      ["Groceries", 500, "ESSENTIAL"],
      ["Pets", 50, "DISCRETIONARY"],
    ]);
  });

  it("scales discretionary then flexible lines down to fit income minus savings, never essentials", () => {
    const n = normaliseProposal(
      proposal({
        lines: [
          { category: "Rent & Mortgage", limit: 1200, tier: "ESSENTIAL" },
          { category: "Groceries", limit: 600, tier: "FLEXIBLE" },
          { category: "Restaurants & Cafes", limit: 800, tier: "DISCRETIONARY" },
        ],
      })
    ); // room = 2400, asked 2600 → cut 200 from discretionary only
    const by = Object.fromEntries(n.lines.map((l) => [l.category, l.limit]));
    expect(by["Rent & Mortgage"]).toBe(1200);
    expect(by["Groceries"]).toBe(600);
    expect(by["Restaurants & Cafes"]).toBe(600);
    expect(n.notes.join(" ")).toMatch(/scaled down/);
    expect(n.lines.reduce((s, l) => s + l.limit, 0)).toBeLessThanOrEqual(2400.01);
  });

  it("warns instead of cutting when essentials alone don't fit", () => {
    const n = normaliseProposal(
      proposal({ expectedIncome: 1000, savingsTarget: 0, lines: [{ category: "Rent & Mortgage", limit: 1500, tier: "ESSENTIAL" }] })
    );
    expect(n.lines[0].limit).toBe(1500);
    expect(n.notes.join(" ")).toMatch(/essential spending alone/);
  });

  it("uses the fallback income when the model gives none and caps savings at income", () => {
    const n = normaliseProposal(proposal({ expectedIncome: 0, savingsTarget: 9999, lines: [] }), { fallbackIncome: 2000 });
    expect(n.expectedIncome).toBe(2000);
    expect(n.savingsTarget).toBe(2000);
  });

  it("accepts numbers sent as strings by smaller models", () => {
    const p = PlanProposalSchema.parse({ summary: "", expectedIncome: "3000", savingsTarget: "10", lines: [{ category: "Groceries", limit: "250.5" }] });
    expect(p.lines[0].limit).toBe(250.5);
  });
});

describe("snapCategory / monthlyEquivalent", () => {
  it("prefers the user's own categories, then built-in, then keeps a custom name", () => {
    expect(snapCategory("petrol", ["Petrol"])).toBe("Petrol");
    expect(snapCategory("Fuel & Gas")).toBe("Fuel & Gas");
    expect(snapCategory("  Board   games ")).toBe("Board games");
    expect(snapCategory("")).toBe("Other");
  });
  it("converts other periods to a month", () => {
    expect(monthlyEquivalent(100, "WEEKLY")).toBe(433.33);
    expect(monthlyEquivalent(300, "QUARTERLY")).toBe(100);
    expect(monthlyEquivalent(1200, "YEARLY")).toBe(100);
    expect(monthlyEquivalent(50, "MONTHLY")).toBe(50);
  });
});

const plan: PlanInput = {
  periodStart: "2026-12-01",
  expectedDays: 30,
  expectedIncome: 3000,
  savingsTarget: 600,
  lines: [
    { category: "Rent & Mortgage", limit: 1000, tier: "ESSENTIAL" },
    { category: "Groceries", limit: 400, tier: "FLEXIBLE" },
    { category: "Restaurants & Cafes", limit: 150, tier: "DISCRETIONARY", maxPerWeek: 1 },
  ],
};
const row = (date: string, merchant: string, category: string, amount: number): SpendRow => ({ date, merchant, category, amount });

describe("trackPlan", () => {
  const rows = [
    row("2026-12-01", "Landlord", "Rent & Mortgage", 1000),
    row("2026-12-02", "Market", "Groceries", 100),
    row("2026-12-03", "Cafe Nero", "Restaurants & Cafes", 20),
    row("2026-12-05", "Cafe Nero", "Restaurants & Cafes", 20),
    row("2026-12-08", "Cafe Nero", "Restaurants & Cafes", 20),
    row("2026-12-09", "Cafe Nero", "Restaurants & Cafes", 20),
    row("2026-12-10", "Gadget Shop", "Electronics & Tech", 80),
    row("2026-11-30", "Old", "Groceries", 999), // before the month
    row("2026-12-20", "Future", "Groceries", 999), // after "today"
  ];
  const t = trackPlan(plan, rows, "2026-12-10", 3000);
  const line = (c: string) => t.lines.find((l) => l.category === c)!;

  it("counts only the month so far and finds the day", () => {
    expect(t.dayNumber).toBe(10);
    expect(t.daysLeft).toBe(20);
    expect(t.totals.spent).toBe(1260);
    expect(t.pastEnd).toBe(false);
  });

  it("does not extrapolate essentials, and flags a line heading over", () => {
    expect(line("Rent & Mortgage").status).toBe("ON_TRACK");
    expect(line("Rent & Mortgage").projected).toBe(1000);
    // 80 spent in 10 of 30 days → 240 projected vs 150 limit
    expect(line("Restaurants & Cafes").projected).toBe(240);
    expect(line("Restaurants & Cafes").status).toBe("WATCH");
    expect(line("Groceries").projected).toBe(300);
    expect(line("Groceries").status).toBe("ON_TRACK");
    expect(t.status).toBe("WATCH");
  });

  it("flags frequency over the plan's weekly cap", () => {
    const eat = line("Restaurants & Cafes");
    expect(eat.count).toBe(4);
    expect(eat.perWeek).toBe(2.8);
    expect(eat.overFrequency).toBe(true);
    expect(line("Groceries").overFrequency).toBe(false);
  });

  it("reports spending outside the plan and a safe daily amount", () => {
    expect(t.unplanned).toEqual([{ category: "Electronics & Tech", spent: 80, count: 1 }]);
    // flexible + discretionary remaining = (400-100) + (150-80) = 370 over 20 days
    expect(t.flexibleSafePerDay).toBe(18.5);
    expect(line("Groceries").safePerDay).toBe(15);
    expect(line("Rent & Mortgage").safePerDay).toBeNull();
    expect(t.totals.saved).toBe(1740);
  });

  it("marks OVER once spent passes the limit, and notices a month that ran long", () => {
    const over = trackPlan(plan, [row("2026-12-02", "X", "Groceries", 450)], "2027-01-05");
    expect(over.lines.find((l) => l.category === "Groceries")!.status).toBe("OVER");
    expect(over.status).toBe("OVER");
    expect(over.pastEnd).toBe(true);
    expect(over.daysLeft).toBe(0);
    expect(over.flexibleSafePerDay).toBeNull();
  });

  it("matches categories case-insensitively", () => {
    const x = trackPlan(plan, [row("2026-12-02", "X", "groceries", 50)], "2026-12-10");
    expect(x.lines.find((l) => l.category === "Groceries")!.spent).toBe(50);
    expect(x.unplanned).toEqual([]);
  });
});

describe("spendingSignals + finaliseReview", () => {
  const rows = [
    row("2026-12-01", "Landlord", "Rent & Mortgage", 1000),
    ...["2026-12-02", "2026-12-04", "2026-12-06", "2026-12-08", "2026-12-09"].map((d) =>
      row(d, "Cafe Nero", "Restaurants & Cafes", 10)
    ),
    row("2026-12-03", "Market", "Groceries", 60),
  ];
  const sig = spendingSignals(plan, rows, "2026-12-10");

  it("finds repeated non-essential habits only", () => {
    expect(sig.frequent.map((h) => h.name)).toEqual(["Cafe Nero", "Restaurants & Cafes"]);
    const cafe = sig.merchants.find((m) => m.name === "Cafe Nero")!;
    expect(cafe).toMatchObject({ count: 5, total: 50, avgTicket: 10, perWeek: 3.5, category: "Restaurants & Cafes", tier: "DISCRETIONARY" });
    expect(sig.frequent.some((h) => h.name === "Landlord")).toBe(false);
  });

  it("drops advice about things that aren't in the data and computes savings itself", () => {
    const review = finaliseReview(
      {
        headline: "h",
        assessment: "a",
        wins: [" ok "],
        actions: [
          { target: "cafe nero", verdict: "unproductive", advice: "Make coffee at home", targetPerWeek: 1 },
          { target: "Starbucks", verdict: "unproductive", advice: "invented", targetPerWeek: 0 },
          { target: "Cafe Nero", verdict: "x", advice: "duplicate", targetPerWeek: 0 },
        ],
      },
      sig,
      20
    );
    expect(review.actions).toHaveLength(1);
    const a = review.actions[0];
    expect(a.target).toBe("Cafe Nero");
    expect(a.verdict).toBe("UNPRODUCTIVE");
    // (3.5 - 1) per week × 10 each × (20/7) weeks left
    expect(a.estimatedSaving).toBe(71.43);
    expect(review.wins).toEqual(["ok"]);
  });

  it("gives no saving when the target isn't lower than today's habit", () => {
    const r = finaliseReview(
      { headline: "", assessment: "", wins: [], actions: [{ target: "Cafe Nero", verdict: "NEUTRAL", advice: "fine", targetPerWeek: 5 }] },
      sig,
      20
    );
    expect(r.actions[0].estimatedSaving).toBeNull();
  });
});

describe("parseStatedFigures", () => {
  it("reads monthly income and savings amounts", () => {
    expect(parseStatedFigures("I earn $5,000 a month and want to save 500")).toEqual({ income: 5000, savings: 500, savingsPct: null });
    expect(parseStatedFigures("my salary is 80k per year")).toMatchObject({ income: 6666.67 });
    expect(parseStatedFigures("I make 1200 per week")).toMatchObject({ income: 5200 });
    expect(parseStatedFigures("income of Rs 150,000, save 20%")).toEqual({ income: 150000, savings: null, savingsPct: 20 });
  });
  it("returns nothing when no figures are given", () => {
    expect(parseStatedFigures("cut eating out")).toEqual({ income: null, savings: null, savingsPct: null });
  });
});

describe("normaliseProposal with stated figures", () => {
  it("uses the income and savings the user wrote over the model's", () => {
    const n = normaliseProposal(
      proposal({ expectedIncome: 61000, savingsTarget: 0, lines: [{ category: "Groceries", limit: 400, tier: "ESSENTIAL" }] }),
      { fallbackIncome: 61666, stated: { income: 5000, savings: null, savingsPct: 10 } }
    );
    expect(n.expectedIncome).toBe(5000);
    expect(n.savingsTarget).toBe(500);
  });
});

describe("carryOver", () => {
  it("adds leftovers and takes back overspend on non-essentials, capped at half, never touching essentials", () => {
    const spent = new Map([["groceries", 100], ["eatingout", 300], ["fuel", 90], ["rent", 50]]);
    const r = carryOver(
      [
        { category: "Rent", limit: 1000, tier: "ESSENTIAL" },
        { category: "Groceries", limit: 400, tier: "FLEXIBLE" },
        { category: "Eating out", limit: 200, tier: "DISCRETIONARY" },
        { category: "Fuel", limit: 100, tier: "FLEXIBLE" },
        { category: "Pets", limit: 50, tier: "FLEXIBLE" },
      ],
      spent
    );
    expect(r.lines.map((l) => l.limit)).toEqual([1000, 600, 100, 110, 75]);
    expect(r.notes).toHaveLength(4);
  });
});
