"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc/client";
import { formatCurrency } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { usePfCategories } from "@/app/(app)/pf/transactions/_components/category-picker";
import { CARD_SHADOW, COLORS, textTone, TIER_LABEL, type Draft, type Tier } from "./types";
import { PlanPrompt } from "./plan-prompt";

type Row = { key: string; category: string; limit: string; tier: Tier; rationale: string; maxPerWeek: string };

const toRows = (d: Draft): Row[] =>
  d.lines.map((l) => ({
    key: l.id,
    category: l.category,
    limit: String(l.limit),
    tier: l.tier,
    rationale: l.rationale ?? "",
    maxPerWeek: l.maxPerWeek == null ? "" : String(l.maxPerWeek),
  }));

export function DraftEditor({
  draft,
  notes,
  currency,
  onChanged,
}: {
  draft: Draft;
  notes: string[];
  currency: string;
  onChanged: () => void;
}) {
  const fmt = (n: number) => formatCurrency(n, currency);
  const categories = usePfCategories();
  const [rows, setRows] = useState<Row[]>(() => toRows(draft));
  const [income, setIncome] = useState(String(draft.expectedIncome));
  const [savings, setSavings] = useState(String(draft.savingsTarget));
  const [again, setAgain] = useState(false);
  const againRef = useRef<HTMLDivElement>(null);
  // The panel opens below a long draft, off screen: bring it into view and
  // put the cursor in the instructions box.
  useEffect(() => {
    if (!again) return;
    const el = againRef.current;
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    el.querySelector("textarea")?.focus({ preventScroll: true });
  }, [again]);

  const num = (s: string) => (Number.isFinite(parseFloat(s)) ? parseFloat(s) : 0);
  const total = rows.reduce((s, r) => s + num(r.limit), 0);
  const room = num(income) - num(savings);
  const over = total - room;

  const save = trpc.budgetPlans.saveDraft.useMutation();
  const activate = trpc.budgetPlans.activate.useMutation();
  const discard = trpc.budgetPlans.discardDraft.useMutation({
    onSuccess: onChanged,
    onError: (e) => toast.error(e.message),
  });
  const regenerate = trpc.budgetPlans.generate.useMutation({
    onSuccess: ({ draft: d, notes: n }) => {
      setRows(toRows(d));
      setIncome(String(d.expectedIncome));
      setSavings(String(d.savingsTarget));
      setAgain(false);
      toast.success(n.length ? n.join(" ") : "New draft ready");
      onChanged();
    },
    onError: (e) => toast.error(e.message),
  });

  const confirm = async () => {
    try {
      await save.mutateAsync({
        id: draft.id,
        expectedIncome: num(income),
        savingsTarget: num(savings),
        lines: rows
          .filter((r) => r.category.trim() && num(r.limit) > 0)
          .map((r) => ({
            category: r.category.trim(),
            limit: num(r.limit),
            tier: r.tier,
            rationale: r.rationale.trim() || null,
            maxPerWeek: r.maxPerWeek === "" ? null : Math.round(num(r.maxPerWeek)),
          })),
      });
      await activate.mutateAsync({ id: draft.id });
      toast.success("Plan started — your spending is now tracked against it");
      onChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't start the plan");
    }
  };

  const update = (key: string, patch: Partial<Row>) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  return (
    <div className="space-y-5">
      <div className="rounded-2xl p-5 text-sm" style={{ background: `${COLORS.amber}1F` }}>
        <p className="font-medium">Draft plan — nothing is tracked until you confirm it.</p>
        {draft.summary && <p className="text-muted-foreground mt-1">{draft.summary}</p>}
        {notes.map((n) => (
          <p key={n} className="mt-2 font-medium" style={{ color: "#8A6A1F" }}>
            ⚠ {n}
          </p>
        ))}
      </div>

      <div className="rounded-2xl bg-white p-5" style={{ boxShadow: CARD_SHADOW }}>
        <div className="mb-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <label className="space-y-1.5 text-sm">
            <span className="text-muted-foreground text-xs font-medium">Income this month</span>
            <Input type="number" min="0" step="0.01" value={income} onChange={(e) => setIncome(e.target.value)} />
          </label>
          <label className="space-y-1.5 text-sm">
            <span className="text-muted-foreground text-xs font-medium">Set aside as savings</span>
            <Input type="number" min="0" step="0.01" value={savings} onChange={(e) => setSavings(e.target.value)} />
          </label>
        </div>

        <div className="text-muted-foreground mb-2 hidden grid-cols-[1.6fr_0.8fr_1fr_0.6fr_auto] gap-3 px-1 text-xs font-semibold tracking-wider uppercase sm:grid">
          <span>Category</span>
          <span>Limit</span>
          <span>Type</span>
          <span title="Most visits or purchases per week">Max/wk</span>
          <span />
        </div>
        <datalist id="plan-categories">
          {categories.map((c) => (
            <option key={c} value={c} />
          ))}
        </datalist>
        <div className="space-y-3">
          {rows.map((r) => (
            <div key={r.key} className="space-y-1">
              <div className="grid grid-cols-2 items-center gap-3 sm:grid-cols-[1.6fr_0.8fr_1fr_0.6fr_auto]">
                <Input
                  className="col-span-2 sm:col-span-1"
                  list="plan-categories"
                  value={r.category}
                  onChange={(e) => update(r.key, { category: e.target.value })}
                  placeholder="Category"
                />
                <Input type="number" min="0" step="0.01" value={r.limit} onChange={(e) => update(r.key, { limit: e.target.value })} />
                <Select value={r.tier} onValueChange={(v) => update(r.key, { tier: v as Tier })}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(Object.keys(TIER_LABEL) as Tier[]).map((t) => (
                      <SelectItem key={t} value={t}>
                        {TIER_LABEL[t]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Input type="number" min="0" step="1" placeholder="—" value={r.maxPerWeek} onChange={(e) => update(r.key, { maxPerWeek: e.target.value })} />
                <Button aria-label="Remove line" variant="ghost" size="icon" className="h-8 w-8" style={{ color: textTone(COLORS.red) }} onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))} title="Remove">
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
              {r.rationale && <p className="text-muted-foreground pl-1 text-xs">{r.rationale}</p>}
            </div>
          ))}
        </div>

        <Button
          variant="outline"
          size="sm"
          className="mt-4"
          onClick={() => setRows((rs) => [...rs, { key: crypto.randomUUID(), category: "", limit: "", tier: "FLEXIBLE", rationale: "", maxPerWeek: "" }])}
        >
          <Plus className="mr-1 h-3.5 w-3.5" /> Add category
        </Button>

        <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t pt-4 text-sm">
          <span>
            Limits <strong>{fmt(total)}</strong> + savings <strong>{fmt(num(savings))}</strong> of income <strong>{fmt(num(income))}</strong>
          </span>
          <span className="font-medium" style={{ color: over > 0.005 ? textTone(COLORS.red) : COLORS.green }}>
            {over > 0.005 ? `${fmt(over)} over your income` : `${fmt(Math.max(0, -over))} unassigned`}
          </span>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={confirm} disabled={save.isPending || activate.isPending || over > 0.005 || rows.length === 0}>
          {(save.isPending || activate.isPending) && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          Confirm &amp; start tracking
        </Button>
        <Button variant="outline" onClick={() => setAgain((v) => !v)}>
          Ask again with different instructions
        </Button>
        <Button variant="ghost" onClick={() => discard.mutate({ id: draft.id })} disabled={discard.isPending}>
          Discard
        </Button>
      </div>

      {again && (
        <div ref={againRef} className="rounded-2xl bg-white p-5" style={{ boxShadow: CARD_SHADOW }}>
          <PlanPrompt
            compact
            initial={draft.instructions}
            pending={regenerate.isPending}
            submitLabel="Replace this draft"
            onSubmit={(instructions) => regenerate.mutate({ instructions, expectedDays: draft.expectedDays })}
          />
        </div>
      )}
    </div>
  );
}
