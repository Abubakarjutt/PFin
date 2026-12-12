"use client";

import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { trpc } from "@/lib/trpc/client";
import { formatCurrency } from "@/lib/utils";
import { CARD_SHADOW, COLORS, textTone } from "@/app/(app)/budgets/_components/types";

const color = (s: "ON_TRACK" | "WATCH" | "OVER") =>
  s === "OVER" ? COLORS.red : s === "WATCH" ? COLORS.amber : COLORS.green;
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

  const over = t.lines.filter((l) => l.status === "OVER").length;
  const used = t.totals.planned > 0 ? t.totals.spent / t.totals.planned : 0;
  const total = Math.max(used, 1);
  const note =
    t.status === "ON_TRACK"
      ? "Spending is on track for the month."
      : t.status === "OVER"
        ? `${over} ${over === 1 ? "category is" : "categories are"} above plan. Staying near this daily amount keeps the rest on track.`
        : "At this pace you'll end the month a little over plan.";

  return (
    <div className="bg-card rounded-2xl p-6 sm:p-7" style={{ boxShadow: CARD_SHADOW }}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-muted-foreground text-xs font-semibold tracking-[0.12em] uppercase">
            Safe to spend a day
          </p>
          <p className="num mt-2 font-serif text-4xl leading-none font-medium tracking-tight sm:text-5xl">
            {t.flexibleSafePerDay == null ? "—" : fmt(t.flexibleSafePerDay)}
          </p>
          <p className="text-muted-foreground mt-3 max-w-md text-sm">{note}</p>
        </div>
        <span
          className="rounded-full px-2.5 py-1 text-xs font-semibold"
          style={{ background: `${color(t.status)}1f`, color: textTone(color(t.status)) }}
        >
          {label[t.status]}
        </span>
      </div>

      <div className="mt-6 flex flex-wrap items-baseline justify-between gap-2 text-sm">
        <span>
          <span className="num font-medium">{fmt(t.totals.spent)}</span>
          <span className="text-muted-foreground"> of {fmt(t.totals.planned)} planned</span>
        </span>
        <span className="text-muted-foreground text-xs">
          Day {t.dayNumber} of {t.expectedDays} · {t.daysLeft} days left
        </span>
      </div>
      <div
        className="relative mt-2 h-2 w-full rounded-full"
        style={{ background: "rgba(228,225,216,0.6)" }}
      >
        <div className="flex h-full overflow-hidden rounded-full">
          <div
            className="h-full"
            style={{
              width: `${(Math.min(used, 1) / total) * 100}%`,
              background: t.status === "OVER" ? COLORS.amber : color(t.status),
            }}
          />
          {used > 1 && (
            <div
              className="h-full"
              style={{ width: `${((used - 1) / total) * 100}%`, background: COLORS.red }}
            />
          )}
        </div>
        <div
          className="absolute -top-1 h-4 w-0.5 rounded"
          style={{
            left: `${(Math.min(pace, 1) / total) * 100}%`,
            background: "rgba(15,17,23,0.55)",
          }}
          title="Even-pace marker"
        />
      </div>

      {flagged.length > 0 && (
        <ul className="mt-5 space-y-1.5">
          {flagged.map((l) => (
            <li key={l.category} className="flex items-center justify-between text-xs">
              <span className="text-foreground">{l.category}</span>
              <span className="num text-muted-foreground">
                {l.spent > l.limit ? `${fmt(l.spent - l.limit)} over` : `${fmt(l.remaining)} left`}{" "}
                of {fmt(l.limit)}
              </span>
            </li>
          ))}
        </ul>
      )}

      <Link
        href="/budgets"
        className="text-primary mt-4 inline-flex items-center gap-1 text-xs font-medium"
      >
        Open budget <ArrowRight className="h-3 w-3" />
      </Link>
    </div>
  );
}
