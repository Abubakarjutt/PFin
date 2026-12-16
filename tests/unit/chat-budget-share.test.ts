import { describe, it, expect } from "vitest";
import { canonicalizeCall, validateProposal } from "@/server/services/chat-approval";
import { applyEdits, editableFields } from "@/server/services/chat-edits";
import { buildToolSummary } from "@/server/services/chat-summary";
import { NAMED_TOOLS } from "@/server/services/chat.service";

describe("the budget-share chat tools", () => {
  it("are named tools, so the model can call them directly", () => {
    for (const t of ["set_budget_share", "add_budget_line", "remove_budget_line", "rename_budget_group", "add_budget_group"]) expect(NAMED_TOOLS.has(t)).toBe(true);
  });

  it("are refused at proposal time when something is missing", () => {
    expect(validateProposal({ tool: "set_budget_share", args: { percent: 5 } })).toMatch(/name is required/);
    expect(validateProposal({ tool: "set_budget_share", args: { name: "Groceries" } })).toBeNull(); // percent/amount is checked against the plan
    expect(validateProposal({ tool: "set_budget_share", args: { name: "Groceries", percent: "lots" } })).toMatch(/must be a number/);
    expect(validateProposal({ tool: "add_budget_line", args: { category: "Parking" } })).toMatch(/group are required/);
    expect(validateProposal({ tool: "remove_budget_line", args: {} })).toMatch(/category is required/);
    expect(validateProposal({ tool: "set_budget_share", args: { name: "Groceries", percent: 5 } })).toBeNull();
  });

  it("check rename and create arguments", () => {
    expect(validateProposal({ tool: "rename_budget_group", args: { name: "Living" } })).toMatch(/newName/);
    expect(validateProposal({ tool: "add_budget_group", args: { name: "Pets", category: "Pet Care" } })).toMatch(/percent/);
    expect(validateProposal({ tool: "add_budget_group", args: { name: "Pets", category: "Pet Care", percent: 4 } })).toBeNull();
  });

  it("snap a new category to a real one before the card is shown", () => {
    const c = canonicalizeCall({ tool: "add_budget_line", args: { category: "restaurants", group: "Food", percent: 5 } });
    expect(c.args.category).toBe("Restaurants & Cafes");
  });

  it("let the user correct the share on the card before approving", () => {
    const args = { name: "Groceries", percent: 80 };
    expect(editableFields("set_budget_share", args)).toEqual([{ key: "percent", label: "Share (%)", type: "number", value: "80" }]);
    expect(editableFields("set_budget_share", { name: "Groceries", amount: 900 })[0]).toMatchObject({ key: "amount" });
    expect(applyEdits("set_budget_share", args, { percent: "75" })).toEqual({ args: { name: "Groceries", percent: 75 } });
    expect("error" in applyEdits("set_budget_share", args, { name: "Everything" })).toBe(true);
    expect("error" in applyEdits("set_budget_share", args, { percent: "-3" })).toBe(true);
  });

  it("report what changed in the confirmation line", () => {
    const line = buildToolSummary([{ tool: "set_budget_share", success: true, data: { summary: "Groceries 70% → 80% (1078 → 1232)" } }]);
    expect(line).toBe("✓ Groceries 70% → 80% (1078 → 1232)");
  });
});
