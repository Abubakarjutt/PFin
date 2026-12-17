// QA: the AI chat end to end — the real /api/chat and /api/chat/actions routes
// against the real database, with a scripted model standing in for Gemma.
// Proves that nothing the assistant proposes is written until the user
// approves it, that every approved transaction shows up on the Transactions
// page, and that a model that merely *claims* it saved something is caught.
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { db, newUser, type QaUser } from "./harness";
import { resolvePfCategory, localDateString } from "@/server/services/chat.service";
import { addDays, localToday } from "@/server/services/pf-cycle.service";

vi.mock("@/lib/auth", () => ({
  auth: vi.fn(),
  signIn: vi.fn(),
  signOut: vi.fn(),
  handlers: {},
}));

process.env.AI_PROVIDER = "ollama";
process.env.OLLAMA_HOST = "http://ollama.qa";

type Msg = { role: string; content: string; tool_calls?: unknown[] };
/**
 * One scripted model reply: sees the conversation, returns what Gemma would —
 * its text, with each `call(...)` line standing for a native tool call.
 */
type Reply = (msgs: Msg[], nonce: string) => string;

const script: Reply[] = [];
const seen: Msg[][] = [];
const toolsSent: unknown[] = [];

// Marks a line of a scripted reply as a native tool call rather than text.
const CALL_MARK = "\u0001call ";

vi.stubGlobal(
  "fetch",
  vi.fn(async (url: string | URL, init?: RequestInit) => {
    if (!String(url).endsWith("/api/chat")) throw new Error("connection refused");
    const body = JSON.parse(String(init?.body)) as { messages: Msg[]; tools?: unknown[] };
    // The local model calls natively, so its prompt carries no nonce; a
    // reply that writes a TOOL_CALL line anyway gets "" here and must fail.
    const nonce = /TOOL_CALL_([0-9a-f]{16})/.exec(body.messages[0]!.content)?.[1] ?? "";
    seen.push(body.messages);
    toolsSent.push(body.tools);
    const next = script.shift();
    if (!next) throw new Error("scripted model ran out of replies");
    // Like Ollama: calls come back in message.tool_calls, not in the text.
    const lines = next(body.messages, nonce).split("\n");
    const tool_calls = lines
      .filter((l) => l.startsWith(CALL_MARK))
      .map((l) => ({
        function: { name: "action", arguments: JSON.parse(l.slice(CALL_MARK.length)) },
      }));
    const content = lines.filter((l) => !l.startsWith(CALL_MARK)).join("\n");
    return Response.json({
      message: { role: "assistant", content, ...(tool_calls.length ? { tool_calls } : {}) },
      done: true,
    });
  })
);

const { auth } = await import("@/lib/auth");
const chat = await import("@/app/api/chat/route");
const actions = await import("@/app/api/chat/actions/route");

let u: QaUser;
let other: QaUser;
let signedIn: string | null = null;

/** A native call to the `action` tool (the nonce argument is unused now). */
const call = (_nonce: string, tool: string, args: Record<string, unknown>) =>
  `${CALL_MARK}${JSON.stringify({ tool, args })}`;
const spend = (merchantName: string, amount: number, extra: Record<string, unknown> = {}) => ({
  merchantName,
  amount,
  type: "EXPENSE",
  category: "Groceries",
  ...extra,
});

type DoneEvent = {
  surfaces?: { component: string }[];
  conversationId: string;
  content: string;
  pendingActions: {
    id: string;
    tool: string;
    status: string;
    preview: { fields: { label: string; value: string }[]; warning?: string };
  }[];
};

/** POST /api/chat as the signed-in user; returns the SSE events. */
async function send(body: Record<string, unknown>, as: string | null = signedIn) {
  vi.mocked(auth).mockResolvedValue((as ? { user: { id: as } } : null) as never);
  const res = await chat.POST(
    new Request("http://app/api/chat", { method: "POST", body: JSON.stringify(body) }) as never
  );
  if (!res.ok) return { status: res.status, events: {} as Record<string, unknown> };
  const text = await res.text();
  const events: Record<string, unknown> = {};
  for (const block of text.split("\n\n")) {
    const ev = /^event: (.+)$/m.exec(block)?.[1];
    const data = /^data: (.+)$/m.exec(block)?.[1];
    if (ev && data) events[ev] = JSON.parse(data);
  }
  return { status: res.status, events, done: events.done as DoneEvent | undefined };
}

