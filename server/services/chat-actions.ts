// Bridges the AI chat onto the app's tRPC routers so the assistant can do
// anything the UI can: every orgProcedure becomes a chat "app action", run
// through the SAME procedure (validation, organisation scoping, double-entry
// checks) the UI button would call. New routers/procedures show up in the
// chat automatically — no hand-written tool needed.
import { z, type ZodTypeAny } from "zod";
import type { PrismaClient } from "@prisma/client";
import { appRouter } from "@/server/root";
import { createCallerFactory } from "@/server/trpc";

// Procedures the chat must never run. Everything else a signed-in user can
// call from the UI is fair game.
const DENYLIST: (string | RegExp)[] = [
  /^auth\./, // sign-up / session
  /^subscription\./, // Stripe checkout & billing portal
  /^chat\./, // the chat's own conversation plumbing
  /^voice\./, // mic settings + a large model download — Settings only
  "gdpr.deleteAccount", // irreversible account wipe — UI only
  "gdpr.purgeOldChatMessages",
  "gdpr.recordConsent", // consent must come from the human, not the model
  "gdpr.exportData", // bulk dump, not useful in a chat reply
  "invoices.getPdfData", // feeds the PDF renderer, not a user action
  "outreachProspects.delete", // erases a prospect and adds a do-not-contact entry — UI only
  "outreachProspects.markDnc", // do-not-contact must come from the human
  "outreachProspects.research", // spends the user's search quota and reads the web — UI only
  "outreachSettings.setSearchKey", // an API key must come from the human
  "outreachSettings.testSearchKey",
  "outreachVoice.delete",
  "outreachProspects.extract", // fetches a website: the URL must come from the paste-and-review UI
];

const MAX_RESULT_CHARS = 4000;

// Input defaults applied (under the model's own input) for chat calls only.
// The UI hides excluded transactions behind a toggle; the model can't see a
// toggle, so it must see every row (each carries isExcluded) to act on it.
const CHAT_INPUT_DEFAULTS: Record<string, Record<string, unknown>> = {
  "statementTransactions.list": { includeExcluded: true },
};

// Plain-English labels so the model can tell look-alike areas apart (e.g.
// personal-finance "statementTransactions" vs business "transactions").
// Optional: an unlabelled area is still listed and callable.
const AREA_LABELS: Record<string, string> = {
  statementTransactions:
    "PERSONAL FINANCE transactions (spending/income on the Personal Finance → Transactions page)",
  transactions: "BUSINESS journal entries (double-entry accounting)",
  dashboard:
    "BUSINESS ledger totals from journal entries only — for personal spending/income use statementTransactions.insights (breakdown by category, top merchants, trend), statementTransactions.summary or statementTransactions.list",
  pfCycles:
    "personal finance MONTHS — they follow the user's pay cycle and stay open until closed (not calendar months). list gives each month's from/to dates; pass them to statementTransactions.insights / summary / list (dateFrom/dateTo) for 'this month'. close = the user's 'close my month'",
  budgets: "personal finance budgets",
  goals: "personal finance savings goals",
  recurringItems: "personal finance recurring bills/income",
  watchlists: "personal finance spending alerts",
  bankAccounts: "business bank accounts & reconciliation",
  accounts: "business chart of accounts",
  org: "business/app settings",
  outreachToday:
    "LinkedIn OUTREACH: today's to-do list (Trivio never sends messages; the user sends them by hand)",
  outreachProspects: "LinkedIn OUTREACH prospects and their pipeline stage",
};

export interface AppAction {
  name: string; // "invoices.update"
  kind: "query" | "mutation";
  signature: string; // compact input description for the prompt
  input?: ZodTypeAny;
}

type AnyProcedure = { _def: { type: "query" | "mutation" | "subscription"; inputs: ZodTypeAny[] } };

function isDenied(name: string): boolean {
  return DENYLIST.some((d) => (typeof d === "string" ? d === name : d.test(name)));
}

