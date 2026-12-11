// QA: category rules, un-archiving budgets, sample data, the "needs a
// category" count and the personal tax report.
import { describe, it, expect, beforeAll } from "vitest";
import { db, iso, newUser, today, type QaUser } from "./harness";

let u: QaUser;
let other: QaUser;

beforeAll(async () => {
  u = await newUser();
  other = await newUser();
});

describe("category rules", () => {
  it("lists, re-points and deletes rules, only within the organisation", async () => {
    const rule = await db.categoryRule.create({
      data: {
        organisationId: u.orgId,
        kind: "MERCHANT",
        matchKey: "cafe one",
        label: "Cafe One",
        category: "Food & Dining",
      },
    });
    const listed = await u.api.categoryRules.list();
    expect(listed.map((r) => r.id)).toContain(rule.id);
    expect((await other.api.categoryRules.list()).map((r) => r.id)).not.toContain(rule.id);

    await u.api.categoryRules.update({ id: rule.id, category: "Coffee" });
    expect((await db.categoryRule.findUniqueOrThrow({ where: { id: rule.id } })).category).toBe(
      "Coffee"
    );
    await expect(
      other.api.categoryRules.update({ id: rule.id, category: "Hacked" })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(other.api.categoryRules.delete({ id: rule.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });

    await u.api.categoryRules.delete({ id: rule.id });
    expect(await u.api.categoryRules.list()).toHaveLength(0);
    await expect(u.api.categoryRules.delete({ id: rule.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
});

describe("budgets", () => {
  it("brings an archived budget back", async () => {
    const b = await u.api.budgets.create({ name: "Fun", category: "Entertainment", limitAmount: 100 });
    await u.api.budgets.archive({ id: b.id });
    expect((await u.api.budgets.list({})).map((x) => x.id)).not.toContain(b.id);
    await u.api.budgets.unarchive({ id: b.id });
    expect((await u.api.budgets.list({})).map((x) => x.id)).toContain(b.id);
    await expect(other.api.budgets.unarchive({ id: b.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
});

describe("sample data and the needs-category count", () => {
  it("loads sample data once", async () => {
    const first = await u.api.org.loadSampleData();
    expect(first.count).toBeGreaterThan(0);
    const again = await u.api.org.loadSampleData();
    expect(again.count).toBe(0);
    expect(
      await db.statementTransaction.count({ where: { organisationId: u.orgId, isSampleData: true } })
    ).toBe(first.count);
  });

  it("counts flagged transactions and ignores excluded ones", async () => {
    const before = await u.api.statementTransactions.needsCategoryCount();
    const t = await u.api.statementTransactions.create({
      date: iso(today()),
      description: "Mystery",
      merchantName: "Mystery",
      amount: 10,
      type: "DEBIT",
      category: "Other",
    });
    await db.statementTransaction.update({ where: { id: t.id }, data: { needsCategory: true } });
    expect(await u.api.statementTransactions.needsCategoryCount()).toBe(before + 1);
    await db.statementTransaction.update({ where: { id: t.id }, data: { isExcluded: true } });
    expect(await u.api.statementTransactions.needsCategoryCount()).toBe(before);
    expect(await other.api.statementTransactions.needsCategoryCount()).toBe(0);
  });
});

describe("tax report", () => {
  const year = Number(iso(today()).slice(0, 4));

  it("needs a tax jurisdiction first", async () => {
    expect(await u.api.taxReport.availableYears()).toEqual({ years: [] });
    await expect(u.api.taxReport.get({ fiscalYear: year })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    await expect(
      u.api.taxReport.sectionTransactions({ fiscalYear: year, sectionId: "pak_s149" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("totals income and deductions by section and lists a section's transactions", async () => {
    const t = await newUser();
    await t.api.org.setTaxJurisdiction({ jurisdiction: "PAK" });
    const jan = (y: number) => new Date(Date.UTC(y, 8, 15)); // mid fiscal year, any start month
    const mk = (type: "CREDIT" | "DEBIT", category: string, amount: number) =>
      t.api.statementTransactions.create({
        date: iso(jan(year)),
        description: category,
        merchantName: category,
        amount,
        type,
        category,
      });
    await mk("CREDIT", "Salary & Employment", 5000);
    await mk("DEBIT", "Pharmacy & Drugstore", 200);
    await mk("DEBIT", "Doctor & Medical", 300);

    const years = (await t.api.taxReport.availableYears()).years;
    expect(years.length).toBeGreaterThan(0);
    const fy = years[0];

    const report = await t.api.taxReport.get({ fiscalYear: fy });
    expect(report.jurisdiction).toBe("PAK");
    expect(report.summary.totalIncome).toBe(5000);
    expect(report.summary.totalDeductions).toBe(500);
    expect(report.summary.taxableIncome).toBe(4500);
    expect(report.sections.find((s) => s.id === "pak_medical")?.transactionCount).toBe(2);

    const page = await t.api.taxReport.sectionTransactions({ fiscalYear: fy, sectionId: "pak_medical" });
    expect(page.total).toBe(2);
    expect(page.items.map((i) => i.category).sort()).toEqual(["Doctor & Medical", "Pharmacy & Drugstore"]);
    await expect(
      t.api.taxReport.sectionTransactions({ fiscalYear: fy, sectionId: "nope" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(t.api.taxReport.get({ fiscalYear: 1999 })).rejects.toThrow();
  });
});