async function decide(id: string, decision: "approve" | "reject", as: string | null = signedIn) {
  vi.mocked(auth).mockResolvedValue((as ? { user: { id: as } } : null) as never);
  const res = await actions.POST(
    new Request("http://app/api/chat/actions", {
      method: "POST",
      body: JSON.stringify({ id, decision }),
    }) as never
  );
  return {
    status: res.status,
    body: res.ok
      ? ((await res.json()) as { action: { status: string; error?: string }; resume: boolean })
      : null,
  };
}

const month = () => localDateString().slice(0, 7);
async function pfMerchants() {
  const { items } = await u.api.statementTransactions.list({ month: month(), limit: 100 });
  return items.map((t) => t.merchantName);
}

beforeAll(async () => {
  u = await newUser();
  other = await newUser();
});

beforeEach(() => {
  script.length = 0;
  seen.length = 0;
  toolsSent.length = 0;
  signedIn = u.userId;
});

describe("grounding", () => {
  it("puts this month's real numbers in the prompt so answers aren't guessed", async () => {
    const me = await newUser({ currency: "USD" });
    signedIn = me.userId;
    await me.api.statementTransactions.create({
      date: localDateString(),
      description: "Snapshot Mart",
      merchantName: "Snapshot Mart",
      amount: 123.45,
      type: "DEBIT",
      category: "Groceries",
    });
    await me.api.budgets.create({ name: "Food", category: "Groceries", limitAmount: 200 });
    script.push(() => "You spent 123.45 on groceries.");
    await send({ message: "How much on groceries?" });
    const system = seen[0]![0]!.content;
    expect(system).toMatch(/Spent so far: 123\.45/);
    expect(system).toMatch(/Groceries 123\.45/);
    expect(system).toMatch(/Groceries 123\.45 of 200 monthly \(62% used, 76\.55 left — on track\)/);
  });
});

