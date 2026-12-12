"use client";
// The React side of Trivio's A2UI catalog. Each component gets one validated `data` prop.

import { createContext, useContext, useState } from "react";
import Link from "next/link";
import { ArrowRight, X } from "lucide-react";
import { Catalog } from "@a2ui/web_core";
import { CommonSchemas } from "@a2ui/web_core/v1_0";
import { createComponentImplementation, useA2uiSurface } from "@a2ui/react";
import { z } from "zod";
import {
  A2UI_VERSION,
  CATALOG_ID,
  componentData,
  type ComponentData,
  type ComponentName,
} from "@/lib/a2ui/catalog";
import { formatCurrency } from "@/lib/utils";
import { COLORS, textTone } from "@/app/(app)/budgets/_components/types";
import { PayRule } from "@/app/(app)/_components/pay-rule";
import { CategoryPicker } from "@/app/(app)/pf/transactions/_components/category-picker";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

const tone = (s: "ON_TRACK" | "WATCH" | "OVER") =>
  s === "OVER" ? COLORS.red : s === "WATCH" ? COLORS.amber : COLORS.green;

function Track({ share, color }: { share: number; color: string }) {
  return (
    <div className="bg-muted mt-1.5 h-1.5 overflow-hidden rounded-full">
      <div className="h-full rounded-full" style={{ width: `${Math.min(Math.max(share, 0), 1) * 100}%`, background: color }} />
    </div>
  );
}

function PanelLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link href={href} className="text-primary mt-3 inline-flex items-center gap-1 text-xs font-medium hover:underline">
      {children} <ArrowRight className="h-3 w-3" />
    </Link>
  );
}

function BudgetOverview({ data }: { data: ComponentData<"BudgetOverview"> }) {
  const fmt = (n: number) => formatCurrency(n, data.currency);
  const soft = { color: "rgba(244,243,239,0.72)" };
  return (
    <div className="bg-card overflow-hidden rounded-xl border">
      <div className="p-4" style={{ background: "#0A2116", color: "#F4F3EF" }}>
        <p className="text-xs font-medium" style={soft}>
          Safe to spend a day
        </p>
        <p className="num mt-1 text-3xl font-medium">{data.safePerDay == null ? "—" : fmt(data.safePerDay)}</p>
        <div className="mt-3">
          <PayRule
            asOf={data.asOf}
            dayNumber={data.dayNumber}
            expectedDays={data.expectedDays}
            used={data.planned > 0 ? data.spent / data.planned : 0}
          />
        </div>
        <p className="mt-3 text-xs" style={soft}>
          <span className="num" style={{ color: "#F4F3EF" }}>
            {fmt(data.spent)}
          </span>{" "}
          of <span className="num">{fmt(data.planned)}</span> planned, {data.daysLeft} days left
        </p>
      </div>
      <div className="p-4">
        <ul className="space-y-3">
          {data.lines.map((l) => (
            <li key={l.category}>
              <div className="flex items-baseline justify-between gap-3 text-xs">
                <span className="text-foreground truncate">{l.category}</span>
                <span className="num shrink-0" style={{ color: textTone(tone(l.status)) }}>
                  {fmt(l.spent)}
                  <span className="text-muted-foreground"> / {fmt(l.limit)}</span>
                </span>
              </div>
              <Track share={l.limit > 0 ? l.spent / l.limit : 1} color={tone(l.status)} />
            </li>
          ))}
        </ul>
        <PanelLink href="/budgets">Open Budgets</PanelLink>
      </div>
    </div>
  );
}

