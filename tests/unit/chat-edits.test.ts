import { describe, it, expect } from "vitest";
import { applyEdits, editableFields } from "@/server/services/chat-edits";

const expense = { merchantName: "Cafe", amount: 12, type: "EXPENSE", category: "Groceries", date: "2026-12-01", goal: "Trip" };

describe("corrections on an approval card", () => {
  it("changes only the offered fields and leaves the rest as proposed", () => {
    expect(applyEdits("add_pf_transaction", expense, { amount: "15.509" })).toEqual({ args: { ...expense, amount: 15.51 } });
    for (const key of ["type", "goal", "organisationId", "__proto__"]) {
      expect(applyEdits("add_pf_transaction", expense, { [key]: "x" })).toHaveProperty("error");
    }
  });

  it("refuses amounts, dates and names that can't be saved", () => {
    for (const edits of [{ amount: "0" }, { amount: "-4" }, { amount: "abc" }, { date: "tomorrow" }, { merchantName: " " }] as Record<string, string>[]) {
      expect(applyEdits("add_pf_transaction", expense, edits)).toHaveProperty("error");
    }
  });

  it("edits one line of several budgets without touching the original", () => {
    const args = { budgets: [{ category: "Groceries", limitAmount: 300 }, { category: "Fuel", limitAmount: 90 }] };
    expect(applyEdits("set_budgets", args, { "limit:1": "120" })).toEqual({
      args: { budgets: [args.budgets[0], { category: "Fuel", limitAmount: 120 }] },
    });
    expect(args.budgets[1]!.limitAmount).toBe(90);
    expect(applyEdits("set_budgets", args, { "limit:7": "1" })).toHaveProperty("error");
  });

  it("offers nothing to edit on other actions", () => {
    expect(editableFields("app_action", { action: "goals.delete" })).toEqual([]);
  });
});
