"use client";

import { formatCurrency } from "@/lib/utils";
import { CARD_SHADOW, COLORS, TIER_LABEL, textTone, type Plan, type Tracking, type Tree } from "./types";
import { TreeView } from "./tree-view";

export const statusColor = (s: "ON_TRACK" | "WATCH" | "OVER") =>
  s === "OVER" ? COLORS.red : s === "WATCH" ? COLORS.amber : COLORS.green;
export const statusText = { ON_TRACK: "On track", WATCH: "Watch", OVER: "Over" } as const;

function Stat({
  label,
  value,
  sub,
  tone,
}: {
  label: string;
  value: string;
  sub?: string;
  tone?: string;
}) {
  return (
    <div className="px-5 py-4">
      <p className="text-muted-foreground text-xs font-semibold tracking-wider uppercase">
        {label}
      </p>
      <p
        className="num mt-1.5 text-2xl font-medium"
        style={tone ? { color: textTone(tone) } : undefined}
      >
        {value}
      </p>
      {sub && <p className="text-muted-foreground mt-0.5 text-xs">{sub}</p>}
    </div>
  );
}

export function Bar({
  used,
  pace,
  color,
  over,
}: {
  used: number;
  pace: number;
  color: string;
  over: boolean;
}) {
  // The track always spans the limit; if spending passes it, only the part beyond the limit is red.
  const total = Math.max(used, 1);
  const withinLimit = (Math.min(used, 1) / total) * 100;
  const beyond = used > 1 ? ((used - 1) / total) * 100 : 0;
  return (
    <div
      className="relative h-2 w-full rounded-full"
      style={{ background: "rgba(228,225,216,0.6)" }}
    >
      <div className="flex h-full overflow-hidden rounded-full">
        <div
          className="h-full transition-[width] duration-500"
          style={{ width: `${withinLimit}%`, background: over ? COLORS.amber : color }}
        />
        {beyond > 0 && (
          <div className="h-full" style={{ width: `${beyond}%`, background: COLORS.red }} />
        )}
      </div>
      {/* where spending "should" be by today if it were spread evenly */}
      <div
        className="absolute -top-1 h-4 w-0.5 rounded"
        style={{ left: `${(Math.min(pace, 1) / total) * 100}%`, background: "rgba(15,17,23,0.55)" }}
        title="Even-pace marker"
      />
    </div>
  );
}

export function PlanView({
  plan,
  tracking,
  tree,
  onEdit,
  currency,
}: {
  plan: Plan;
  tracking: Tracking;
  /** Present for a multi-level plan: spending rolled up through buckets and categories. */
  tree?: Tree | null;
  /** Opens the plan for editing: rename, add or remove categories. */
  onEdit?: () => void;
  currency: string;
}) {
  const fmt = (n: number) => formatCurrency(n, currency);
  const t = tracking.totals;
  const pace = tracking.dayNumber / tracking.expectedDays;
  const overCount = tracking.lines.filter((l) => l.status === "OVER").length;
  const perDay = tracking.flexibleSafePerDay == null ? null : fmt(tracking.flexibleSafePerDay);
  const headline =
    tracking.status === "OVER"
      ? `${overCount} ${overCount === 1 ? "category is" : "categories are"} above plan.${perDay ? ` ${perDay} a day keeps the rest on track.` : ""}`
      : tracking.status === "WATCH"
        ? `At this pace you'll end the month a little over plan.${perDay ? ` ${perDay} a day keeps you inside.` : ""}`
        : "Spending is on track for the month.";
  const savedTone = t.saved >= t.savingsTarget ? COLORS.green : COLORS.amber;

  return (
    <div className="space-y-6">
      <div
        className="flex flex-wrap items-center justify-between gap-2 rounded-2xl px-5 py-3 text-sm"
        style={{
          background:
            tracking.status === "ON_TRACK" ? `${COLORS.green}14` : "rgba(228,225,216,0.45)",
          color: tracking.status === "ON_TRACK" ? textTone(COLORS.green) : undefined,
        }}
      >
        <span className="font-medium">{headline}</span>
        <span className="text-xs opacity-80">
          {tracking.pastEnd
            ? `Day ${tracking.expectedDays}+ — this month ran past its planned length. Close it when you're paid.`
            : `Day ${tracking.dayNumber} of ${tracking.expectedDays} · ${tracking.daysLeft} days left`}
        </span>
      </div>

      <div
        className="bg-card grid grid-cols-1 divide-y rounded-2xl sm:grid-cols-2 sm:divide-y-0 xl:grid-cols-4 xl:divide-x"
        style={{ boxShadow: CARD_SHADOW }}
      >
        <Stat label="Spent" value={fmt(t.spent)} sub={`of ${fmt(t.planned)} planned`} />
        <Stat
          label="Safe to spend a day"
          value={tracking.flexibleSafePerDay == null ? "—" : fmt(tracking.flexibleSafePerDay)}
          sub="for non-essentials, rest of the month"
        />
        <Stat
          label="Projected month end"
          value={fmt(t.projected)}
          sub={
            t.projected > t.planned ? `${fmt(t.projected - t.planned)} over plan` : "within plan"
          }
          tone={t.projected > t.planned * 1.05 ? COLORS.red : undefined}
        />
        <Stat
          label="Saved so far"
          value={fmt(Math.max(0, t.saved))}
          sub={`target ${fmt(t.savingsTarget)} · income so far ${fmt(t.incomeSoFar)}`}
          tone={t.savingsTarget > 0 ? savedTone : undefined}
        />
      </div>

      {tree && <TreeView onEdit={onEdit} tree={tree} pace={pace} income={plan.expectedIncome} currency={currency} />}

      {!tree && (
      <div className="bg-card rounded-2xl p-5" style={{ boxShadow: CARD_SHADOW }}>
        <div className="mb-4 flex items-baseline justify-between">
          <h2 className="font-serif text-lg">Your plan</h2>
          <p className="text-muted-foreground text-xs">
            The dark tick shows where an even pace would be today.
          </p>
        </div>
        {plan.summary && (
          <p className="text-muted-foreground mb-4 max-w-[68ch] text-sm">{plan.summary}</p>
        )}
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
                      <span className="text-muted-foreground rounded-full border px-2 py-0.5 text-xs">
                        {l.perWeek} times a week (aim for {l.maxPerWeek})
                      </span>
                    )}
                  </div>
                  <p className="num text-sm">
                    <span style={{ color: textTone(color) }}>{fmt(l.spent)}</span>
                    <span className="text-muted-foreground"> / {fmt(l.limit)}</span>
                  </p>
                </div>
                <Bar used={l.used} pace={pace} color={color} over={l.status === "OVER"} />
                <p className="text-muted-foreground text-xs">
                  {l.spent > l.limit
                    ? `${fmt(l.spent - l.limit)} over`
                    : `${fmt(l.remaining)} left`}
                  {l.tier !== "ESSENTIAL" &&
                    l.status !== "ON_TRACK" &&
                    ` · heading for ${fmt(l.projected)}`}
                  {l.safePerDay != null &&
                    l.remaining > 0 &&
                    ` · ${fmt(l.safePerDay)}/day keeps you inside`}
                  {l.count > 0 && ` · ${l.count} purchase${l.count === 1 ? "" : "s"}`}
                </p>
              </div>
            );
          })}
        </div>
      </div>
      )}

      {tracking.unplanned.length > 0 && (
        <div className="bg-card rounded-2xl p-5" style={{ boxShadow: CARD_SHADOW }}>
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
                <span className="num">{fmt(u.spent)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
