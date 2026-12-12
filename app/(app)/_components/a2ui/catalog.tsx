"use client";
// The React side of Trivio's A2UI catalog. Each component gets one validated `data` prop.

import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { Catalog } from "@a2ui/web_core";
import { CommonSchemas } from "@a2ui/web_core/v1_0";
import { createComponentImplementation } from "@a2ui/react";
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
