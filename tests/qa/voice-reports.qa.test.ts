// QA: voice-input settings, and the chat's read-only report tools.
import { describe, it, expect, beforeAll, vi } from "vitest";
import { db, iso, newUser, today, type QaUser } from "./harness";
import { executeToolCall } from "@/server/services/chat.service";

// The speech engine and its model download don't exist in the test run.
const voice = vi.hoisted(() => ({ downloads: [] as string[], warmUps: [] as string[] }));
vi.mock("@/server/services/voice.service", async (orig) => {
  const real = await orig<typeof import("@/server/services/voice.service")>();
  return {
    ...real,
    downloadModel: async (id: string) => void voice.downloads.push(id),
    warmUp: async (id: string) => void voice.warmUps.push(id),
  };
});

let u: QaUser;
let other: QaUser;

beforeAll(async () => {
  u = await newUser({ currency: "USD" });
  other = await newUser();
});

describe("voice input settings", () => {
  it("is off by default, and turning it on starts the model download", async () => {
    const first = await u.api.voice.status();
    expect(first.enabled).toBe(false);
    expect(first.model).toBe("small");
    expect(first.language).toBe("auto");
    expect(first.models.length).toBeGreaterThan(0);
    expect(voice.warmUps).toHaveLength(0);

    const on = await u.api.voice.updateSettings({ enabled: true, language: "en" });
    expect(on.enabled).toBe(true);
    expect(on.language).toBe("en");
    expect(voice.downloads).toContain("small");
    expect(voice.warmUps.length).toBeGreaterThan(0);
  });

  it("keeps settings per user and can retry a download", async () => {
    expect((await other.api.voice.status()).enabled).toBe(false);
    const before = voice.downloads.length;
    await u.api.voice.downloadModel();
    expect(voice.downloads.length).toBe(before + 1);
    await expect(u.api.voice.updateSettings({ model: "nope" as never })).rejects.toThrow();
    await u.api.voice.updateSettings({ enabled: false });
    expect((await u.api.voice.status()).enabled).toBe(false);
  });
});

describe("chat report tools", () => {
  const run = (tool: string, args: Record<string, unknown> = {}) =>
    executeToolCall(db, u.orgId, u.userId, { tool, args });
  const spend = (m: string, amount: number, category: string, daysAgo = 0) =>
    u.api.statementTransactions.create({
      date: iso(new Date(today().getTime() - daysAgo * 86400_000)),
      description: m,
      merchantName: m,
      amount,
      type: "DEBIT",
      category,
    });

  beforeAll(async () => {
    await spend("Whole Foods", 80, "Groceries", 0);
    await spend("Whole Foods", 20, "Groceries", 0);
    await spend("Cinema", 50, "Movies & Streaming", 0);
    await u.api.statementTransactions.create({
      date: iso(today()),
      description: "Pay",
      merchantName: "Employer",
      amount: 1000,
      type: "CREDIT",
      category: "Salary & Employment",
    });
  });

  it("reports income, spending, net and a ranked breakdown", async () => {
    const r = await run("get_spending_report");
    expect(r.success).toBe(true);
    const d = r.data as { income: number; spent: number; net: number; items: { name: string; total: number; sharePct: number }[] };
    expect(d.income).toBe(1000);
    expect(d.spent).toBe(150);
    expect(d.net).toBe(850);
    expect(d.items[0]).toMatchObject({ name: "Groceries", total: 100 });
    expect(d.items[0]!.sharePct).toBeCloseTo(66.7, 1);
  });

  it("groups by merchant, filters a month, and rejects an inverted range", async () => {
    const byMerchant = (await run("get_spending_report", { groupBy: "merchant" })).data as { items: { name: string; total: number }[] };
    expect(byMerchant.items[0]).toMatchObject({ name: "Whole Foods", total: 100 });
    const month = iso(today()).slice(0, 7);
    const m = (await run("get_spending_report", { month })).data as { spent: number };
    expect(m.spent).toBe(150);
    const empty = (await run("get_spending_report", { month: "2001-01" })).data as { spent: number; items: unknown[] };
    expect(empty.spent).toBe(0);
    expect(empty.items).toEqual([]);
    const bad = await run("get_spending_report", { from: "2026-12-10", to: "2026-12-01" });
    expect(bad.success).toBe(false);
  });

  it("only ever reads this organisation's data", async () => {
    const r = await executeToolCall(db, other.orgId, other.userId, { tool: "get_spending_report", args: {} });
    expect((r.data as { spent: number }).spent).toBe(0);
  });

  it("shows the monthly trend with an average and the biggest category change", async () => {
    const r = await run("get_monthly_trend", { months: 3 });
    expect(r.success).toBe(true);
    const d = r.data as { months: { month: string; spent: number }[]; biggestCategoryChange: { category: string } | null };
    expect(d.months).toHaveLength(3);
    expect(d.months[0]!.month).toBe(iso(today()).slice(0, 7));
    expect(d.months[0]!.spent).toBe(150);
    expect(d.biggestCategoryChange?.category).toBe("Groceries");
  });
});