function SpendingBreakdown({ data }: { data: ComponentData<"SpendingBreakdown"> }) {
  const fmt = (n: number) => formatCurrency(n, data.currency);
  const top = data.items[0]?.total ?? 0;
  return (
    <div className="bg-card rounded-xl border p-4">
      <p className="text-muted-foreground text-xs">{data.period}</p>
      <p className="num mt-1 text-2xl font-medium">{fmt(data.spent)}</p>
      <p className="text-muted-foreground text-xs">
        spent, against <span className="num">{fmt(data.income)}</span> income
      </p>
      {data.items.length === 0 ? (
        <p className="text-muted-foreground mt-3 text-xs">No spending recorded in this period.</p>
      ) : (
        <ul className="mt-4 space-y-3">
          {data.items.map((i) => (
            <li key={i.name}>
              <div className="flex items-baseline justify-between gap-3 text-xs">
                <span className="text-foreground truncate">{i.name}</span>
                <span className="shrink-0">
                  <span className="num">{fmt(i.total)}</span>
                  <span className="num text-muted-foreground ml-2 inline-block w-11 text-right">{i.sharePct}%</span>
                </span>
              </div>
              <Track share={top > 0 ? i.total / top : 0} color={COLORS.green} />
            </li>
          ))}
        </ul>
      )}
      {data.otherItems > 0 && (
        <p className="text-muted-foreground mt-2 text-xs">and {data.otherItems} smaller ones</p>
      )}
      <PanelLink href="/pf/transactions">Open Transactions</PanelLink>
    </div>
  );
}

/** Send a user's click to whoever drew the panel. */
function useDispatch() {
  const surface = useA2uiSurface();
  return (name: string, context: Record<string, unknown>) =>
    void surface?.dispatchAction({ event: { name, context } }, "root");
}

/** True while the chat is busy. Not panel data: changing it must not rebuild a half-filled form. */
export const PanelBusy = createContext(false);

function ProposalForm({ data }: { data: ComponentData<"ProposalForm"> }) {
  const dispatch = useDispatch();
  const [values, setValues] = useState(() => Object.fromEntries(data.fields.map((f) => [f.key, f.value])));
  const busy = useContext(PanelBusy);
  const editsIn = (all: Record<string, string>) =>
    JSON.stringify(Object.fromEntries(data.fields.filter((f) => all[f.key] !== f.value).map((f) => [f.key, all[f.key]!])));
  const set = (key: string, value: string) => {
    const next = { ...values, [key]: value };
    setValues(next);
    // The chat keeps the latest corrections, so "Approve all" includes them.
    dispatch("edit_action", { actionId: data.actionId, edits: editsIn(next) });
  };
  return (
    <form
      className="border-amber-200 bg-amber-50 w-full rounded-xl border px-3.5 py-3 text-xs"
      data-testid="chat-approval-card"
      data-status="PENDING"
      onSubmit={(e) => {
        e.preventDefault();
        dispatch("approve_action", { actionId: data.actionId, edits: editsIn(values) });
      }}
    >
      <p className="mb-2 font-semibold">{data.title}</p>
      <div className="space-y-2">
        {data.fields.map((f) => {
          const id = `${data.actionId}-${f.key}`;
          return (
            <div key={f.key} role="group" aria-label={f.label} className="grid grid-cols-[6.5rem_1fr] items-center gap-2">
              <label htmlFor={id} className="text-muted-foreground truncate">
                {f.label}
              </label>
              {f.type === "category" ? (
                <CategoryPicker
                  value={values[f.key]!}
                  onChange={(c) => set(f.key, c)}
                  triggerClassName="bg-card h-8 w-full justify-between rounded-lg border px-2 text-xs"
                />
              ) : (
                <Input
                  id={id}
                  className={`bg-card h-8 text-xs ${f.type === "number" ? "num" : ""}`}
                  type={f.type === "date" ? "date" : f.type === "number" ? "number" : "text"}
                  step={f.type === "number" ? "0.01" : undefined}
                  min={f.type === "number" ? "0.01" : undefined}
                  required
                  value={values[f.key]}
                  onChange={(e) => set(f.key, e.target.value)}
                />
              )}
            </div>
          );
        })}
      </div>
      {data.details.map((d) => (
        <p key={d.label} className="text-muted-foreground mt-2">
          {d.label}: <span className="text-foreground">{d.value}</span>
        </p>
      ))}
      {data.warning && (
        <p className="mt-2 rounded-md bg-amber-100 px-2 py-1.5 font-medium text-amber-900" role="note" data-testid="chat-approval-warning">
          {data.warning}
        </p>
      )}
      <div className="mt-3 flex gap-2">
        <Button type="submit" size="sm" className="h-8 text-xs" disabled={busy}>
          Approve
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-8 text-xs"
          disabled={busy}
          onClick={() => dispatch("reject_action", { actionId: data.actionId })}
        >
          Reject
        </Button>
      </div>
    </form>
  );
}

