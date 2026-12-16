import { describe, it, expect } from "vitest";
import { balancedTemplate, resolveTree } from "@/server/services/budget-tree";
import { applyShareOp, ShareError, type ShareOp } from "@/server/services/budget-share";

const base = () => {
  const t = balancedTemplate();
  return { income: 100_000, groups: t.groups, lines: t.lines };
};
const run = (op: ShareOp) => applyShareOp(base(), op);
const amountOf = (r: ReturnType<typeof run>, category: string) =>
  resolveTree(100_000, r.groups, r.lines).lines.find((l) => l.category === category)!.limit;

describe("changing a share", () => {
  it("sets a bucket's percentage of income", () => {
    const r = run({ kind: "set", name: "Growth", percent: 8 });
    expect(r.groups.find((g) => g.name === "Growth")!.percent).toBe(8);
    expect(r.changes).toEqual([
      { name: "Growth", level: "bucket", before: { percent: 10, amount: 10_000 }, after: { percent: 8, amount: 8_000 } },
    ]);
  });

  it("sets a category's share of its bucket, so everything under it follows", () => {
    const r = run({ kind: "set", name: "food & dining", percent: 25, takeFrom: "Housing" });
    expect(r.changes[0]).toMatchObject({ level: "category", after: { percent: 25, amount: 17_500 } });
    expect(r.groups.find((g) => g.name === "Housing")!.percent).toBe(27);
    expect(amountOf(r, "Groceries")).toBe(12_250);
    // Living is already fully split, so a bigger share with nothing taken is refused.
    expect(() => run({ kind: "set", name: "food & dining", percent: 25 })).toThrow(/"Living" is split into more than it has/);
  });

  it("moves share from a sibling by the same amount, so the group still adds up", () => {
    const r = run({ kind: "set", name: "Groceries", percent: 80, takeFrom: "Restaurants & Cafes" });
    expect(r.lines.find((l) => l.category === "Groceries")!.percent).toBe(80);
    expect(r.lines.find((l) => l.category === "Restaurants & Cafes")!.percent).toBe(20);
    expect(r.changes.map((c) => c.name)).toEqual(["Groceries", "Restaurants & Cafes"]);
  });

  it("makes a tracked line a fixed amount when given an amount", () => {
    const r = run({ kind: "set", name: "Groceries", amount: 9_000 });
    const g = r.lines.find((l) => l.category === "Groceries")!;
    expect([g.percent, g.limit]).toEqual([null, 9_000]);
    expect(r.changes[0].after).toEqual({ percent: null, amount: 9_000 });
  });

  it("finds a name loosely, and by a unique part of it", () => {
    expect(run({ kind: "set", name: "restaurants", percent: 20 }).changes[0].name).toBe("Restaurants & Cafes");
    expect(run({ kind: "set", name: "SELF DEVELOPMENT", percent: 4 }).changes[0].name).toBe("Self-development");
  });

  it("refuses what would break the plan, and says why", () => {
    expect(() => run({ kind: "set", name: "Growth", percent: 40 })).toThrow(/add up to 130%/);
    expect(() => run({ kind: "set", name: "Groceries", percent: 90 })).toThrow(/"Food & Dining" is split into more than it has/);
    expect(() => run({ kind: "set", name: "Growth", percent: -1 })).toThrow(ShareError);
    expect(() => run({ kind: "set", name: "Growth" })).toThrow(/percent or an amount/);
    expect(() => run({ kind: "set", name: "Growth", amount: 5000 })).toThrow(/percentage/);
  });

  it("names what it could not find, with what the plan does have", () => {
    expect(() => run({ kind: "set", name: "Pets", percent: 3 })).toThrow(/"Pets".*Living/);
  });

  it("will not take share from something that is a fixed amount, or that would go below zero", () => {
    const fixed = base();
    fixed.lines.find((l) => l.category === "Restaurants & Cafes")!.percent = null;
    fixed.lines.find((l) => l.category === "Restaurants & Cafes")!.limit = 100;
    expect(() => applyShareOp(fixed, { kind: "set", name: "Groceries", percent: 75, takeFrom: "Restaurants & Cafes" })).toThrow(/fixed amount/);
    expect(() => run({ kind: "set", name: "Groceries", percent: 120, takeFrom: "Restaurants & Cafes" })).toThrow(ShareError);
    expect(() => run({ kind: "set", name: "Growth", percent: 12, takeFrom: "Groceries" })).toThrow(/same group|alongside/);
  });
});

