import { describe, it, expect } from "vitest";
import { guessPfCategory, resolveBudgetCategory } from "@/server/services/pf-categories.service";
import { claimsUnbackedAction } from "@/server/services/chat-approval";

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
