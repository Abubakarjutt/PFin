import { describe, expect, it } from "vitest";
import {
  normalizeAmount,
  parseCsvBuffer,
  sanitizeParsed,
  deduplicateIncoming,
} from "@/server/services/statement-parser.service";
import {
  calcBudgetUtilization,
  calcGoalProgress,
  calcRecurringSummary,
} from "@/server/services/easyfinance.service";
import { JURISDICTIONS, dateToFiscalYear } from "@/lib/tax/sections";

describe("normalizeAmount", () => {
  it.each([
    ["1,200.50", 1200.5, "CREDIT"],
    ["-1,200.50", 1200.5, "DEBIT"],
    ["(1,200.50)", 1200.5, "DEBIT"],
    ["1,200.50-", 1200.5, "DEBIT"],
    ["1,200.50 DR", 1200.5, "DEBIT"],
    ["1,200.50 CR", 1200.5, "CREDIT"],
    ["PKR 1,200.50", 1200.5, "CREDIT"],
    ["-Rs. 3,000", 3000, "DEBIT"],
    ["$45", 45, "CREDIT"],
    ["1.200,50", 1200.5, "CREDIT"],
    ["-1200,5", 1200.5, "DEBIT"],
    ["Rs 12,345", 12345, "CREDIT"],
    ["0.99", 0.99, "CREDIT"],
  ])("%s", (raw, amount, type) => {
    expect(normalizeAmount(raw)).toEqual({ amount, type });
  });
  it("refuses what is not one number", () => {
    expect(() => normalizeAmount("")).toThrow();
    expect(() => normalizeAmount("n/a")).toThrow();
    expect(() => normalizeAmount("1.200.50")).toThrow();
  });
});

describe("CSV dates and amounts", () => {
  const csv = (rows: string[]) =>
    Buffer.from(["Date,Description,Amount", ...rows].join("\n"));
  const map = { date: 0, description: 1, amount: 2 };
  it("reads day/month dates when the day is above 12", () => {
    const [r] = parseCsvBuffer(csv(["13/02/2025,Shop,-10"]), map);
    expect(r.date).toBe("2025-02-13");
  });
  it("keeps month/day when both fit", () => {
    expect(parseCsvBuffer(csv(["03/04/2025,Shop,-10"]), map)[0].date).toBe("2025-03-03".replace("03-03", "03-04"));
  });
  it("drops impossible dates and zero amounts", () => {
    expect(parseCsvBuffer(csv(["2025-02-30,Shop,-10", "2025-02-10,Zero,0", "2025-02-10,Ok,-5"]), map)).toHaveLength(1);
  });
});

describe("sanitizeParsed", () => {
  it("keeps real rows, uses the absolute value, and rounds to cents", () => {
    const rows = sanitizeParsed([
      { date: "2025-01-05", amount: -12.345 },
      { date: "2025-13-05", amount: 5 },
      { date: "garbage", amount: 5 },
      { date: "2025-01-05", amount: NaN },
      { date: "2025-01-05", amount: 0 },
      { date: "2025-01-05", amount: Infinity },
    ]);
    expect(rows).toEqual([{ date: "2025-01-05", amount: 12.35 }]);
  });
  it("is applied to every import through deduplicateIncoming", () => {
    const out = deduplicateIncoming([
      { date: "2025-01-05", description: "A", amount: -50, type: "DEBIT" },
      { date: "2025-01-05", description: "B", amount: NaN, type: "DEBIT" },
    ]);
    expect(out).toEqual([{ date: "2025-01-05", description: "A", amount: 50, type: "DEBIT" }]);
  });
});

describe("percentages never claim a finished state early", () => {
  it("goal progress", () => {
    expect(calcGoalProgress(995, 1000)).toBe(99);
    expect(calcGoalProgress(1000, 1000)).toBe(100);
    expect(calcGoalProgress(1500, 1000)).toBe(100);
    expect(calcGoalProgress(0, 0)).toBe(0);
  });
  it("budget utilisation", () => {
    expect(calcBudgetUtilization(995, 1000)).toBe(99);
    expect(calcBudgetUtilization(1000, 1000)).toBe(100);
    expect(calcBudgetUtilization(1200, 1000)).toBe(100);
  });
});

describe("recurring monthly equivalents", () => {
  it("weekly, fortnightly and daily use the exact calendar ratio", () => {
    const s = calcRecurringSummary([
      { amount: 1200, frequency: "WEEKLY", type: "EXPENSE" },
      { amount: 1200, frequency: "FORTNIGHTLY", type: "EXPENSE" },
      { amount: 12, frequency: "DAILY", type: "EXPENSE" },
    ]);
    expect(s.monthlyExpense).toBeCloseTo(1200 * (52 / 12) + 1200 * (26 / 12) + 12 * (365 / 12), 2);
    // 52 weekly payments a year is the same money as 12 months of the monthly figure.
    expect(calcRecurringSummary([{ amount: 100, frequency: "WEEKLY", type: "EXPENSE" }]).monthlyExpense * 12).toBeCloseTo(5200, 1);
  });
});

describe("fiscal years are UTC date ranges", () => {
  it.each(Object.values(JURISDICTIONS))("$code: bounds sit on UTC calendar days and tile the timeline", (cfg) => {
    const start = cfg.fiscalYearStart(2025);
    expect(start.getUTCHours()).toBe(0);
    // The day before the start belongs to the previous year, the start day to this one.
    const before = new Date(start.getTime() - 86_400_000);
    expect(dateToFiscalYear(before, cfg)).toBe(2024);
    expect(dateToFiscalYear(start, cfg)).toBe(2025);
    // The last day (UTC midnight, as stored) is still inside.
    const end = cfg.fiscalYearEnd(2025);
    const lastDay = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate()));
    expect(dateToFiscalYear(lastDay, cfg)).toBe(2025);
    expect(dateToFiscalYear(new Date(lastDay.getTime() + 86_400_000), cfg)).toBe(2026);
  });
});