describe("adding and removing tracked categories", () => {
  it("adds a category inside a bucket or category, taking its share from a sibling", () => {
    const r = run({ kind: "add", category: "Parking", group: "Transport", percent: 10, takeFrom: "Fuel & Gas" });
    expect(r.lines.find((l) => l.category === "Parking")).toMatchObject({ percent: 10 });
    expect(r.lines.find((l) => l.category === "Fuel & Gas")!.percent).toBe(60);
    expect(amountOf(r, "Parking")).toBe(840); // 100000 × 70% × 12% × 10%
  });

  it("adds a fixed-amount category", () => {
    // Transport is fully split, so make room first.
    const room = run({ kind: "set", name: "Fuel & Gas", percent: 60 });
    const r = applyShareOp(room, { kind: "add", category: "Parking", group: "Transport", amount: 500 });
    expect(r.lines.find((l) => l.category === "Parking")).toMatchObject({ percent: null, limit: 500 });
  });

  it("refuses a category already in the plan, an unknown group, or a missing share", () => {
    expect(() => run({ kind: "add", category: "Groceries", group: "Transport", percent: 5 })).toThrow(/already in your plan/);
    expect(() => run({ kind: "add", category: "Parking", group: "Nowhere", percent: 5 })).toThrow(/"Nowhere"/);
    expect(() => run({ kind: "add", category: "Parking", group: "Transport" })).toThrow(/percent or an amount/);
    expect(() => run({ kind: "add", category: "Parking", group: "Transport", percent: 5 })).toThrow(/split into more than it has/);
  });

  it("removes a tracked category, leaving its share unassigned in the group", () => {
    const r = run({ kind: "remove", category: "Restaurants & Cafes" });
    expect(r.lines.some((l) => l.category === "Restaurants & Cafes")).toBe(false);
    expect(r.changes).toEqual([{ name: "Restaurants & Cafes", level: "line", before: { percent: 30, amount: 4_620 }, after: null }]);
  });

  it("will not remove the last category under a group, or a bucket", () => {
    expect(() => run({ kind: "remove", category: "Charity & Donations" })).toThrow(/nothing tracked|nothing to track|no categories/);
    expect(() => run({ kind: "remove", category: "Living" })).toThrow(/tracked categor/);
  });

  it("renames a main category or subcategory, and refuses a clash", () => {
    const r = run({ kind: "rename", name: "Living", newName: "Essentials" });
    expect(r.groups.find((g) => g.name === "Essentials")).toBeTruthy();
    expect(r.changes[0]).toMatchObject({ name: "Essentials", renamedFrom: "Living" });
    expect(() => run({ kind: "rename", name: "Living", newName: "growth" })).toThrow(/Growth|twice|already/i);
    expect(() => run({ kind: "rename", name: "Groceries", newName: "Food" })).toThrow(/Couldn't find/); // tracked categories keep their transaction name
  });

  it("creates a subcategory or a main category with its first tracked category", () => {
    const sub = run({ kind: "addGroup", name: "Pets", parent: "Living", category: "Pet Care", percent: 4, takeFrom: "Everyday extras" });
    const pets = sub.groups.find((g) => g.name === "Pets")!;
    expect(pets.percent).toBe(4);
    expect(sub.groups.find((g) => g.name === "Everyday extras")!.percent).toBe(6);
    expect(sub.lines.find((l) => l.category === "Pet Care")!.limit).toBe(2800); // 4% of Living (70,000)
    const main = run({ kind: "addGroup", name: "Fun", category: "Entertainment", percent: 5, takeFrom: "Growth" });
    expect(main.groups.find((g) => g.name === "Fun")!.parentKey).toBeNull();
    expect(() => run({ kind: "addGroup", name: "Fun", category: "Groceries", percent: 5, takeFrom: "Growth" })).toThrow(/already in your plan/);
    expect(() => run({ kind: "addGroup", name: "Deep", parent: "Housing", category: "X Thing", percent: 5 })).toThrow(/subcategory/);
    expect(() => run({ kind: "addGroup", name: "Fun", category: "Entertainment", percent: 5 })).toThrow(/add up to 105%/);
  });
});
