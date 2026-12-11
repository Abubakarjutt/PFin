import { describe, it, expect } from "vitest";
import { buildHistory } from "@/server/services/budget-history";

const plan = (periodStart: string, food: number) => ({
  periodStart,
  expectedDays: 30,
  expectedIncome: 3000,
  savingsTarget: 300,
  lines: [{ category: "Groceries", limit: food }, { category: "Fuel", limit: 100 }],
});
const d = (date: string, category: string, amount: number) => ({ date, type: "DEBIT" as const, category, amount });

describe("buildHistory", () => {
  it("compares each month's plan with what was spent in it", () => {
    const h = buildHistory(
      [plan("2026-10-01", 200), plan("2026-11-01", 200)],
      [d("2026-10-05", "Groceries", 250), d("2026-10-06", "Pets", 40), d("2026-11-02", "Groceries", 150), { date: "2026-11-03", type: "CREDIT", category: "Salary", amount: 3000 }]
    );
    expect(h.months.map((m) => m.periodStart)).toEqual(["2026-11-01", "2026-10-01"]);
    const oct = h.months[1];
    expect(oct.periodEnd).toBe("2026-10-31");
    expect(oct.lines[0]).toMatchObject({ category: "Groceries", spent: 250, over: true });
    expect(oct.unplannedSpent).toBe(40);
    expect(h.months[0]).toMatchObject({ spent: 150, income: 3000, saved: 2850 });
  });
  it("reports categories over in consecutive recent months", () => {
    const h = buildHistory(
      [plan("2026-09-01", 100), plan("2026-10-01", 100), plan("2026-11-01", 100)],
      [d("2026-09-02", "Groceries", 150), d("2026-10-02", "Groceries", 130), d("2026-11-02", "Groceries", 120), d("2026-11-03", "Fuel", 150)]
    );
    expect(h.repeatOver).toEqual([{ category: "Groceries", months: 3, avgOverBy: 33.33 }]);
  });
  it("is empty with no plans", () => {
    expect(buildHistory([], [])).toEqual({ months: [], repeatOver: [] });
  });
});
