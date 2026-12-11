import { describe, it, expect } from "vitest";
import { budgetAlerts } from "@/lib/budget-alerts";

const line = (category: string, limit: number, spent: number) => ({ category, limit, spent, tier: "FLEXIBLE" });

describe("budgetAlerts", () => {
  it("flags lines at 80% and over, once", () => {
    const lines = [line("Dining", 100, 85), line("Fuel", 100, 120), line("Rent", 100, 50), line("Zero", 0, 5)];
    const first = budgetAlerts("2026-12-01", lines, new Set());
    expect(first.map((a) => a.key)).toEqual(["2026-12-01|Dining|close", "2026-12-01|Fuel|over"]);
    expect(first[1].body).toContain("20 over");
    const again = budgetAlerts("2026-12-01", lines, new Set(first.map((a) => a.key)));
    expect(again).toEqual([]);
  });
  it("fires again for a new month and when a close line goes over", () => {
    const seen = new Set(["2026-12-01|Dining|close"]);
    expect(budgetAlerts("2027-01-01", [line("Dining", 100, 90)], seen)).toHaveLength(1);
    expect(budgetAlerts("2026-12-01", [line("Dining", 100, 101)], seen)[0].key).toBe("2026-12-01|Dining|over");
  });
});
