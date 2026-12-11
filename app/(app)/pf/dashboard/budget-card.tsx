"use client";

import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { trpc } from "@/lib/trpc/client";
import { formatCurrency } from "@/lib/utils";
import { CARD_SHADOW, COLORS, textTone } from "@/app/(app)/budgets/_components/types";

const color = (s: "ON_TRACK" | "WATCH" | "OVER") => (s === "OVER" ? COLORS.red : s === "WATCH" ? COLORS.amber : COLORS.green);
const label = { ON_TRACK: "On track", WATCH: "Watch", OVER: "Over" } as const;

/** This month's budget plan at a glance. Shows nothing until a plan is confirmed. */
export function BudgetCard({ currency }: { currency: string }) {
  const { data } = trpc.budgetPlans.current.useQuery();
  const t = data?.tracking;
  if (!data?.active || !t) return null;
  const fmt = (n: number) => formatCurrency(n, currency);
  const pace = t.dayNumber / t.expectedDays;
  const flagged = t.lines
    .filter((l) => l.status !== "ON_TRACK")
    .sort((a, b) => b.used - a.used)
    .slice(0, 3);

  return (
    <div className="bg-card rounded-2xl p-6" style={{ boxShadow: CARD_SHADOW }}>
      <div className="mb-4 flex items-start justify-between gap-3">
        <div>
          <h2 className="text-foreground font-serif text-base font-medium">Budget</h2>
          <p className="text-muted-foreground mt-0.5 text-[11px]">
            Day {t.dayNumber} of {t.expectedDays} · {t.daysLeft} days left
          </p>
        </div>
        <span
          className="rounded-full px-2.5 py-1 text-[11px] font-semibold"
          style={{ background: `${color(t.status)}1f`, color: textTone(color(t.status)) }}
        >
          {label[t.status]}
        </span>
      </div>

      <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
        <span>
          <span className="num font-medium">{fmt(t.totals.spent)}</span>
          <span className="text-muted-foreground"> of {fmt(t.totals.planned)} planned</span>
        </span>
        {t.flexibleSafePerDay != null && (
          <span className="text-muted-foreground text-xs">
            Safe to spend <span className="num text-foreground font-medium">{fmt(t.flexibleSafePerDay)}</span>/day on flexible items
          </span>
        )}
      </div>
      <div className="relative mt-2 h-2 w-full rounded-full" style={{ background: "rgba(228,225,216,0.6)" }}>
        <div
          className="h-full rounded-full"
          style={{
            width: `${Math.min(t.totals.planned > 0 ? t.totals.spent / t.totals.planned : 0, 1) * 100}%`,
            background: color(t.status),
          }}
        />
        <div
          className="absolute -top-1 h-4 w-0.5 rounded"
          style={{ left: `${Math.min(pace, 1) * 100}%`, background: "rgba(15,17,23,0.55)" }}
          title="Even-pace marker"
        />
      </div>

      {flagged.length > 0 && (
        <ul className="mt-4 space-y-1.5">
          {flagged.map((l) => (
            <li key={l.category} className="flex items-center justify-between text-xs">
              <span className="text-foreground">{l.category}</span>
              <span className="num" style={{ color: textTone(color(l.status)) }}>
                {fmt(l.spent)} of {fmt(l.limit)} · {Math.round(l.used * 100)}%
              </span>
            </li>
          ))}
        </ul>
      )}

      <Link href="/budgets" className="text-primary mt-4 inline-flex items-center gap-1 text-xs font-medium">
        Open budget <ArrowRight className="h-3 w-3" />
      </Link>
    </div>
  );
}
