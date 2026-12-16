"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Loader2, PencilRuler, Percent, Sparkles } from "lucide-react";
import { trpc } from "@/lib/trpc/client";
import { PageHeader } from "@/app/(app)/_components/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CARD_SHADOW } from "./_components/types";
import { PlanPrompt } from "./_components/plan-prompt";
import { PlanView } from "./_components/plan-view";
import { ReviewPanel } from "./_components/review-panel";
import { HistoryPanel } from "./_components/history-panel";
import { DraftEditor } from "./_components/draft-editor";
import { TreeDraftEditor } from "./_components/tree-draft-editor";

export default function BudgetPage() {
  const utils = trpc.useUtils();
  const { data, isLoading, refetch } = trpc.budgetPlans.current.useQuery();
  const [notes, setNotes] = useState<string[]>([]);
  const [adjusting, setAdjusting] = useState(false);
  const [days, setDays] = useState("30");

  const changed = () => {
    void utils.budgetPlans.current.invalidate();
    void utils.statementTransactions.categories.invalidate();
  };
  const generate = trpc.budgetPlans.generate.useMutation({
    onSuccess: ({ notes: n }) => {
      setNotes(n);
      setAdjusting(false);
      changed();
    },
    onError: (e) => toast.error(e.message),
  });
  const blank = trpc.budgetPlans.startBlank.useMutation({ onSuccess: changed, onError: (e) => toast.error(e.message) });
  const [splitIncome, setSplitIncome] = useState("");
  const editPlan = trpc.budgetPlans.startEdit.useMutation({ onSuccess: changed, onError: (e) => toast.error(e.message) });
  const percentPlan = trpc.budgetPlans.startPercentPlan.useMutation({ onSuccess: changed, onError: (e) => toast.error(e.message) });
  const [carry, setCarry] = useState(false);
  const [newIncome, setNewIncome] = useState("");
  const rollOver = trpc.budgetPlans.rollOver.useMutation({
    onSuccess: ({ notes: n }) => {
      toast.success("Plan carried into the new month", n.length ? { description: n.join(" ") } : undefined);
      changed();
    },
    onError: (e) => toast.error(e.message),
  });
  const importLegacy = trpc.budgetPlans.importLegacy.useMutation({
    onSuccess: ({ imported }) => {
      if (imported) toast.success(`Your ${imported} earlier budget${imported === 1 ? "" : "s"} became your first plan`);
      changed();
    },
  });

  // The old per-category budgets become the first plan, once.
  const importing = useRef(false);
  useEffect(() => {
    if (data && data.legacyBudgets > 0 && !importing.current) {
      importing.current = true;
      importLegacy.mutate();
    }
  }, [data, importLegacy]);

  const currency = data?.currency ?? "USD";
  const expectedDays = Math.min(62, Math.max(7, parseInt(days) || 30));

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title="Budget"
        description="Give every unit of income a job, then track it day by day."
        action={
          data?.active && !data.draft ? (
            data.tree ? (
              <Button variant="outline" onClick={() => editPlan.mutate()} disabled={editPlan.isPending}>
                <PencilRuler className="mr-2 h-4 w-4" /> Edit plan
              </Button>
            ) : (
              <Button variant="outline" onClick={() => setAdjusting((v) => !v)}>
                <Sparkles className="mr-2 h-4 w-4" /> Adjust with AI
              </Button>
            )
          ) : undefined
        }
      />

      <div className="mx-auto w-full max-w-6xl flex-1 space-y-6 px-4 py-6 md:px-8">
        {isLoading || importLegacy.isPending ? (
          <div className="flex justify-center py-20">
            <Loader2 className="text-muted-foreground h-6 w-6 animate-spin" />
          </div>
        ) : !data ? (
          <p className="text-muted-foreground text-sm">
            Couldn&apos;t load your budget. <button className="underline" onClick={() => refetch()}>Try again</button>
          </p>
        ) : data.draft ? (
          data.draft.groups.length > 0 ? (
            <TreeDraftEditor key={data.draft.id} draft={data.draft} currency={currency} onChanged={changed} />
          ) : (
            <DraftEditor key={data.draft.id} draft={data.draft} notes={notes} currency={currency} onChanged={changed} />
          )
        ) : data.active && data.tracking ? (
          <>
            {data.needsRollover && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-300/60 bg-amber-50 px-5 py-3 text-sm">
                <span>
                  This plan was for the month you just closed. Use it again for the new month, or build a new one.
                </span>
                <span className="flex flex-wrap items-center gap-3">
                  <label className="flex items-center gap-1.5 text-xs">
                    <input type="checkbox" checked={carry} onChange={(e) => setCarry(e.target.checked)} />
                    Carry leftovers
                  </label>
                  <Input
                    className="h-8 w-32 bg-card"
                    type="number"
                    min="0"
                    placeholder={`Income (${data.active.expectedIncome})`}
                    value={newIncome}
                    onChange={(e) => setNewIncome(e.target.value)}
                  />
                  <Button
                    size="sm"
                    onClick={() => rollOver.mutate({ carry, expectedIncome: newIncome.trim() ? Number(newIncome) : undefined })}
                    disabled={rollOver.isPending}
                  >
                    Use the same plan
                  </Button>
                  {data.tree ? (
                    <Button size="sm" variant="outline" onClick={() => editPlan.mutate()} disabled={editPlan.isPending}>
                      Edit plan
                    </Button>
                  ) : (
                    <Button size="sm" variant="outline" onClick={() => setAdjusting(true)}>
                      Adjust with AI
                    </Button>
                  )}
                </span>
              </div>
            )}

            {adjusting && (
              <div className="rounded-2xl bg-card p-5" style={{ boxShadow: CARD_SHADOW }}>
                <h2 className="mb-1 font-serif text-lg">Adjust the plan</h2>
                <p className="text-muted-foreground mb-3 text-xs">
                  Describe what changed — a new income, a goal, a category to squeeze. You&apos;ll review the new draft before it replaces this plan.
                </p>
                <PlanPrompt
                  compact
                  pending={generate.isPending}
                  submitLabel="Draft an adjusted plan"
                  onSubmit={(instructions) => generate.mutate({ instructions, adjust: true, expectedDays: data.active!.expectedDays })}
                />
              </div>
            )}

            <PlanView plan={data.active} tracking={data.tracking} tree={data.tree} onEdit={() => editPlan.mutate()} currency={currency} />
            <ReviewPanel
              initial={data.review}
              currency={currency}
              hasSpending={data.tracking.totals.spent > 0}
              onDone={changed}
            />
            <HistoryPanel currency={currency} />
          </>
        ) : (
          <div className="rounded-2xl bg-card p-5 md:p-8" style={{ boxShadow: CARD_SHADOW }}>
            <h2 className="font-serif text-2xl">Plan your month</h2>
            <p className="text-muted-foreground mb-5 mt-1 max-w-xl text-sm">
              Give every unit of income a job before the month starts. Split it into main categories by percentage, then into subcategories, and every purchase is tracked against its category and its bucket. Start from 70% living, 10% growing your income, 10% investing, 5% giving and 5% learning. Investing and giving are set aside on payday. Every main category, subcategory and percentage is yours to change before you start.
            </p>
            <form
              className="flex flex-wrap items-end gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                percentPlan.mutate({ expectedIncome: Number(splitIncome), expectedDays });
              }}
            >
              <label className="space-y-1.5 text-sm">
                <span className="text-muted-foreground text-xs font-medium">Income this month</span>
                <Input className="w-40" type="number" min="1" step="0.01" required value={splitIncome} onChange={(e) => setSplitIncome(e.target.value)} />
              </label>
              <Button type="submit" disabled={percentPlan.isPending || !(Number(splitIncome) > 0)}>
                {percentPlan.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Percent className="mr-2 h-4 w-4" />}
                Split my income
              </Button>
            </form>
            <div className="mt-6 flex flex-wrap items-center gap-6 border-t pt-4 text-sm">
              <label className="flex items-center gap-2">
                <span className="text-muted-foreground text-xs">Days until next payday</span>
                <Input className="h-8 w-20" type="number" min="7" max="62" value={days} onChange={(e) => setDays(e.target.value)} />
              </label>
              <Button variant="ghost" size="sm" disabled={blank.isPending} onClick={() => blank.mutate({ expectedIncome: 0, expectedDays })}>
                <PencilRuler className="mr-2 h-4 w-4" /> Build a plain category list by hand
              </Button>
            </div>
            <details className="mt-4 border-t pt-4 text-sm">
              <summary className="text-muted-foreground cursor-pointer">Draft a simple category plan from your words instead</summary>
              <p className="text-muted-foreground mb-3 mt-2 max-w-xl text-xs">
                The AI proposes one limit per category from your past spending. It isn&apos;t split into main categories. After the plan starts, the chat can still adjust individual categories.
              </p>
              <PlanPrompt
                compact
                pending={generate.isPending}
                submitLabel="Draft a simple plan"
                onSubmit={(instructions) => generate.mutate({ instructions, expectedDays })}
              />
            </details>
          </div>
        )}
      </div>
    </div>
  );
}
