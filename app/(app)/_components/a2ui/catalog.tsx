"use client";
// The React side of Trivio's A2UI catalog. Each component gets one validated `data` prop.

import { createContext, useContext, useState } from "react";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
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
