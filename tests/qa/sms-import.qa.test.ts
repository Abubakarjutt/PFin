// QA: SMS import — source settings, the review queue (edit, approve, dismiss,
// retry) and notifications. The Messages database is mocked: it only exists
// on a Mac with Full Disk Access.
import { describe, it, expect, beforeAll, vi } from "vitest";
import { db, iso, newUser, today, type QaUser } from "./harness";

const chat = vi.hoisted(() => ({
  access: "no_access" as "ok" | "no_access",
  messages: [] as { rowId: bigint; guid: string; sender: string; text: string | null; receivedAt: Date }[],
}));

vi.mock("@/server/services/sms/messages-db", async (orig) => {
  const real = await orig<typeof import("@/server/services/sms/messages-db")>();
  return {
    ...real,
    checkChatDbAccess: async () => chat.access,
    readMessages: async () => chat.messages,
  };
});

// Parsing an SMS calls the LLM; return a fixed transaction instead.
vi.mock("@/server/services/pdf-statement.service", async (orig) => {
  const real = await orig<typeof import("@/server/services/pdf-statement.service")>();
  return {
    ...real,
    parseTransactionsFromText: async (text: string) =>
      text.includes("charged")
        ? [
            {
              date: new Date().toISOString().slice(0, 10),
              description: "Retry Cafe",
              merchantName: "Retry Cafe",
              amount: 55,
              type: "DEBIT",
              category: "Food & Dining",
              mccCode: "5812",
              mccLabel: "Restaurants",
            },
          ]
        : [],
  };
});

let u: QaUser;
let other: QaUser;
let sourceId: string;

const row = (merchantName: string, amount: number, over: Record<string, unknown> = {}) => ({
  date: iso(today()),
  description: `${merchantName} purchase`,
  merchantName,
  amount,
  type: "DEBIT" as const,
  category: "Food & Dining",
  mccCode: "5812",
  mccLabel: "Restaurants",
  possibleDuplicate: false,
  ...over,
});

let n = 0;
async function addItem(
  parsed: unknown[],
  status: "PENDING_REVIEW" | "FAILED" | "NO_TRANSACTION" = "PENDING_REVIEW",
  text = "Your card was charged"
) {
  return db.smsImportItem.create({
    data: {
      organisationId: u.orgId,
      sourceId,
      messageGuid: `guid-${++n}`,
      sender: "BANK",
      receivedAt: new Date(),
      text,
      parsedJson: parsed as never,
      status,
    },
  });
}

beforeAll(async () => {
  u = await newUser();
  other = await newUser();
});

describe("SMS import source", () => {
  it("has no source until one is saved, then stores de-duplicated senders", async () => {
    const empty = await u.api.smsImport.getSource();
    expect(empty.source).toBeNull();
    expect(empty.approvedCount).toBe(0);

    await u.api.smsImport.saveSource({ senderIds: ["HBL", "HBL", "MEEZAN"], enabled: true });
    const got = await u.api.smsImport.getSource();
    expect(got.source?.senderIds).toEqual(["HBL", "MEEZAN"]);
    expect(got.source?.enabled).toBe(true);
    sourceId = got.source!.id;

    await u.api.smsImport.saveSource({ senderIds: ["HBL"], enabled: false });
    expect((await u.api.smsImport.getSource()).source?.enabled).toBe(false);
    await expect(u.api.smsImport.saveSource({ senderIds: [""], enabled: true })).rejects.toThrow();
    expect((await other.api.smsImport.getSource()).source).toBeNull();
  });

  it("reports whether Messages can be read, and marks the source active when it can", async () => {
    chat.access = "no_access";
    expect(await u.api.smsImport.checkAccess()).toBe("no_access");
    await db.smsSource.update({ where: { id: sourceId }, data: { status: "NO_ACCESS", lastError: "x" } });
    chat.access = "ok";
    expect(await u.api.smsImport.checkAccess()).toBe("ok");
    const src = await db.smsSource.findUniqueOrThrow({ where: { id: sourceId } });
    expect(src.status).toBe("ACTIVE");
    expect(src.lastError).toBeNull();
  });

  it("suggests the senders that message the most", async () => {
    chat.messages = [
      { rowId: 1n, guid: "a", sender: "HBL", text: "Rs 500 debited at Cafe", receivedAt: new Date() },
      { rowId: 2n, guid: "b", sender: "HBL", text: "Rs 900 debited at Shop", receivedAt: new Date() },
    ];
    const out = await u.api.smsImport.suggestSenders();
    expect(Array.isArray(out)).toBe(true);
  });
});