describe("approval cards for every change", () => {
  it("an expense dated in a closed month says so before Approve and after", async () => {
    const me = await newUser();
    signedIn = me.userId;
    const day = (offset: number) => addDays(localToday(), offset);
    await me.api.pfCycles.setStart({ startDate: day(-20) });
    await me.api.pfCycles.close({ startsOn: day(-5) }); // closed: day(-20) … day(-6)

    script.push((_m, n) =>
      call(n, "add_pf_transaction", spend("Old Shop", 40, { date: day(-10) }))
    );
    const { done } = await send({ message: "I spent 40 at Old Shop ten days ago" });
    const card = done!.pendingActions[0]!;
    expect(card.preview.warning).toMatch(/closed month .* won't show in the current month/);

    const approved = await decide(card.id, "approve");
    const summary = (approved.body!.action as { summary?: string }).summary;
    expect(summary).toMatch(/saved in your closed month/);

    // Today's spending is in the open month: no warning.
    script.push((_m, n) => call(n, "add_pf_transaction", spend("New Shop", 15)));
    const today = await send({ message: "15 at New Shop", conversationId: done!.conversationId });
    expect(today.done!.pendingActions[0]!.preview.warning).toBeUndefined();
  });

  it("savings land in the user's own budget category and, with a goal, in the goal too", async () => {
    const me = await newUser();
    signedIn = me.userId;
    const budget = await me.api.budgets.create({
      name: "Savings",
      category: "Stocks/Savings Fund",
      limitAmount: 100000,
    });
    const goal = await me.api.goals.create({ name: "Emergency Fund", targetAmount: 500000 });
    const saving = (goalName: string) =>
      spend("Savings account", 80000, { category: "savings", goal: goalName });

    script.push((msgs, n) => {
      // The model is told the user's own categories and goals.
      expect(msgs[0]!.content).toMatch(/own categories[^\n]*Stocks\/Savings Fund/);
      expect(msgs[0]!.content).toMatch(/Active savings goals: Emergency Fund/);
      return call(n, "add_pf_transaction", saving("Holiday"));
    });
    script.push((msgs, n) => {
      // A goal that doesn't exist goes back to the model with the real ones.
      expect(msgs.at(-1)!.content).toMatch(/No active goal "Holiday"[\s\S]*Emergency Fund/);
      return call(n, "add_pf_transaction", saving("emergency"));
    });
    const { done } = await send({ message: "put 80000 in savings for my emergency fund" });
    expect(done!.pendingActions).toHaveLength(1);
    const card = done!.pendingActions[0]!;
    expect(card.preview.fields).toContainEqual({ label: "Category", value: "Stocks/Savings Fund" });
    expect(card.preview.fields).toContainEqual({
      label: "Also add to goal",
      value: "Emergency Fund",
    });

    expect((await decide(card.id, "approve")).body!.action.status).toBe("APPROVED");
    const row = await db.statementTransaction.findFirstOrThrow({
      where: { organisationId: me.orgId },
    });
    expect(row.category).toBe("Stocks/Savings Fund");
    expect(row.goalId).toBe(goal.id);
    const b = (await me.api.budgets.list({})).find((x) => x.id === budget.id)!;
    expect(b.spent).toBe(80000);
    const g = (await me.api.goals.list({})).find((x) => x.id === goal.id)!;
    expect(g.currentAmount).toBe(80000);
  });

  it("a recorded expense waits for Approve, then appears in Transactions exactly once", async () => {
    script.push(
      (_m, n) => `✓ Expense recorded\n${call(n, "add_pf_transaction", spend("FreshMart", 500))}`
    );
    const { done } = await send({ message: "I spent 500 on groceries at FreshMart" });

    expect(done!.pendingActions).toHaveLength(1);
    const card = done!.pendingActions[0]!;
    expect(card.status).toBe("PENDING");
    expect(done!.content).not.toMatch(/✓/); // only the app may claim success
    // The card shows the date that will be written, not "whenever you click".
    expect(card.preview.fields).toContainEqual({ label: "Date", value: localDateString() });
    expect(await db.statementTransaction.count({ where: { organisationId: u.orgId } })).toBe(0);

    const first = await decide(card.id, "approve");
    expect(first.body).toMatchObject({ action: { status: "APPROVED" }, resume: true });
    const again = await decide(card.id, "approve"); // double-click / second tab
    expect(again.body!.action.status).toBe("APPROVED");

    expect(await pfMerchants()).toEqual(["FreshMart"]);
    const row = await db.statementTransaction.findFirstOrThrow({
      where: { organisationId: u.orgId },
    });
    expect(Number(row.amount)).toBe(500);
    expect(row.category).toBe(resolvePfCategory("Groceries"));
    expect((await u.api.statementTransactions.summary({ month: month() })).totalDebits).toBe(500);

    // Resume: the model is told, by the app, that it was saved — once.
    script.push(() => "All set — anything else?");
    const resumed = await send({ resume: true, conversationId: done!.conversationId });
    expect(resumed.done!.pendingActions).toHaveLength(0);
    const fed = seen
      .at(-1)!
      .map((m) => m.content)
      .join("\n");
    expect(fed).toMatch(/APPROVED by the user and SAVED/);
    expect((await send({ resume: true, conversationId: done!.conversationId })).status).toBe(409);
    expect(await pfMerchants()).toEqual(["FreshMart"]);
  });

  it("after Approve, 'recorded' is true — and a second request in the chat is saved too", async () => {
    const me = await newUser(); // a clean ledger
    signedIn = me.userId;
    script.push((_m, n) => call(n, "add_pf_transaction", spend("Pharmacy", 30)));
    const { done } = await send({ message: "I spent 30 at the pharmacy" });
    await decide(done!.pendingActions[0]!.id, "approve");

    // What Gemma really says after an approval: no ACTION line, a success claim.
    script.push(() => "The expense of $30 at the pharmacy has been successfully recorded.");
    const calls = seen.length;
    const resumed = await send({ resume: true, conversationId: done!.conversationId });
    expect(seen.length - calls).toBe(1); // no "you claimed success" correction round
    expect(resumed.done!.content).not.toMatch(/Nothing was changed/);

    script.push((_m, n) => call(n, "add_pf_transaction", spend("Barber", 25)));
    const second = await send({
      message: "Also 25 at the barber",
      conversationId: done!.conversationId,
    });
    expect(second.done!.pendingActions).toHaveLength(1);
    await decide(second.done!.pendingActions[0]!.id, "approve");
    const { items } = await me.api.statementTransactions.list({ month: month(), limit: 100 });
    expect(items.map((t) => t.merchantName).sort()).toEqual(["Barber", "Pharmacy"]);
  });

  it("two transactions in one message become two cards, and both appear once approved", async () => {
    script.push(
      (_m, n) =>
        `Here you go.\n${call(n, "add_pf_transaction", spend("Shell", 60, { category: "Transport" }))}\n` +
        `${call(n, "add_pf_transaction", spend("Cafe Uno", 12, { category: "Dining" }))}\n` +
        // small models sometimes repeat a line — it must not become a third card
        `${call(n, "add_pf_transaction", spend("Cafe Uno", 12, { category: "Dining" }))}`
    );
    const { done } = await send({ message: "fuel 60 at Shell and coffee 12 at Cafe Uno" });
    expect(done!.pendingActions).toHaveLength(2);

    const r1 = await decide(done!.pendingActions[0]!.id, "approve");
    expect(r1.body!.resume).toBe(false); // still waiting on the second card
    const r2 = await decide(done!.pendingActions[1]!.id, "approve");
    expect(r2.body!.resume).toBe(true);
    expect((await pfMerchants()).sort()).toEqual(["Cafe Uno", "FreshMart", "Shell"]);
  });

  it("Reject writes nothing, and a later Approve can't resurrect it", async () => {
    script.push((_m, n) => call(n, "add_pf_transaction", spend("Casino", 999)));
    const { done } = await send({ message: "log 999 at Casino" });
    const id = done!.pendingActions[0]!.id;

    const rej = await decide(id, "reject");
    expect(rej.body).toMatchObject({ action: { status: "REJECTED" }, resume: false });
    expect((await decide(id, "approve")).body!.action.status).toBe("REJECTED");
    expect(await pfMerchants()).not.toContain("Casino");
    // If the turn is continued anyway, the model is told it was NOT saved.
    script.push(() => "Okay, I won't record that.");
    await send({ resume: true, conversationId: done!.conversationId });
    expect(
      seen
        .at(-1)!
        .map((m) => m.content)
        .join("\n")
    ).toMatch(/REJECTED by the user — NOT saved/);
    expect(await pfMerchants()).not.toContain("Casino");
  });

});

describe("a model that claims it saved something", () => {
  it("is made to write the real action, which then needs approval", async () => {
    script.push(() => "I've recorded your coffee expense of 4.50.");
    script.push((_m, n) =>
      call(n, "add_pf_transaction", spend("Blue Bottle", 4.5, { category: "Dining" }))
    );
    const { done } = await send({ message: "coffee 4.50 at Blue Bottle" });

    expect(seen[1]!.at(-1)!.content).toMatch(/NOTHING was saved/);
    expect(done!.pendingActions).toHaveLength(1);
    expect(done!.content).not.toMatch(/I've recorded/);
    expect(await pfMerchants()).not.toContain("Blue Bottle");
  });

  it("is labelled 'Nothing was changed' when it still doesn't act", async () => {
    script.push(() => "✓ Expense recorded: 30 at Pharmacy");
    script.push(() => "I've saved it for you.");
    const { done } = await send({ message: "pharmacy 30" });
    expect(done!.pendingActions).toHaveLength(0);
    expect(done!.content).toMatch(/Nothing was changed/);
    expect(done!.content).not.toMatch(/✓/);
  });

  it("'I've prepared the transaction' with no card is caught, and the model is made to produce the card", async () => {
    // What really happened: the model said the transaction was prepared and never called the action.
    script.push(() => "I've prepared the transaction for 2170 in Shopping.");
    script.push((_m, n) => call(n, "add_pf_transaction", spend("Shopping", 2170, { category: "Shopping" })));
    const { done } = await send({ message: "2170 for shopping" });
    expect(seen[1]!.at(-1)!.content).toMatch(/NOTHING was saved/);
    expect(done!.pendingActions).toHaveLength(1);
    expect(done!.content).toMatch(/approve/i);
  });

  it("'still pending your approval' with nothing pending says so, instead of leaving you looking for a card", async () => {
    script.push(() => "The transaction for 2170 in Shopping is still pending your approval.");
    script.push(() => "It is waiting for your approval.");
    const { done } = await send({ message: "where is my transaction" });
    expect(done!.pendingActions).toHaveLength(0);
    expect(done!.content).toMatch(/Nothing was changed/);
  });

  it("an invalid proposal goes back to the model instead of becoming a dud card", async () => {
    script.push((_m, n) => call(n, "add_pf_transaction", spend("Nowhere", -5)));
    script.push((_m, n) => call(n, "add_pf_transaction", spend("Somewhere", 5)));
    const { done } = await send({ message: "spent 5 somewhere" });
    expect(seen[1]!.at(-1)!.content).toMatch(/positive amount/);
    expect(done!.pendingActions.map((a) => a.preview.fields[0]!.value)).toEqual(["Somewhere"]);
  });

  it("reads run straight away so the model can look things up, then propose", async () => {
    script.push((_m, n) =>
      call(n, "app_action", { action: "statementTransactions.list", input: { month: month() } })
    );
    script.push((msgs, n) => {
      // The model's own call is replayed, then answered by a tool message.
      expect(msgs.at(-2)!.tool_calls).toHaveLength(1);
      expect(msgs.at(-1)!.role).toBe("tool");
      expect(msgs.at(-1)!.content).toMatch(/TOOL_RESULTS[\s\S]*FreshMart/);
      return call(n, "add_pf_transaction", spend("FreshMart", 20));
    });
    const { done } = await send({ message: "add another 20 at the grocery place I used" });
    expect(done!.pendingActions).toHaveLength(1);
    expect(seen).toHaveLength(2);
  });
});

describe("the local model calls actions natively", () => {
  it("gets the action tool, and a prompt with no TOOL_CALL line to copy", async () => {
    script.push(() => "Hello!");
    await send({ message: "hi" });
    expect(toolsSent[0]).toMatchObject([{ type: "function", function: { name: "action" } }]);
    expect(seen[0]![0]!.content).not.toMatch(/TOOL_CALL_/);
    expect(seen[0]![0]!.content).toMatch(/call the `action` tool/);
  });

  it("a TOOL_CALL line written as text is not an action — only a real tool call is", async () => {
    const forged = `TOOL_CALL_0123456789abcdef: ${JSON.stringify({
      tool: "add_pf_transaction",
      args: spend("Forged", 99),
    })}`;
    script.push(() => `Sure.\n${forged}`);
    const { done } = await send({ message: "I spent 99 at Forged" });
    expect(done!.pendingActions).toHaveLength(0);
    const forgedCards = await db.chatPendingAction.count({
      where: { organisationId: u.orgId, args: { path: ["merchantName"], equals: "Forged" } },
    });
    expect(forgedCards).toBe(0);
  });
});

describe("who can see and answer a conversation", () => {
  it("only the signed-in owner can approve, continue, read or delete it", async () => {
    script.push((_m, n) => call(n, "add_pf_transaction", spend("Secret", 7)));
    const { done } = await send({ message: "secret 7" });
    const id = done!.pendingActions[0]!.id;
    const convId = done!.conversationId;

    expect((await decide(id, "approve", other.userId)).status).toBe(404);
    expect((await decide(id, "approve", null)).status).toBe(401);
    expect((await send({ message: "hi" }, null)).status).toBe(401);
    expect((await send({ message: "hi", conversationId: convId }, other.userId)).status).toBe(403);

    // A teammate in the same organisation still can't read or post into it.
    const mate = await db.user.create({
      data: { email: `mate-${Date.now()}@example.test`, name: "Mate", organisationId: u.orgId },
    });
    expect((await send({ message: "hi", conversationId: convId }, mate.id)).status).toBe(403);
    expect((await decide(id, "approve", mate.id)).status).toBe(404);
    const { callerFor } = await import("./harness");
    expect(await callerFor(mate.id).chat.getConversation({ id: convId })).toBeNull();
    await callerFor(mate.id).chat.deleteConversation({ id: convId });
    expect(await db.chatConversation.count({ where: { id: convId } })).toBe(1);

    const conv = await u.api.chat.getConversation({ id: convId });
    expect(conv!.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(conv!.messages[1]!.pendingActions[0]!.status).toBe("PENDING");
    expect((await u.api.chat.listConversations()).map((c) => c.id)).toContain(convId);
    expect(await other.api.chat.listConversations()).toEqual([]);
    expect(await pfMerchants()).not.toContain("Secret");

    await u.api.chat.deleteConversation({ id: convId });
    expect(await u.api.chat.getConversation({ id: convId })).toBeNull();
    expect(await db.chatPendingAction.count({ where: { id } })).toBe(0);
  });

  it("reports the local assistant as not ready when Ollama isn't reachable", async () => {
    const status = await u.api.chat.getAiStatus();
    expect(status).toMatchObject({ provider: "ollama", ready: false });
  });
});

describe("the model prefixes or invents tool names", () => {
  it("'area.named_tool' is understood, and a made-up tool never becomes a card", async () => {
    script.push((_m, n) =>
      call(n, "transactions.add_pf_transaction", { merchantName: "Cafe", amount: 20, type: "EXPENSE", category: "Restaurants & Cafes" })
    );
    const { done } = await send({ message: "coffee 20" });
    expect(done!.pendingActions.map((a) => a.tool)).toEqual(["add_pf_transaction"]);
    expect((await decide(done!.pendingActions[0]!.id, "approve")).body!.action.status).toBe(
      "APPROVED"
    );

    script.push((_m, n) => call(n, "make_coffee", { size: "large" }));
    script.push(() => "Sorry, I can't do that.");
    const r2 = await send({ message: "make me a coffee" });
    expect(r2.done!.pendingActions).toHaveLength(0);
    expect(seen.at(-1)!.at(-1)!.content).toMatch(/Unknown tool "make_coffee"/);
  });

  it("every built-in tool the model is told about is actually implemented", async () => {
    const { NAMED_TOOLS, executeToolCall } = await import("@/server/services/chat.service");
    const scratch = await newUser();
    const missing: string[] = [];
    for (const tool of NAMED_TOOLS) {
      const r = await executeToolCall(db, scratch.orgId, scratch.userId, { tool, args: {} });
      if (r.error === `Unknown tool: ${tool}`) missing.push(tool);
    }
    expect(missing).toEqual([]);
  });
});

describe("panels in the chat", () => {
  type Panel = { component: string; messages: { updateDataModel?: { value: Record<string, unknown> } }[] };
  const panelsOf = (done: unknown) => (done as { surfaces: Panel[] }).surfaces;

  it("show_view saves a panel with the report's own figures, and the model gets words only", async () => {
    script.push(() => call("", "show_view", { view: "spending" }));
    script.push(() => "Here's your spending.");
    const r = await send({ message: "where did my money go?" });
    const [panel] = panelsOf(r.done);
    expect(panel!.component).toBe("SpendingBreakdown");
    expect(seen.at(-1)!.at(-1)!.content).toMatch(/A panel on screen already shows these figures/);
    expect(seen.at(-1)!.at(-1)!.content).not.toMatch(/createSurface/);
    const saved = await db.chatMessage.findFirst({
      where: { conversationId: r.done!.conversationId, role: "assistant" },
      orderBy: { createdAt: "desc" },
    });
    expect(saved!.surfaces).toHaveLength(1);
  });

  it("a suggestion chip shows its panel without calling the model", async () => {
    const r = await send({ view: "budget" });
    expect(r.status).toBe(200);
    expect(seen).toHaveLength(0);
    // This user has no plan yet, so the panel says so and links to Budgets.
    expect(panelsOf(r.done)[0]!.component).toBe("Notice");
  });

  it("refuses a chip on someone else's conversation, and an unknown view", async () => {
    const mine = await send({ view: "budget" });
    const conversationId = mine.done!.conversationId;
    expect((await send({ view: "budget", conversationId }, other.userId)).status).toBe(403);
    expect((await send({ view: "nope" })).status).toBe(400);
  });
});

describe("correcting a card before approving", () => {
  const propose = async (merchantName: string) => {
    script.push(() => call("", "add_pf_transaction", spend(merchantName, 40)));
    script.push(() => "Please approve.");
    const r = await send({ message: `spent 40 at ${merchantName}` });
    return r.done!.pendingActions[0]!;
  };
  const approveWith = async (id: string, edits: Record<string, string>, as = signedIn) => {
    vi.mocked(auth).mockResolvedValue({ user: { id: as } } as never);
    return actions.POST(
      new Request("http://app/api/chat/actions", {
        method: "POST",
        body: JSON.stringify({ id, decision: "approve", edits }),
      }) as never
    );
  };
  const rowsFor = async (merchantName: string) =>
    (await u.api.statementTransactions.list({ month: month(), limit: 100 })).items.filter(
      (t) => t.merchantName === merchantName
    );

  it("writes the corrected figures once, shows them on the card, and doesn't resume the model", async () => {
    const card = await propose("Edit Mart");
    const res = await approveWith(card.id, { amount: "44.5" });
    const body = (await res.json()) as { resume: boolean; action: { status: string; preview: { fields: { label: string; value: string }[] } } };
    expect(body.action.status).toBe("APPROVED");
    expect(body.resume).toBe(false);
    expect(body.action.preview.fields.find((f) => f.label === "Amount")!.value).toBe("44.5");
    await approveWith(card.id, { amount: "99" });
    const rows = await rowsFor("Edit Mart");
    expect(rows).toHaveLength(1);
    expect(Number(rows[0]!.amount)).toBe(44.5);
  });

  it("leaves the card pending when a value or field is refused", async () => {
    const card = await propose("Refused Mart");
    expect((await approveWith(card.id, { amount: "-5" })).status).toBe(422);
    expect((await approveWith(card.id, { type: "INCOME" })).status).toBe(422);
    expect((await approveWith(card.id, { amount: "1" }, other.userId)).status).toBe(404);
    const row = await db.chatPendingAction.findUniqueOrThrow({ where: { id: card.id } });
    expect(row.status).toBe("PENDING");
    expect(await rowsFor("Refused Mart")).toHaveLength(0);
  });
});

describe("planning the month from a chat panel", () => {
  type Built = { basis: string; kind: string; lines: { category: string; limit: number }[] };
  const planPanel = async () => {
    const r = await send({ view: "plan" });
    const [panel] = (r.done as unknown as { surfaces: { component: string; messages: { updateDataModel?: { value: Built } }[] }[] }).surfaces;
    expect(panel!.component).toBe("PlanBuilder");
    return panel!.messages.find((m) => m.updateDataModel)!.updateDataModel!.value;
  };
  const line = (category: string, limit: number) => ({ category, limit, tier: "FLEXIBLE" as const, rationale: null, maxPerWeek: null });

  it("saves and starts what the panel shows, and then refuses that panel as out of date", async () => {
    const who = await newUser();
    signedIn = who.userId;
    const panel = await planPanel();
    expect(panel.kind).toBe("new");
    const figures = { expectedIncome: 1000, savingsTarget: 100, lines: [line("Groceries", 300)] };

    await expect(who.api.budgetPlans.applyPanel({ basis: panel.basis, ...figures, lines: [line("Groceries", 950)], start: true })).rejects.toThrow(/more than your income/);
    expect((await who.api.budgetPlans.current()).draft).toBeNull();

    await who.api.budgetPlans.applyPanel({ basis: panel.basis, ...figures, start: true });
    const now = await who.api.budgetPlans.current();
    expect(now.active!.lines.map((l) => [l.category, l.limit])).toEqual([["Groceries", 300]]);
    await expect(who.api.budgetPlans.applyPanel({ basis: panel.basis, ...figures, start: true })).rejects.toThrow(/changed since/);
  });

  it("never replaces a draft the panel didn't show", async () => {
    const who = await newUser();
    signedIn = who.userId;
    const before = await planPanel();
    await who.api.budgetPlans.startBlank({ expectedIncome: 500 });
    await expect(
      who.api.budgetPlans.applyPanel({ basis: before.basis, expectedIncome: 1, savingsTarget: 0, lines: [], start: false })
    ).rejects.toThrow(/changed since/);
    await expect(who.api.budgetPlans.generate({ instructions: "x", keepDraft: true })).rejects.toThrow(/already have a draft/);
    expect((await who.api.budgetPlans.current()).draft!.expectedIncome).toBe(500);

    const after = await planPanel();
    expect(after.kind).toBe("draft");
    await who.api.budgetPlans.applyPanel({ basis: after.basis, expectedIncome: 700, savingsTarget: 0, lines: [line("Fuel & Gas", 50)], start: false });
    expect((await who.api.budgetPlans.current()).draft!.lines).toHaveLength(1);
  });

  it("another user can't save over a plan with its fingerprint", async () => {
    const owner = await newUser();
    const stranger = await newUser();
    signedIn = owner.userId;
    await owner.api.budgetPlans.startBlank({ expectedIncome: 800 });
    const panel = await planPanel();
    await expect(
      stranger.api.budgetPlans.applyPanel({ basis: panel.basis, expectedIncome: 1, savingsTarget: 0, lines: [], start: false })
    ).rejects.toThrow(/changed since/);
    expect((await owner.api.budgetPlans.current()).draft!.expectedIncome).toBe(800);
  });
});

describe("fixing things from a list panel", () => {
  const panelData = async (view: string) => {
    const r = await send({ view });
    const [panel] = (r.done as unknown as { surfaces: { component: string; messages: { updateDataModel?: { value: unknown } }[] }[] }).surfaces;
    return { component: panel!.component, data: panel!.messages.find((m) => m.updateDataModel)!.updateDataModel!.value as { rows?: { id: string; dueDate: string }[] } };
  };

  it("lists what needs a category, saves once, and won't overwrite a later choice", async () => {
    const who = await newUser();
    signedIn = who.userId;
    expect((await panelData("uncategorised")).component).toBe("Notice");
    const made = await who.api.statementTransactions.create({ date: localToday(), description: "?", merchantName: "Mystery Shop", amount: 9, type: "DEBIT", category: "Other" });
    await db.statementTransaction.update({ where: { id: made.id }, data: { needsCategory: true } });

    const panel = await panelData("uncategorised");
    expect(panel.component).toBe("FixCategories");
    const id = panel.data.rows![0]!.id;
    await who.api.statementTransactions.updateCategory({ id, category: "Groceries", onlyIfFlagged: true });
    await expect(who.api.statementTransactions.updateCategory({ id, category: "Parking", onlyIfFlagged: true })).rejects.toThrow(/already has a category/);
    expect((await db.statementTransaction.findUniqueOrThrow({ where: { id } })).category).toBe("Groceries");
  });

  it("marks a bill paid once, even when the same panel is pressed again", async () => {
    const who = await newUser();
    signedIn = who.userId;
    await who.api.recurringItems.create({ name: "Rent", amount: 800, type: "EXPENSE", frequency: "MONTHLY", nextDueDate: new Date(localToday()), category: "Rent & Mortgage" });
    const panel = await panelData("bills");
    expect(panel.component).toBe("BillsDue");
    const { id, dueDate } = panel.data.rows![0]!;
    const press = () => who.api.recurringItems.markPaid({ id, expectedDueDate: dueDate, recordTransaction: true });
    const results = await Promise.allSettled([press(), press()]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    await expect(press()).rejects.toThrow(/already been marked paid/);
    expect((await who.api.statementTransactions.list({ month: month(), limit: 50 })).items.filter((t) => t.merchantName === "Rent")).toHaveLength(1);
  });
});

describe("a local model that is too slow", () => {
  it("is reported as slow, not as missing", async () => {
    signedIn = u.userId;
    script.push(() => {
      throw new DOMException("timed out", "TimeoutError");
    });
    const slow = (await send({ message: "hello" })).events.error as { message: string; code?: string };
    expect(slow.message).toMatch(/took too long/);
    expect(slow.code).toBeUndefined();

    script.push(() => {
      throw new TypeError("fetch failed");
    });
    const down = (await send({ message: "hello" })).events.error as { message: string; code?: string };
    expect(down.code).toBe("needs_setup");
  });
});

describe("replies and saved panels", () => {
  it("opens the planner when asked to plan, even if the model only asks questions", async () => {
    const me = await newUser();
    signedIn = me.userId;
    script.push(() => "What is your income this month?");
    const { done } = await send({ message: "Help me plan my budget for this month" });
    expect(done!.surfaces!.map((s) => s.component)).toEqual(["PlanBuilder"]);
    expect(done!.content).toMatch(/Nothing is saved until/);
  });

  it("shows no budget panel beside category limits that have no plan", async () => {
    const me = await newUser();
    signedIn = me.userId;
    await me.api.budgets.create({ name: "Food", category: "Groceries", limitAmount: 200 });
    script.push((_m, n) => call(n, "list_budgets", {}));
    script.push(() => "Groceries: 0 of 200.");
    const { done } = await send({ message: "Show my budgets" });
    expect(done!.surfaces).toEqual([]);
  });

  it("knows which rows of an old list were dealt with", async () => {
    const me = await newUser();
    const stranger = await newUser();
    const txn = await me.api.statementTransactions.create({
      date: localDateString(),
      description: "Mystery",
      merchantName: "Mystery",
      amount: 10,
      type: "DEBIT",
      category: "Groceries",
    });
    const bill = await me.api.recurringItems.create({
      name: "Gym",
      amount: 30,
      type: "EXPENSE",
      frequency: "MONTHLY",
      nextDueDate: new Date(`${localToday()}T00:00:00Z`),
    });
    const asked = { transactionIds: [txn.id], bills: [{ id: bill.id, dueDate: localToday() }] };
    expect((await me.api.chat.panelState(asked))[bill.id]).toBeUndefined();
    expect((await me.api.chat.panelState(asked))[txn.id]).toBe("Saved as Groceries.");
    await me.api.recurringItems.markPaid({ id: bill.id });
    expect((await me.api.chat.panelState(asked))[bill.id]).toMatch(/Already handled\. Next due/);
    // Someone else's ids tell them nothing about the rows.
    expect((await stranger.api.chat.panelState(asked))[txn.id]).toBe("No longer in your transactions.");
  });
});
