import { describe, it, expect } from "vitest";
import { guessPfCategory, resolveBudgetCategory } from "@/server/services/pf-categories.service";
import { canonicalizeCall, claimsUnbackedAction } from "@/server/services/chat-approval";
import { resolvePfCategory, snapPfCategory } from "@/server/services/pf-categories.service";

describe("guessPfCategory", () => {
  it("reads a category off everyday words", () => {
    expect(guessPfCategory("Starbucks", "coffee")).toBe("Restaurants & Cafes");
    expect(guessPfCategory("Uber")).toBe("Ride-sharing & Taxis");
    expect(guessPfCategory("Netflix")).toBe("Movies & Streaming");
    expect(guessPfCategory("Mystery Ltd", undefined)).toBeNull();
  });
});

describe("resolveBudgetCategory", () => {
  it("snaps a short name to the built-in category so the budget counts that spending", () => {
    expect(resolveBudgetCategory("Restaurants")).toBe("Restaurants & Cafes");
    expect(resolveBudgetCategory("groceries")).toBe("Groceries");
  });
  it("keeps the user's own category and brand-new custom names", () => {
    expect(resolveBudgetCategory("Petrol", ["Petrol"])).toBe("Petrol");
    expect(resolveBudgetCategory("Pets")).toBe("Pets");
  });
});

describe("claimsUnbackedAction", () => {
  it("catches 'I've set a budget' with no action taken", () => {
    expect(claimsUnbackedAction("I've set a $100 monthly budget for Restaurants.")).toBe(true);
    expect(claimsUnbackedAction("You spent $18 on Uber.")).toBe(false);
  });

  it("catches a claim that an approval card exists (the missing-transaction bug)", () => {
    expect(claimsUnbackedAction("I've prepared the transaction for 2170 in Shopping.")).toBe(true);
    expect(claimsUnbackedAction("I've prepared the transaction for Dayyan's Toy.")).toBe(true);
    expect(claimsUnbackedAction("The transaction for 2170 in Shopping is still pending your approval.")).toBe(true);
    expect(claimsUnbackedAction("Here it is, ready for your approval.")).toBe(true);
    expect(claimsUnbackedAction("Approve it to save.")).toBe(true);
    // ordinary answers are left alone
    expect(claimsUnbackedAction("You can approve or reject each card below.")).toBe(false);
    expect(claimsUnbackedAction("Your groceries are PKR 37,944 so far this month.")).toBe(false);
  });
});

describe("everyday words file under the built-in category (the 'Petrol' bug)", () => {
  it("snaps petrol-like names to Fuel & Gas instead of inventing a category or falling to Other", () => {
    expect(resolvePfCategory("Petrol", [])).toBe("Fuel & Gas");
    expect(resolvePfCategory("petrol", [])).toBe("Fuel & Gas");
    expect(resolvePfCategory("Diesel", [])).toBe("Fuel & Gas");
    expect(resolvePfCategory("Fuel & Gas", [])).toBe("Fuel & Gas");
  });

  it("an exact category the user tracks wins over a built-in guess", () => {
    expect(resolvePfCategory("Petrol", ["Petrol"])).toBe("Petrol");
  });

  it("an unresolved category falls back to the user's own category named in the merchant, then to the words", () => {
    expect(snapPfCategory("Bills", ["Milk Bill", "Maid"], "Milk Bill", "Milk Bill")).toBe("Milk Bill");
    expect(snapPfCategory("zzz", [], "Sarmad Petroleum", "diesel")).toBe("Fuel & Gas");
    expect(snapPfCategory("zzz", [], "Mystery", "thing")).toBe("Other");
  });

  it("the generic create-transaction action is snapped too, not saved as typed", () => {
    const call = { tool: "app_action", args: { action: "statementTransactions.create", input: { amount: 14000, type: "EXPENSE", category: "Petrol", merchantName: "Car", description: "for car" } } };
    const out = canonicalizeCall(call, []);
    // …and it becomes the chat's own transaction action, whose card can be edited
    expect(out.tool).toBe("add_pf_transaction");
    expect(out.args.category).toBe("Fuel & Gas");
    // other actions are untouched
    const other = { tool: "app_action", args: { action: "goals.contribute", input: { category: "Petrol" } } };
    expect(canonicalizeCall(other, [])).toEqual(other);
  });

  it("a spoken expense with no date, description or merchant is filled in, not asked for", () => {
    const call = { tool: "app_action", args: { action: "statementTransactions.create", input: { amount: 300, type: "DEBIT", category: "yogurt" } } };
    const input = canonicalizeCall(call, []).args as Record<string, unknown>;
    expect(input.type).toBe("EXPENSE");
    expect(input.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(input.merchantName).toBe("yogurt");
    expect(input.description).toBe("yogurt");
    expect(input.amount).toBe(300);
    // what the model did give is kept
    const kept = canonicalizeCall({ tool: "app_action", args: { action: "statementTransactions.create", input: { amount: 5, type: "DEBIT", category: "Groceries", date: "2026-01-02", merchantName: "Al-Fatah", description: "weekly" } } }, []).args as Record<string, unknown>;
    expect(kept).toMatchObject({ date: "2026-01-02", merchantName: "Al-Fatah", description: "weekly" });
  });

  it("add_pf_transaction without a merchant uses what the user said instead of asking", () => {
    const a = canonicalizeCall({ tool: "add_pf_transaction", args: { amount: 200, type: "EXPENSE", category: "Groceries" } }, []).args;
    expect(a.merchantName).toBe("Groceries");
    const b = canonicalizeCall({ tool: "add_pf_transaction", args: { amount: 200, type: "EXPENSE", description: "grocieries" } }, []).args;
    expect(b.merchantName).toBe("grocieries");
    const c = canonicalizeCall({ tool: "add_pf_transaction", args: { amount: 200, merchantName: "Al-Fatah" } }, []).args;
    expect(c.merchantName).toBe("Al-Fatah");
    // a missing amount is still refused
    expect(canonicalizeCall({ tool: "add_pf_transaction", args: { category: "Groceries" } }, []).args.merchantName).toBe("Groceries");
  });
});