describe("SMS review queue", () => {
  it("lists items by status, counts pending ones and keeps orgs apart", async () => {
    const pending = await addItem([row("Cafe", 300)]);
    await addItem([], "NO_TRANSACTION", "OTP 1234");
    const items = await u.api.smsImport.listItems({ statuses: ["PENDING_REVIEW"] });
    expect(items.map((i) => i.id)).toContain(pending.id);
    expect(items.find((i) => i.id === pending.id)?.parsed[0].merchantName).toBe("Cafe");
    const none = await u.api.smsImport.listItems({ statuses: ["NO_TRANSACTION"] });
    expect(none.length).toBeGreaterThanOrEqual(1);
    expect(await u.api.smsImport.pendingCount()).toBeGreaterThanOrEqual(1);
    expect(await other.api.smsImport.pendingCount()).toBe(0);
    await expect(u.api.smsImport.listItems({ statuses: [] })).rejects.toThrow();
  });

  it("lets the user edit a row, but not change how many rows an SMS has", async () => {
    const it1 = await addItem([row("Cafe", 300)]);
    await u.api.smsImport.updateItem({ id: it1.id, parsed: [row("Cafe", 350, { category: "Groceries" })] });
    const [edited] = (await u.api.smsImport.listItems({ statuses: ["PENDING_REVIEW"] })).filter(
      (i) => i.id === it1.id
    );
    expect(edited.parsed[0].amount).toBe(350);
    expect(edited.parsed[0].category).toBe("Groceries");
    await expect(
      u.api.smsImport.updateItem({ id: it1.id, parsed: [row("A", 1), row("B", 2)] })
    ).rejects.toThrow(/changed/);
    await expect(
      u.api.smsImport.updateItem({ id: "missing", parsed: [row("A", 1)] })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      other.api.smsImport.updateItem({ id: it1.id, parsed: [row("A", 1)] })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("approving saves the transactions once and is not repeatable", async () => {
    const a = await addItem([row("Approve Cafe", 120)]);
    const res = await u.api.smsImport.approve({ ids: [a.id] });
    expect(res.approved).toBe(1);
    expect(res.transactions).toBe(1);
    const txns = await db.statementTransaction.findMany({
      where: { organisationId: u.orgId, merchantName: "Approve Cafe" },
    });
    expect(txns).toHaveLength(1);
    expect(Number(txns[0].amount)).toBe(120);
    expect((await u.api.smsImport.getSource()).approvedCount).toBeGreaterThanOrEqual(1);

    const again = await u.api.smsImport.approve({ ids: [a.id] });
    expect(again.approved).toBe(0);
    expect(
      await db.statementTransaction.count({
        where: { organisationId: u.orgId, merchantName: "Approve Cafe" },
      })
    ).toBe(1);
  });

  it("remembers an 'always use' answer as a category rule", async () => {
    const ruleKey = { kind: "MERCHANT" as const, matchKey: "burger barn", label: "Burger Barn" };
    const a = await addItem([
      row("Burger Barn", 40, { category: "Restaurants & Cafes", ruleKey, userCategorized: true }),
    ]);
    const res = await u.api.smsImport.approve({ ids: [a.id] });
    expect(res.rulesSaved).toBe(1);
    const rule = await db.categoryRule.findFirstOrThrow({
      where: { organisationId: u.orgId, matchKey: "burger barn" },
    });
    expect(rule.category).toBe("Restaurants & Cafes");
  });

  it("refuses to approve an SMS whose stored amount is invalid", async () => {
    const bad = await addItem([row("Broken", 5, { amount: -5 })]);
    await expect(u.api.smsImport.approve({ ids: [bad.id] })).rejects.toThrow(/invalid/i);
    expect((await db.smsImportItem.findUniqueOrThrow({ where: { id: bad.id } })).status).toBe(
      "PENDING_REVIEW"
    );
  });

  it("dismisses pending items and ignores other orgs' items", async () => {
    const d = await addItem([row("Dismiss Me", 9)]);
    expect((await other.api.smsImport.dismiss({ ids: [d.id] })).dismissed).toBe(0);
    expect((await u.api.smsImport.dismiss({ ids: [d.id] })).dismissed).toBe(1);
    expect((await db.smsImportItem.findUniqueOrThrow({ where: { id: d.id } })).status).toBe(
      "DISMISSED"
    );
  });

  it("retries a failed SMS by parsing its text again", async () => {
    const f = await addItem([], "FAILED", "Your card was charged 55 at Retry Cafe");
    const res = await u.api.smsImport.retry({ id: f.id });
    expect(res.status).toBe("PENDING_REVIEW");
    const [item] = (await u.api.smsImport.listItems({ statuses: ["PENDING_REVIEW"] })).filter(
      (i) => i.id === f.id
    );
    expect(item.parsed[0].merchantName).toBe("Retry Cafe");

    const g = await addItem([], "FAILED", "Just a promo message");
    expect((await u.api.smsImport.retry({ id: g.id })).status).toBe("NO_TRANSACTION");
    await expect(u.api.smsImport.retry({ id: "missing" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    const pend = await addItem([row("X", 1)]);
    await expect(u.api.smsImport.retry({ id: pend.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("SMS notifications", () => {
  it("shows one per SMS that reached review until it is closed", async () => {
    const it1 = await addItem([row("Notify Cafe", 77), row("Second", 3)]);
    const list = await u.api.smsImport.notifications();
    const mine = list.find((x) => x.id === it1.id);
    expect(mine?.merchantName).toBe("Notify Cafe");
    expect(mine?.extraRows).toBe(1);
    expect((await other.api.smsImport.notifications()).find((x) => x.id === it1.id)).toBeUndefined();

    await u.api.smsImport.closeNotification({ id: it1.id });
    expect((await u.api.smsImport.notifications()).find((x) => x.id === it1.id)).toBeUndefined();
    await expect(u.api.smsImport.closeNotification({ id: "missing" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(other.api.smsImport.closeNotification({ id: it1.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
});