/** Render a zod schema as a compact, model-readable signature. */
export function describeSchema(schema: ZodTypeAny | undefined, depth = 0): string {
  if (!schema) return "{}";
  if (depth > 4) return "…";
  const def = schema._def as { typeName: string } & Record<string, unknown>;
  switch (def.typeName) {
    case "ZodOptional":
    case "ZodNullable":
    case "ZodDefault":
      return describeSchema(def.innerType as ZodTypeAny, depth);
    case "ZodEffects":
      return describeSchema(def.schema as ZodTypeAny, depth);
    case "ZodPipeline":
      return describeSchema(def.in as ZodTypeAny, depth);
    case "ZodObject": {
      const shape = (schema as z.AnyZodObject).shape as Record<string, ZodTypeAny>;
      const fields = Object.entries(shape).map(([k, v]) => {
        const optional = v.isOptional();
        return `${k}${optional ? "?" : ""}:${describeSchema(v, depth + 1)}`;
      });
      return `{${fields.join(",")}}`;
    }
    case "ZodArray":
      return `[${describeSchema(def.type as ZodTypeAny, depth + 1)}]`;
    case "ZodEnum":
      return (def.values as string[]).join("|");
    case "ZodNativeEnum":
      return Object.values(def.values as Record<string, string>)
        .filter((v) => typeof v === "string")
        .join("|");
    case "ZodLiteral":
      return JSON.stringify(def.value);
    case "ZodUnion":
      return (def.options as ZodTypeAny[]).map((o) => describeSchema(o, depth + 1)).join("|");
    case "ZodString":
      return "string";
    case "ZodNumber":
      return "number";
    case "ZodBoolean":
      return "boolean";
    case "ZodDate":
      return "date";
    case "ZodRecord":
      return "object";
    default:
      return "any";
  }
}

// The chat tools say EXPENSE/INCOME; the transaction routers say DEBIT/CREDIT.
// A small model calling an app action directly mixes the two, so accept either.
const ENUM_SYNONYMS: Record<string, string[]> = {
  DEBIT: ["EXPENSE", "SPEND", "SPENT", "OUT"],
  CREDIT: ["INCOME", "RECEIVED", "IN"],
  EXPENSE: ["DEBIT"],
  INCOME: ["CREDIT"],
};

function coerceEnum(values: string[], value: unknown): unknown {
  if (typeof value !== "string" || values.includes(value)) return value;
  const given = value.trim().toUpperCase();
  const exact = values.find((v) => v.toUpperCase() === given);
  if (exact) return exact;
  return values.find((v) => ENUM_SYNONYMS[v]?.includes(given)) ?? value;
}

// Field names a model tends to use for a name the router calls something else.
// Only fills a field the model left out; never overrides one it set.
const FIELD_ALIASES: [alias: string, key: string][] = [
  ["merchant", "merchantName"],
  ["payee", "merchantName"],
  ["name", "merchantName"],
];

/**
 * The model speaks JSON, so dates arrive as strings. Server-side callers skip
 * superjson, so coerce strings to Dates wherever the schema expects a z.date().
 */
export function coerceInput(schema: ZodTypeAny | undefined, value: unknown): unknown {
  if (!schema || value === undefined || value === null) return value;
  const def = schema._def as { typeName: string } & Record<string, unknown>;
  switch (def.typeName) {
    case "ZodOptional":
    case "ZodNullable":
    case "ZodDefault":
      return coerceInput(def.innerType as ZodTypeAny, value);
    case "ZodEffects":
      return coerceInput(def.schema as ZodTypeAny, value);
    case "ZodDate":
      return typeof value === "string" || typeof value === "number" ? new Date(value) : value;
    case "ZodEnum":
      return coerceEnum(def.values as string[], value);
    case "ZodArray":
      return Array.isArray(value)
        ? value.map((v) => coerceInput(def.type as ZodTypeAny, v))
        : value;
    case "ZodObject": {
      if (typeof value !== "object") return value;
      const shape = (schema as z.AnyZodObject).shape as Record<string, ZodTypeAny>;
      const out: Record<string, unknown> = { ...(value as Record<string, unknown>) };
      for (const [alias, key] of FIELD_ALIASES) {
        if (key in shape && out[key] === undefined && out[alias] !== undefined) out[key] = out[alias];
      }
      for (const [k, v] of Object.entries(shape)) out[k] = coerceInput(v, out[k]);
      return out;
    }
    default:
      return value;
  }
}

