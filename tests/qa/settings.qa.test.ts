// QA: organisation settings, billing status and GDPR tools
// (audit log, export, consent, account deletion).
import { describe, it, expect, beforeAll, vi } from "vitest";
import { callerFor, db, newUser, type QaUser } from "./harness";

// recordConsent reads the request IP from next/headers, which only exists
// inside a real Next request.
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-forwarded-for": "203.0.113.9" }),
}));

let u: QaUser;

beforeAll(async () => {
  u = await newUser({ businessName: "Settings Co" });
});

describe("organisation settings", () => {
  it("shows the organisation and the signed-in user", async () => {
    const org = await u.api.org.get();
    expect(org.name).toBe("Settings Co");
    expect(org.currency).toBe("USD");
    const me = await u.api.auth.me();
    expect(me?.email).toBe(u.email);
  });

  it("renames the profile and changes the fiscal year", async () => {
    await u.api.org.update({ name: "Renamed Co", fiscalYearStartMonth: 7 });
    const org = await u.api.org.get();
    expect(org.name).toBe("Renamed Co");
    expect(org.fiscalYearStartMonth).toBe(7);
    await expect(u.api.org.update({ fiscalYearStartMonth: 13 })).rejects.toThrow();
  });

  it("only accepts currencies the app supports", async () => {
    await u.api.org.setCurrency({ currency: "gbp" });
    expect((await u.api.org.get()).currency).toBe("GBP");
    await expect(u.api.org.setCurrency({ currency: "ZZZ" })).rejects.toThrow(/Unsupported/);
    expect((await u.api.org.get()).currency).toBe("GBP");
    const codes = (await callerFor(null).org.getCurrencies()).map((c) => c.code);
    expect(codes).toContain("PKR");
  });

  it("sets the personal tax jurisdiction", async () => {
    await u.api.org.setTaxJurisdiction({ jurisdiction: "PAK" });
    expect((await u.api.org.get()).taxJurisdiction).toBe("PAK");
    await u.api.org.setTaxJurisdiction({ jurisdiction: null });
    expect((await u.api.org.get()).taxJurisdiction).toBeNull();
  });
});

describe("subscription", () => {
  it("reports the plan and fails cleanly when billing isn't configured", async () => {
    const status = await u.api.subscription.getStatus();
    expect(status.tier).toBeTruthy();
    await expect(u.api.subscription.createCheckoutSession({ plan: "pro_monthly" })).rejects.toThrow(
      /not configured/i
    );
    await expect(u.api.subscription.createPortalSession()).rejects.toThrow(/not configured/i);
  });
});

describe("GDPR tools", () => {
  it("records consent and shows it in the audit log", async () => {
    await u.api.gdpr.recordConsent();
    const user = await db.user.findUniqueOrThrow({ where: { id: u.userId } });
    expect(user.gdprConsentAt).not.toBeNull();
    const { logs } = await u.api.gdpr.auditLog({ limit: 10 });
    expect(logs.find((l) => l.entityType === "GdprConsent")).toBeDefined();
  });

  it("exports only this organisation's data", async () => {
    const other = await newUser();
    await other.api.budgets.create({ name: "Other org's budget", category: "Food", limitAmount: 10 });
    await u.api.budgets.create({ name: "My budget", category: "Food", limitAmount: 20 });

    const data = await u.api.gdpr.exportData();
    expect(data.user?.email).toBe(u.email);
    expect(data.organisation?.id).toBe(u.orgId);
    const names = data.budgets.map((b) => b.name);
    expect(names).toContain("My budget");
    expect(names).not.toContain("Other org's budget");
    expect((await u.api.gdpr.auditLog({})).logs.some((l) => l.action === "EXPORT")).toBe(true);
  });

  it("deleting an account anonymises the user and removes their organisation's data", async () => {
    const d = await newUser();
    await d.api.budgets.create({ name: "Gone soon", category: "Food", limitAmount: 5 });
    await expect(d.api.gdpr.deleteAccount({ confirmText: "delete" as "DELETE" })).rejects.toThrow();

    await d.api.gdpr.deleteAccount({ confirmText: "DELETE" });
    const user = await db.user.findUniqueOrThrow({ where: { id: d.userId } });
    expect(user.email).toMatch(/@deleted\.invalid$/);
    expect(user.hashedPassword).toBeNull();
    expect(await db.organisation.findUnique({ where: { id: d.orgId } })).toBeNull();
    expect(await db.budget.count({ where: { organisationId: d.orgId } })).toBe(0);
    await expect(d.api.budgets.list({})).rejects.toThrow();

    await expect(
      callerFor(null).auth.register({ name: "Back", email: d.email, password: "correct-horse-1" })
    ).resolves.toBeDefined();
  });
});
