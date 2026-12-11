"use client";

import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { trpc } from "@/lib/trpc/client";
import { formatCurrency } from "@/lib/utils";
import { CARD_SHADOW, COLORS, textTone } from "./types";

const dayLabel = (iso: string) =>
  new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });

/** Plan vs what really happened, for finished months. Hidden until there is one. */
export function HistoryPanel({ currency }: { currency: string }) {
  const { data } = trpc.budgetPlans.history.useQuery();
  const [open, setOpen] = useState<string | null>(null);
  if (!data || data.months.length === 0) return null;
  const fmt = (n: number) => formatCurrency(n, currency);

  return (
    <div className="rounded-2xl bg-white p-5" style={{ boxShadow: CARD_SHADOW }}>
      <h2 className="font-serif text-lg">Past months</h2>
      <p className="text-muted-foreground mb-3 text-xs">What you planned against what you spent.</p>

      {data.repeatOver.length > 0 && (
        <div className="mb-4 rounded-xl px-4 py-3 text-sm" style={{ background: `${COLORS.amber}1f` }}>
          {data.repeatOver.map((r) => (
            <p key={r.category}>
              <strong>{r.category}</strong> went over {r.months} months in a row, by about {fmt(r.avgOverBy)} each time.
              Raise its limit or cut the habit.
            </p>
          ))}
        </div>
      )}

      <ul className="divide-y">
        {data.months.map((m) => {
          const over = m.spent > m.planned + 0.005;
          const expanded = open === m.periodStart;
          return (
            <li key={m.periodStart} className="py-2">
              <button
                className="flex w-full items-center justify-between gap-3 text-left text-sm"
                onClick={() => setOpen(expanded ? null : m.periodStart)}
              >
                <span className="font-medium">
                  {dayLabel(m.periodStart)} – {dayLabel(m.periodEnd)}
                </span>
                <span className="flex items-center gap-3">
                  <span className="num text-xs" style={{ color: over ? textTone(COLORS.red) : COLORS.green }}>
                    {fmt(m.spent)} of {fmt(m.planned)}
                  </span>
                  <ChevronDown className={`h-4 w-4 transition-transform ${expanded ? "rotate-180" : ""}`} />
                </span>
              </button>
              {expanded && (
                <div className="mt-2 space-y-1 pl-1 text-xs">
                  {m.lines.map((l) => (
                    <div key={l.category} className="flex justify-between">
                      <span>{l.category}</span>
                      <span className="num" style={{ color: l.over ? textTone(COLORS.red) : undefined }}>
                        {fmt(l.spent)} / {fmt(l.limit)}
                      </span>
                    </div>
                  ))}
                  {m.unplannedSpent > 0 && (
                    <div className="text-muted-foreground flex justify-between">
                      <span>Not in the plan</span>
                      <span className="num">{fmt(m.unplannedSpent)}</span>
                    </div>
                  )}
                  <div className="text-muted-foreground flex justify-between border-t pt-1">
                    <span>Income {fmt(m.income)}</span>
                    <span>Left over {fmt(m.saved)}</span>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
