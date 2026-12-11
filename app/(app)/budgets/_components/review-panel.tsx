"use client";

import { Loader2, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc/client";
import { formatCurrency } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { CARD_SHADOW, COLORS, textTone, type ReviewData } from "./types";

const VERDICT = {
  UNPRODUCTIVE: { label: "Cut back", color: COLORS.red },
  NEUTRAL: { label: "Fine", color: "#646978" },
  PRODUCTIVE: { label: "Worth it", color: COLORS.green },
} as const;

export function ReviewPanel({
  initial,
  currency,
  hasSpending,
  onDone,
}: {
  initial: ReviewData | null;
  currency: string;
  hasSpending: boolean;
  onDone: () => void;
}) {
  const fmt = (n: number) => formatCurrency(n, currency);
  const review = trpc.budgetPlans.review.useMutation({
    onSuccess: onDone,
    onError: (e) => toast.error(e.message),
  });
  const data = review.data ?? initial;

  return (
    <div className="rounded-2xl bg-white p-5" style={{ boxShadow: CARD_SHADOW }}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-serif text-lg">Review of your month</h2>
          <p className="text-muted-foreground text-xs">
            Your local model reads this month&apos;s spending against your plan and suggests what to change.
          </p>
        </div>
        <Button
          variant={data ? "outline" : "default"}
          disabled={review.isPending || !hasSpending}
          onClick={() => review.mutate({ refresh: !!data })}
          title={hasSpending ? undefined : "Add some spending first"}
        >
          {review.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Sparkles className="mr-2 h-4 w-4" />}
          {review.isPending ? "Reviewing…" : data ? "Review again" : "Review my month"}
        </Button>
      </div>

      {review.isPending && (
        <p className="text-muted-foreground mt-3 text-xs">This can take a minute on a local model.</p>
      )}

      {data && (
        <div className="mt-5 space-y-5">
          <div>
            <p className="font-medium">{data.headline}</p>
            <p className="text-muted-foreground mt-1 text-sm">{data.assessment}</p>
          </div>

          {data.actions.length > 0 && (
            <div className="space-y-3">
              {data.actions.map((a) => {
                const v = VERDICT[a.verdict];
                return (
                  <div key={`${a.kind}:${a.target}`} className="rounded-xl border p-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{a.target}</span>
                      <span className="text-muted-foreground text-xs">
                        {a.kind === "merchant" ? `in ${a.category}` : "category"}
                      </span>
                      <span className="rounded-full px-2 py-0.5 text-[10px] font-medium" style={{ background: `${v.color}1A`, color: textTone(v.color) }}>
                        {v.label}
                      </span>
                    </div>
                    <p className="mt-2 text-sm">{a.advice}</p>
                    <p className="text-muted-foreground mt-2 text-xs">
                      Now {a.currentPerWeek}×/week at about {fmt(a.avgTicket)} each
                      {a.targetPerWeek != null && ` → aim for ${a.targetPerWeek}×/week`}
                      {a.estimatedSaving != null && a.estimatedSaving > 0 && (
                        <span className="font-medium" style={{ color: COLORS.green }}>
                          {" "}
                          · saves about {fmt(a.estimatedSaving)} by month end
                        </span>
                      )}
                    </p>
                  </div>
                );
              })}
            </div>
          )}

          {data.wins.length > 0 && (
            <ul className="text-sm" style={{ color: COLORS.green }}>
              {data.wins.map((w) => (
                <li key={w}>✓ {w}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
