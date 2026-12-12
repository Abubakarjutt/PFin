"use client";

import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { trpc } from "@/lib/trpc/client";
import { formatCurrency } from "@/lib/utils";
import { CARD_SHADOW } from "@/app/(app)/budgets/_components/types";
import { PayRule } from "@/app/(app)/_components/pay-rule";

/** This month's budget plan at a glance. Shows nothing until a plan is confirmed. */
export function BudgetCard({ currency }: { currency: string }) {
  const { data } = trpc.budgetPlans.current.useQuery();
  const t = data?.tracking;
  if (!data?.active || !t) return null;
  const fmt = (n: number) => formatCurrency(n, currency);
  const flagged = t.lines
    .filter((l) => l.status !== "ON_TRACK")
    .sort((a, b) => b.used - a.used)
    .slice(0, 3);

  const over = t.lines.filter((l) => l.status === "OVER").length;
  const used = t.totals.planned > 0 ? t.totals.spent / t.totals.planned : 0;
  const note =
    t.status === "ON_TRACK"
      ? "Spending is on track for the month."
      : t.status === "OVER"
        ? `${over} ${over === 1 ? "category is" : "categories are"} above plan. Staying near this daily amount keeps the rest on track.`
        : "At this pace you'll end the month a little over plan.";
  const soft = { color: "rgba(244,243,239,0.72)" };

  return (
    <section
      className="rounded-2xl p-6 sm:p-8"
      style={{ background: "#0A2116", color: "#F4F3EF", boxShadow: CARD_SHADOW }}
      aria-label="This pay month"
    >
      <div className="grid gap-8 lg:grid-cols-[1fr_20rem]">
        <div>
          <p className="text-sm font-medium" style={soft}>
            Safe to spend a day
          </p>
          <p className="num mt-2 text-4xl leading-none font-medium tracking-tight sm:text-6xl">
            {t.flexibleSafePerDay == null ? "—" : fmt(t.flexibleSafePerDay)}
          </p>
          <p className="mt-4 max-w-md text-sm" style={soft}>
            {note}
          </p>
        </div>

        {flagged.length > 0 && (
          <ul className="self-end text-sm">
            {flagged.map((l) => (
              <li
                key={l.category}
                className="flex items-baseline justify-between gap-3 border-t py-2"
                style={{ borderColor: "rgba(244,243,239,0.14)" }}
              >
                <span className="truncate">{l.category}</span>
                <span className="num shrink-0 text-xs" style={{ color: "#C9A86A" }}>
                  {l.spent > l.limit
                    ? `${fmt(l.spent - l.limit)} over`
                    : `${fmt(l.remaining)} left`}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="mt-8">
        <PayRule dayNumber={t.dayNumber} expectedDays={t.expectedDays} used={used} />
      </div>

      <div className="mt-5 flex flex-wrap items-center justify-between gap-3 text-sm">
        <p style={soft}>
          <span className="num" style={{ color: "#F4F3EF" }}>
            {fmt(t.totals.spent)}
          </span>{" "}
          of <span className="num">{fmt(t.totals.planned)}</span> planned, {t.daysLeft} days left
        </p>
        <Link
          href="/budgets"
          className="inline-flex items-center gap-1 font-medium underline-offset-4 hover:underline"
          style={{ color: "#93C4AE" }}
        >
          Open budget <ArrowRight className="h-3.5 w-3.5" />
        </Link>
      </div>
    </section>
  );
}