/** What the chat is doing with a plan panel's request. */
export interface PlanStatus {
  pending: "save" | "start" | "generate" | null;
  done: string | null;
  error: string | null;
}
export const PlanStatusContext = createContext<PlanStatus>({ pending: null, done: null, error: null });

type PlanRow = { key: string; category: string; limit: string; tier: ComponentData<"PlanBuilder">["lines"][number]["tier"]; rationale: string | null; maxPerWeek: number | null };

function PlanBuilder({ data }: { data: ComponentData<"PlanBuilder"> }) {
  const dispatch = useDispatch();
  const status = useContext(PlanStatusContext);
  const busy = useContext(PanelBusy) || status.pending !== null;
  const fmt = (n: number) => formatCurrency(n, data.currency);
  const [income, setIncome] = useState(data.income ? String(data.income) : "");
  const [savings, setSavings] = useState(data.savings ? String(data.savings) : "");
  const [rows, setRows] = useState<PlanRow[]>(() => data.lines.map((l) => ({ ...l, key: l.category, limit: String(l.limit) })));
  const [instructions, setInstructions] = useState("");

  const num = (s: string) => (Number.isFinite(parseFloat(s)) ? Math.max(0, parseFloat(s)) : 0);
  const total = rows.reduce((s, r) => s + num(r.limit), 0);
  const left = num(income) - num(savings) - total;
  const over = left < -0.005;

  const submit = (start: boolean) =>
    dispatch(start ? "plan_start" : "plan_save", {
      plan: JSON.stringify({
        basis: data.basis,
        expectedIncome: num(income),
        savingsTarget: num(savings),
        lines: rows
          .filter((r) => num(r.limit) > 0)
          .map((r) => ({ category: r.category, limit: num(r.limit), tier: r.tier, rationale: r.rationale, maxPerWeek: r.maxPerWeek })),
      }),
    });

  if (status.done) {
    return (
      <div className="bg-card rounded-xl border p-4" role="status">
        <p className="text-sm font-medium">{status.done}</p>
        <PanelLink href="/budgets">Open Budgets</PanelLink>
      </div>
    );
  }

  const heading = { draft: "Your draft plan", active: "Change this month's plan", new: "Plan this month" }[data.kind];
  return (
    <div className="bg-card rounded-xl border p-4 text-xs">
      <p className="text-sm font-medium">{heading}</p>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <label className="space-y-1">
          <span className="text-muted-foreground">Income this month</span>
          <Input className="num h-8 text-xs" type="number" min="0" step="0.01" value={income} onChange={(e) => setIncome(e.target.value)} />
        </label>
        <label className="space-y-1">
          <span className="text-muted-foreground">Set aside as savings</span>
          <Input className="num h-8 text-xs" type="number" min="0" step="0.01" value={savings} onChange={(e) => setSavings(e.target.value)} />
        </label>
      </div>

      <ul className="mt-3 space-y-2">
        {rows.map((r) => (
          <li key={r.key} className="grid grid-cols-[1fr_5.25rem_auto] items-center gap-2">
            <span className="truncate" title={r.rationale ?? r.category}>
              {r.category}
            </span>
            <Input
              aria-label={`Limit for ${r.category}`}
              className="num h-8 text-right text-xs"
              type="number"
              min="0"
              step="0.01"
              value={r.limit}
              onChange={(e) => setRows((rs) => rs.map((x) => (x.key === r.key ? { ...x, limit: e.target.value } : x)))}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="hit-area h-7 w-7"
              aria-label={`Remove ${r.category}`}
              onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}
            >
              <X className="h-3.5 w-3.5" />
            </Button>
          </li>
        ))}
      </ul>
      <div className="mt-2">
        <CategoryPicker
          value="Add a category"
          onChange={(c) =>
            setRows((rs) =>
              rs.some((r) => r.category.toLowerCase() === c.toLowerCase())
                ? rs
                : [...rs, { key: c, category: c, limit: "", tier: "FLEXIBLE", rationale: null, maxPerWeek: null }]
            )
          }
          triggerClassName="h-8 w-full justify-between rounded-lg border border-dashed px-2 text-xs"
        />
      </div>

      <p className="mt-3 flex items-baseline justify-between gap-2 border-t pt-3" role="status">
        <span className="text-muted-foreground">
          Limits <span className="num text-foreground">{fmt(total)}</span>
        </span>
        <span className="font-medium" style={{ color: textTone(over ? COLORS.red : COLORS.green) }}>
          <span className="num">{fmt(Math.abs(left))}</span> {over ? "over your income" : "left to assign"}
        </span>
      </p>

      {status.error && (
        <p className="mt-2 rounded-md px-2 py-1.5 font-medium" style={{ color: textTone(COLORS.red), background: `${COLORS.red}14` }} role="alert">
          {status.error}
        </p>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button type="button" size="sm" className="h-8 text-xs" disabled={busy || over || !rows.some((r) => num(r.limit) > 0)} onClick={() => submit(true)}>
          {status.pending === "start" ? "Starting…" : data.kind === "active" ? "Use this plan" : "Start tracking"}
        </Button>
        <Button type="button" size="sm" variant="outline" className="h-8 text-xs" disabled={busy} onClick={() => submit(false)}>
          {status.pending === "save" ? "Saving…" : "Save as draft"}
        </Button>
      </div>

      {/* Asking the planner replaces a draft, so it's only offered when there is none. */}
      {data.kind !== "draft" && (
        <div className="mt-3 border-t pt-3">
          <label className="space-y-1">
            <span className="text-muted-foreground">Or describe your month and let the planner draft it</span>
            <textarea
              rows={2}
              maxLength={2000}
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              placeholder="Save 20% and keep eating out to once a week"
              className="border-input bg-background focus-visible:ring-ring w-full resize-y rounded-lg border px-2 py-1.5 text-xs outline-none focus-visible:ring-2"
            />
          </label>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="mt-1 h-8 text-xs"
            disabled={busy || !instructions.trim()}
            onClick={() => dispatch("plan_generate", { instructions, adjust: data.kind === "active" })}
          >
            {status.pending === "generate" ? "Planning… this can take a minute" : "Draft with AI"}
          </Button>
        </div>
      )}
    </div>
  );
}

/** How each row of a list panel is getting on, by row id. */
export type RowState = { pending: boolean; done?: string; error?: string };
export const RowsContext = createContext<Record<string, RowState>>({});

const shortDay = (ymd: string) =>
  new Date(`${ymd}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });

function RowOutcome({ state }: { state?: RowState }) {
  if (!state?.done && !state?.error) return null;
  return (
    <p className="mt-1 font-medium" style={{ color: textTone(state.error ? COLORS.red : COLORS.green) }} role={state.error ? "alert" : "status"}>
      {state.error ?? state.done}
    </p>
  );
}

const PICK = "Choose a category";

function FixRow({ row, fmt }: { row: ComponentData<"FixCategories">["rows"][number]; fmt: (n: number) => string }) {
  const dispatch = useDispatch();
  const state = useContext(RowsContext)[row.id];
  const busy = useContext(PanelBusy);
  const [category, setCategory] = useState(PICK);
  const [remember, setRemember] = useState(false);
  return (
    <li className="border-t pt-3 first:border-t-0 first:pt-0">
      <div className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 truncate font-medium">{row.title}</span>
        <span className="num shrink-0">
          {row.income ? "+" : ""}
          {fmt(row.amount)}
        </span>
      </div>
      <p className="text-muted-foreground">{shortDay(row.date)}</p>
      {!state?.done && (
        <>
          <div role="group" aria-label={`Category for ${row.title}`} className="mt-1.5 flex gap-2">
            <div className="min-w-0 flex-1">
              <CategoryPicker value={category} onChange={setCategory} triggerClassName="h-8 w-full justify-between rounded-lg border px-2 text-xs" />
            </div>
            <Button
              type="button"
              size="sm"
              className="h-8 text-xs"
              disabled={busy || state?.pending || category === PICK}
              onClick={() => dispatch("set_category", { id: row.id, category, remember })}
            >
              {state?.pending ? "Saving…" : "Save"}
            </Button>
          </div>
          {row.rememberLabel && category !== PICK && (
            <label className="mt-1.5 flex items-center gap-1.5">
              <input type="checkbox" className="accent-primary" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
              Always use this for {row.rememberLabel}
            </label>
          )}
        </>
      )}
      <RowOutcome state={state} />
    </li>
  );
}

function FixCategories({ data }: { data: ComponentData<"FixCategories"> }) {
  const fmt = (n: number) => formatCurrency(n, data.currency);
  return (
    <div className="bg-card rounded-xl border p-4 text-xs">
      <p className="text-sm font-medium">
        <span className="num">{data.total}</span> {data.total === 1 ? "transaction needs" : "transactions need"} a category
      </p>
      {data.total > data.rows.length && <p className="text-muted-foreground">The newest {data.rows.length} are below.</p>}
      <ul className="mt-3 space-y-3">
        {data.rows.map((row) => (
          <FixRow key={row.id} row={row} fmt={fmt} />
        ))}
      </ul>
      <PanelLink href="/pf/transactions">Open Transactions</PanelLink>
    </div>
  );
}

function BillsDue({ data }: { data: ComponentData<"BillsDue"> }) {
  const dispatch = useDispatch();
  const states = useContext(RowsContext);
  const busy = useContext(PanelBusy);
  const [record, setRecord] = useState(false);
  return (
    <div className="bg-card rounded-xl border p-4 text-xs">
      <p className="text-sm font-medium">Due in the next 30 days</p>
      <label className="mt-2 flex items-center gap-1.5">
        <input type="checkbox" className="accent-primary" checked={record} onChange={(e) => setRecord(e.target.checked)} />
        When I mark one paid, also add it to Transactions
      </label>
      <ul className="mt-3 space-y-3">
        {data.rows.map((row) => {
          const state = states[row.id];
          return (
            <li key={row.id} className="border-t pt-3 first:border-t-0 first:pt-0">
              <div className="flex items-center gap-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{row.name}</p>
                  <p style={row.overdue ? { color: textTone(COLORS.red) } : undefined} className={row.overdue ? "" : "text-muted-foreground"}>
                    {row.overdue ? "Overdue since" : "Due"} {shortDay(row.dueDate)}
                  </p>
                </div>
                <span className="num shrink-0">{formatCurrency(row.amount, data.currency)}</span>
                {!state?.done && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-8 text-xs"
                    disabled={busy || state?.pending}
                    aria-label={`Mark ${row.name} paid`}
                    onClick={() => dispatch("mark_paid", { id: row.id, dueDate: row.dueDate, record })}
                  >
                    {state?.pending ? "Saving…" : "Mark paid"}
                  </Button>
                )}
              </div>
              <RowOutcome state={state} />
            </li>
          );
        })}
      </ul>
      <PanelLink href="/recurring">Open Recurring</PanelLink>
    </div>
  );
}

function Notice({ data }: { data: ComponentData<"Notice"> }) {
  return (
    <div className="bg-card rounded-xl border p-4">
      <p className="text-sm font-medium">{data.title}</p>
      <p className="text-muted-foreground mt-1 text-xs">{data.body}</p>
      {data.href && <PanelLink href={data.href}>{data.linkLabel ?? "Open"}</PanelLink>}
    </div>
  );
}

const views: { [N in ComponentName]: React.FC<{ data: ComponentData<N> }> } = {
  BudgetOverview,
  SpendingBreakdown,
  ProposalForm,
  PlanBuilder,
  FixCategories,
  BillsDue,
  Notice,
};

const components = (Object.keys(views) as ComponentName[]).map((name) => {
  const View = views[name] as React.FC<{ data: unknown }>;
  return createComponentImplementation(
    { name, schema: z.object({ data: CommonSchemas.DynamicValue }) },
    ({ props }) => {
      // Saved panels outlive code changes: draw only data that still fits the catalog.
      const parsed = componentData[name].safeParse(props.data);
      return parsed.success ? <View data={parsed.data} /> : null;
    }
  );
});

export const chatCatalog = new Catalog(CATALOG_ID, A2UI_VERSION, components);
