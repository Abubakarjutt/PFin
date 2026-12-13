import { describe, it, expect } from "vitest";
import { plainText } from "@/lib/chat-text";
import { asksToPlan } from "@/server/services/chat-views";

describe("chat replies", () => {
  it("shows no Markdown symbols", () => {
    expect(plainText("## Snapshot\n**Income:** 5\n*   **Rent:** 2\n- `Food`")).toBe("Snapshot\nIncome: 5\n• Rent: 2\n• Food");
  });

  it("leaves signs and sums alone", () => {
    expect(plainText("Net -40 this month, 2 * 3 = 6")).toBe("Net -40 this month, 2 * 3 = 6");
  });
});

describe("asking to plan the month", () => {
  it.each([
    "Help me plan my budget for this month",
    "plan my month",
    "Can you make me a new budget plan?",
    "I want to set up a monthly budget",
  ])("opens the planner for %s", (message) => expect(asksToPlan(message)).toBe(true));

  it.each([
    "Set my groceries budget to 400",
    "How is my budget plan going?",
    "Help me make a plan to buy a laptop",
    "I spent 40 on lunch this month",
  ])("leaves %s to the model", (message) => expect(asksToPlan(message)).toBe(false));
});