let cachedActions: AppAction[] | null = null;

/** Every chat-callable procedure on the app router, derived at runtime. */
export function listAppActions(): AppAction[] {
  if (cachedActions) return cachedActions;
  const procedures = (appRouter._def as unknown as { procedures: Record<string, AnyProcedure> })
    .procedures;
  cachedActions = Object.entries(procedures)
    .filter(([name, p]) => p._def.type !== "subscription" && !isDenied(name))
    .map(([name, p]) => {
      const input = p._def.inputs[0];
      return {
        name,
        kind: p._def.type as "query" | "mutation",
        signature: describeSchema(input),
        input,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  return cachedActions;
}

/** Prompt block listing every app action, grouped by area. */
export function buildActionCatalog(): string {
  const byArea = new Map<string, string[]>();
  for (const a of listAppActions()) {
    const [area, proc] = a.name.split(".");
    const line = `${proc}${a.kind === "query" ? " (read)" : ""} ${a.signature}`;
    byArea.set(area, [...(byArea.get(area) ?? []), line]);
  }
  return [...byArea.entries()]
    .map(([area, lines]) => {
      const label = AREA_LABELS[area] ? ` — ${AREA_LABELS[area]}` : "";
      return `${area}${label}: ${lines.join("; ")}`;
    })
    .join("\n");
}

/**
 * Resolve a tool name the model wrote to an app action. Small local models
 * write the action as the tool itself and vary the separator
 * ("goals.contribute", "goals:contribute", "goals/contribute").
 */
export function findAppAction(toolName: string): AppAction | undefined {
  const name = toolName.trim().replace(/[:/]/, ".");
  return listAppActions().find((a) => a.name === name);
}

function truncate(data: unknown): unknown {
  const json = JSON.stringify(data ?? null);
  if (json.length <= MAX_RESULT_CHARS) return data;
  return `${json.slice(0, MAX_RESULT_CHARS)}… (truncated — narrow the search/filters to see more)`;
}

const createCaller = createCallerFactory(appRouter);


/**
 * Run one app action as the given user, exactly as their UI session would.
 * Organisation scoping comes from the procedure's own middleware (it re-reads
 * the user's organisation from the DB), not from anything the model supplies.
 */
export async function runAppAction(
  db: PrismaClient,
  userId: string,
  name: string,
  input: unknown
): Promise<{ action: string; kind: "query" | "mutation"; data: unknown }> {
  const action = findAppAction(name);
  if (!action)
    throw new Error(`Unknown or disallowed action "${name}". Use one listed under App actions.`);

  const caller = createCaller({
    session: { user: { id: userId }, expires: new Date(Date.now() + 60_000).toISOString() },
    db,
    ip: "chat",
  } as Parameters<typeof createCaller>[0]);

  const [area, proc] = action.name.split(".");
  const fn = (
    caller as unknown as Record<string, Record<string, (i?: unknown) => Promise<unknown>>>
  )[area][proc];
  const defaults = CHAT_INPUT_DEFAULTS[action.name];
  const merged = defaults ? { ...defaults, ...((input as object | undefined) ?? {}) } : input;
  const data = await fn(coerceInput(action.input, merged ?? undefined));
  return { action: action.name, kind: action.kind, data: truncate(data) };
}
