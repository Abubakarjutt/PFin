"use client";

import { formatCurrency } from "@/lib/utils";
import { CARD_SHADOW, COLORS, TIER_LABEL, textTone, type Plan, type Tracking } from "./types";

const statusColor = (s: "ON_TRACK" | "WATCH" | "OVER") =>
  s === "OVER" ? COLORS.red : s === "WATCH" ? COLORS.amber : COLORS.green;
const statusText = { ON_TRACK: "On track", WATCH: "Watch", OVER: "Over" } as const;

function Stat({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: string }) {
  return (
    <div className="rounded-2xl bg-card p-5" style={{ boxShadow: CARD_SHADOW }}>
      <p className="text-muted-foreground text-xs font-semibold tracking-wider uppercase">{label}</p>
      <p className="mt-1.5 font-serif text-2xl" style={tone ? { color: textTone(tone) } : undefined}>
        {value}
      </p>
      {sub && <p className="text-muted-foreground mt-0.5 text-xs">{sub}</p>}
    </div>
  );
}

function Bar({ used, pace, color }: { used: number; pace: number; color: string }) {
  return (
    <div className="relative h-2 w-full rounded-full" style={{ background: "rgba(228,225,216,0.6)" }}>
      <div
        className="h-full rounded-full transition-[color,background-color,border-color,box-shadow,transform,opacity,width] duration-500"
        style={{ width: `${Math.min(used, 1) * 100}%`, background: color }}
      />
      {/* where spending "should" be by today if it were spread evenly */}
      <div
        className="absolute -top-1 h-4 w-0.5 rounded"
        style={{ left: `${Math.min(pace, 1) * 100}%`, background: "rgba(15,17,23,0.55)" }}
        title="Even-pace marker"
      />
    </div>
  );
}

export function PlanView({ plan, tracking, currency }: { plan: Plan; tracking: Tracking; currency: string }) {
  const fmt = (n: number) => formatCurrency(n, currency);
  const t = tracking.totals;
  const pace = tracking.dayNumber / tracking.expectedDays;
  const headline =
    tracking.status === "OVER"
      ? "Some lines are already over their limit."
      : tracking.status === "WATCH"
        ? "At this pace you'll finish the month over plan."
        : "Spending is on track for the month.";
  const savedTone = t.saved >= t.savingsTarget ? COLORS.green : COLORS.amber;

  return (
    <div className="space-y-6">
      <div
        className="flex flex-wrap items-center justify-between gap-2 rounded-2xl px-5 py-3 text-sm"
        style={{ background: `${statusColor(tracking.status)}14`, color: textTone(statusColor(tracking.status)) }}
      >
        <span className="font-medium">{headline}</span>
        <span className="text-xs opacity-80">
          {tracking.pastEnd
            ? `Day ${tracking.expectedDays}+ — this month ran past its planned length. Close it when you're paid.`
            : `Day ${tracking.dayNumber} of ${tracking.expectedDays} · ${tracking.daysLeft} days left`}
        </span>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Spent" value={fmt(t.spent)} sub={`of ${fmt(t.planned)} planned`} />
        <Stat
          label="Safe to spend / day"
          value={tracking.flexibleSafePerDay == null ? "—" : fmt(tracking.flexibleSafePerDay)}
          sub="flexible + discretionary, rest of month"
        />
        <Stat
          label="Projected month end"
          value={fmt(t.projected)}
          sub={t.projected > t.planned ? `${fmt(t.projected - t.planned)} over plan` : "within plan"}
          tone={t.projected > t.planned * 1.05 ? COLORS.red : undefined}
        />
        <Stat
          label="Saved so far"
          value={fmt(Math.max(0, t.saved))}
          sub={`target ${fmt(t.savingsTarget)} · income so far ${fmt(t.incomeSoFar)}`}
          tone={t.savingsTarget > 0 ? savedTone : undefined}
        />
      </div>

      <div className="rounded-2xl bg-card p-5" style={{ boxShadow: CARD_SHADOW }}>
        <div className="mb-4 flex items-baseline justify-between">
          <h2 className="font-serif text-lg">Your plan</h2>
          <p className="text-muted-foreground text-xs">The dark tick shows where an even pace would be today.</p>
        </div>
        {plan.summary && <p className="text-muted-foreground mb-4 text-sm">{plan.summary}</p>}
        <div className="divide-y">
          {tracking.lines.map((l) => {
            const color = statusColor(l.status);
            return (
              <div key={l.category} className="space-y-2 py-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-medium">{l.category}</span>
                    <span className="text-muted-foreground rounded-full border px-2 py-0.5 text-xs">
                      {TIER_LABEL[l.tier]}
                    </span>
                    <span
                      className="rounded-full px-2 py-0.5 text-xs font-medium"
                      style={{ background: `${color}1A`, color: textTone(color) }}
                    >
                      {statusText[l.status]}
                    </span>
                    {l.overFrequency && (
                      <span className="rounded-full px-2 py-0.5 text-xs font-medium" style={{ background: `${COLORS.red}1A`, color: textTone(COLORS.red) }}>
                        {l.perWeek}×/week · cap {l.maxPerWeek}
                      </span>
                    )}
                  </div>
                  <p className="text-sm tabular-nums">
                    <span style={{ color: textTone(color) }}>{fmt(l.spent)}</span>
                    <span className="text-muted-foreground"> / {fmt(l.limit)}</span>
                  </p>
                </div>
                <Bar used={l.used} pace={pace} color={color} />
                <p className="text-muted-foreground text-xs">
                  {l.spent > l.limit
                    ? `${fmt(l.spent - l.limit)} over`
                    : `${fmt(l.remaining)} left`}
                  {l.tier !== "ESSENTIAL" && l.status !== "ON_TRACK" && ` · heading for ${fmt(l.projected)}`}
                  {l.safePerDay != null && l.remaining > 0 && ` · ${fmt(l.safePerDay)}/day keeps you inside`}
                  {l.count > 0 && ` · ${l.count} purchase${l.count === 1 ? "" : "s"}`}
                </p>
              </div>
            );
          })}
        </div>
      </div>

      {tracking.unplanned.length > 0 && (
        <div className="rounded-2xl bg-card p-5" style={{ boxShadow: CARD_SHADOW }}>
          <h2 className="font-serif text-lg">Spending outside the plan</h2>
          <p className="text-muted-foreground mb-3 text-xs">
            These categories have no budget line. Adjust the plan if they&apos;re here to stay.
          </p>
          <div className="divide-y text-sm">
            {tracking.unplanned.map((u) => (
              <div key={u.category} className="flex justify-between py-2">
                <span>
                  {u.category} <span className="text-muted-foreground text-xs">· {u.count}×</span>
                </span>
                <span className="tabular-nums">{fmt(u.spent)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
