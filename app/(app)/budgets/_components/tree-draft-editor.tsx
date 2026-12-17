"use client";

import { useMemo, useState } from "react";
import { Loader2, Minus, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc/client";
import { formatCurrency } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { usePfCategories } from "@/app/(app)/pf/transactions/_components/category-picker";
import { resolveTree } from "@/server/services/budget-tree";
import { CARD_SHADOW, COLORS, textTone, TIER_LABEL, type Draft, type Tier } from "./types";
import { isControl } from "./tree-view";
import { CategoryField } from "./category-field";

type G = { key: string; parentKey: string | null; name: string; percent: string; payFirst: boolean };
type L = { key: string; category: string; groupKey: string | null; percent: string; limit: string; tier: Tier; rationale: string; maxPerWeek: string };

const num = (s: string) => (Number.isFinite(parseFloat(s)) ? parseFloat(s) : 0);
const newKey = () => crypto.randomUUID();
const pct = (n: number) => `${Math.round(n * 100) / 100}%`;

const toGroups = (d: Draft): G[] =>
  d.groups.map((g) => ({ key: g.id, parentKey: g.parentId, name: g.name, percent: String(g.percent), payFirst: g.payFirst }));
const toLines = (d: Draft): L[] =>
  d.lines.map((l) => ({
    key: l.id,
    category: l.category,
    groupKey: l.groupId,
    percent: l.percent == null ? "" : String(l.percent),
    limit: String(l.limit),
    tier: l.tier,
    rationale: l.rationale ?? "",
    maxPerWeek: l.maxPerWeek == null ? "" : String(l.maxPerWeek),
  }));

const round4 = (n: number) => Math.round(n * 1e6) / 1e6; // stored to six decimals, so typed amounts come back exact
const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * A share and the amount it comes to, side by side. Typing in either one works out the other, and
 * whichever you are typing in is left exactly as typed until you leave it.
 */
function ShareFields({
  percent,
  amount,
  onPercent,
  onAmount,
  canAmount = true,
  label,
}: {
  percent: string;
  amount: number;
  onPercent: (v: string) => void;
  onAmount: (v: number) => void;
  /** False when there is nothing to take a share of yet (a zero parent). */
  canAmount?: boolean;
  label: string;
}) {
  const [typing, setTyping] = useState<{ field: "p" | "a"; text: string } | null>(null);
  return (
    <>
      <label className="relative">
        <span className="sr-only">{label}: percent</span>
        <Input
          className="pr-6 text-right"
          type="number"
          min="0"
          max="100"
          step="any"
          placeholder="0"
          value={typing?.field === "p" ? typing.text : percent}
          onFocus={() => setTyping({ field: "p", text: percent })}
          onBlur={() => setTyping(null)}
          onChange={(e) => {
            setTyping({ field: "p", text: e.target.value });
            onPercent(e.target.value);
          }}
        />
        <span className="text-muted-foreground pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-xs">%</span>
      </label>
      <label>
        <span className="sr-only">{label}: amount</span>
        <Input
          className="num text-right"
          type="number"
          min="0"
          step="any"
          placeholder="0"
          disabled={!canAmount}
          title={canAmount ? undefined : "Give what this sits in an amount first"}
          value={typing?.field === "a" ? typing.text : amount ? String(round2(amount)) : ""}
          onFocus={() => setTyping({ field: "a", text: amount ? String(round2(amount)) : "" })}
          onBlur={() => setTyping(null)}
          onChange={(e) => {
            setTyping({ field: "a", text: e.target.value });
            if (e.target.value !== "") onAmount(Math.max(0, parseFloat(e.target.value) || 0));
          }}
        />
      </label>
    </>
  );
}

/** Edits a plan split into buckets (percent of income), categories and tracked lines. */
export function TreeDraftEditor({
  draft,
  currency,
  onChanged,
}: {
  draft: Draft;
  currency: string;
  onChanged: () => void;
}) {
  const fmt = (n: number) => formatCurrency(n, currency);
  const categories = usePfCategories();
  const [groups, setGroups] = useState<G[]>(() => toGroups(draft));
  const [lines, setLines] = useState<L[]>(() => toLines(draft));
  const [income, setIncome] = useState(String(draft.expectedIncome));
  const [savings, setSavings] = useState(String(draft.savingsTarget));
  // Every main category starts closed: its total is what matters until you open it.
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const toggle = (key: string) => setOpen((o) => ({ ...o, [key]: !o[key] }));

  const save = trpc.budgetPlans.saveDraft.useMutation();
  const activate = trpc.budgetPlans.activate.useMutation();
  const discardDraft = trpc.budgetPlans.discardDraft.useMutation({ onSuccess: onChanged, onError: (e) => toast.error(e.message) });

  // The same maths the server uses, run as the user types so every amount is live.
  const resolved = useMemo(
    () =>
      resolveTree(
        num(income),
        groups.map((g) => ({ key: g.key, parentKey: g.parentKey, name: g.name.trim() || "Unnamed", percent: num(g.percent), payFirst: g.payFirst })),
        lines.map((l) => ({
          category: l.category.trim() || `(line ${l.key})`,
          groupKey: l.groupKey,
          percent: l.percent === "" ? null : num(l.percent),
          limit: num(l.limit),
          tier: l.tier,
        }))
      ),
    [income, groups, lines]
  );
  const amountOf = (key: string) => resolved.groups.find((g) => g.key === key)?.amount ?? 0;
  const limitOf = (i: number) => resolved.lines[i]?.limit ?? 0;

  // The amount a group or line is a share of: income for a main category, otherwise what it sits in.
  const baseOf = (groupKey: string | null) => (groupKey ? amountOf(groupKey) : num(income));
  const groupPercentFor = (g: G, amount: number) => {
    const base = baseOf(g.parentKey);
    return base > 0 ? String(round4(Math.min(100, (amount / base) * 100))) : g.percent;
  };
  /** What a group's contents add up to, so a gap or an overshoot can be shown and fixed. */
  const contentsOf = (key: string) =>
    resolved.groups.filter((g) => g.parentKey === key).reduce((s, g) => s + g.amount, 0) +
    lines.reduce((s, l, i) => (l.groupKey === key ? s + limitOf(i) : s), 0);
  // Typing an amount into a row resizes it, and everything inside follows (their shares stay the same).
  const fitGroupTo = (g: G, amount: number) => patchGroup(g.key, { percent: groupPercentFor(g, amount) });
  /**
   * "Shrink/Grow to fit": resize only this group. What is inside keeps its exact amounts, so their
   * percentages are worked out again against the new size. Rounded down, so they never add up to more.
   */
  const resizeGroupOnly = (g: G, amount: number) => {
    const base = baseOf(g.parentKey);
    if (base <= 0 || amount <= 0) return;
    const percent = round4(Math.min(100, (amount / base) * 100));
    const size = (base * percent) / 100; // what it really comes to after rounding
    // Everything inside that is held as a share (fixed amounts stay fixed), with the amount it must keep.
    const inside: { id: string; kind: "g" | "l"; amount: number; share: number }[] = [
      ...resolved.groups.filter((c) => c.parentKey === g.key).map((c) => ({ id: c.key, kind: "g" as const, amount: c.amount, share: 0 })),
      ...lines.flatMap((l, i) => (l.groupKey === g.key && l.percent !== "" ? [{ id: l.key, kind: "l" as const, amount: limitOf(i), share: 0 }] : [])),
    ];
    for (const x of inside) x.share = round4(Math.min(100, (x.amount / size) * 100));
    // Rounding can leave the shares a hair over 100%: take that off the largest one.
    const over = round4(inside.reduce((t, x) => t + x.share, 0) - 100);
    if (over > 0) inside.reduce((m, x) => (x.share > m.share ? x : m)).share = round4(inside.reduce((m, x) => (x.share > m.share ? x : m)).share - over);
    const shareOf = (kind: "g" | "l", id: string) => inside.find((x) => x.kind === kind && x.id === id)?.share;
    setGroups((gs) =>
      gs.map((x) => (x.key === g.key ? { ...x, percent: String(percent) } : shareOf("g", x.key) !== undefined ? { ...x, percent: String(shareOf("g", x.key)) } : x))
    );
    setLines((ls) => ls.map((l) => (shareOf("l", l.key) !== undefined ? { ...l, percent: String(shareOf("l", l.key)) } : l)));
  };

  // A spending category can be tracked in one place only, or its transactions would count twice.
  const catKey = (c: string) => c.toLowerCase().replace(/[^a-z0-9]/g, "");
  const dupes = useMemo(() => {
    const by = new Map<string, number[]>();
    lines.forEach((l, i) => {
      const k = catKey(l.category);
      if (k) by.set(k, [...(by.get(k) ?? []), i]);
    });
    return [...by.entries()].filter(([, at]) => at.length > 1);
  }, [lines]);
  const dupeKeys = new Set(dupes.map(([k]) => k));
  const isDupe = (l: L) => dupeKeys.has(catKey(l.category));
  const whereIs = (l: L) => groups.find((g) => g.key === l.groupKey)?.name || "no category";
  /** Keep the row at `keep`, dropping the others; with `addUp`, it takes on their amounts too. */
  const resolveDupe = (at: number[], keep: number, addUp: boolean) => {
    const total = at.reduce((t, i) => t + limitOf(i), 0);
    const keepKey = lines[keep].key;
    const goneKeys = new Set(at.filter((i) => i !== keep).map((i) => lines[i].key));
    setLines((ls) =>
      ls.filter((l) => !goneKeys.has(l.key)).map((l) => (addUp && l.key === keepKey ? { ...l, percent: "", limit: String(round2(total)) } : l))
    );
  };

  // Money the limits and the savings target ask for, against the income. The server refuses a plan that overshoots.
  const limitTotal = lines.reduce((t, _l, i) => t + limitOf(i), 0);
  const overBy = round2(limitTotal + num(savings) - num(income));
  // A group whose only lines have no name would be left empty once those lines are dropped on save.
  const hasContent = (key: string): boolean =>
    lines.some((l) => l.groupKey === key && l.category.trim()) || groups.some((g) => g.parentKey === key && hasContent(g.key));
  const emptyGroups = groups.filter((g) => !hasContent(g.key));

  const buckets = groups.filter((g) => !g.parentKey);
  const bucketTotal = buckets.reduce((s, g) => s + num(g.percent), 0);
  const setAside = buckets.filter((g) => g.payFirst).reduce((s, g) => s + amountOf(g.key), 0);
  const blank = lines.some((l) => !l.category.trim());

  const patchGroup = (key: string, patch: Partial<G>) => setGroups((gs) => gs.map((g) => (g.key === key ? { ...g, ...patch } : g)));
  const patchLine = (key: string, patch: Partial<L>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const removeGroup = (key: string) => {
    const gone = new Set([key, ...groups.filter((g) => g.parentKey === key).map((g) => g.key)]);
    setGroups((gs) => gs.filter((g) => !gone.has(g.key)));
    setLines((ls) => ls.filter((l) => !(l.groupKey && gone.has(l.groupKey))));
  };
  const addGroup = (parentKey: string | null) => {
    const key = newKey();
    setGroups((gs) => [...gs, { key, parentKey, name: "", percent: "", payFirst: false }]);
    // Show the new row, and the bucket it went into.
    setOpen((o) => ({ ...o, [key]: true, ...(parentKey ? { [parentKey]: true } : {}) }));
  };
  const addLine = (groupKey: string) => {
    setLines((ls) => [...ls, { key: newKey(), category: "", groupKey, percent: "", limit: "", tier: "FLEXIBLE", rationale: "", maxPerWeek: "" }]);
    setOpen((o) => ({ ...o, [groupKey]: true }));
  };
  /** What is left unassigned inside a group, or by how much its contents overshoot it, with a one-click fix. */
  const gap = (g: G) => {
    const total = amountOf(g.key);
    const contents = contentsOf(g.key);
    const diff = round2(total - contents);
    if (Math.abs(diff) < 0.5 || contents <= 0) return null; // under half a unit is just rounding
    const over = diff < 0;
    return (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs" style={over ? { color: textTone(COLORS.red) } : undefined}>
        <span className={over ? "" : "text-muted-foreground"}>
          {over
            ? `What's inside adds up to ${fmt(contents)}, which is ${fmt(-diff)} more than ${g.name || "this"} has.`
            : `${fmt(diff)} (${pct((diff / total) * 100)}) of ${g.name || "this"} isn't assigned to anything yet.`}
        </span>
        <button
          type="button"
          className="hover:bg-muted focus-visible:ring-ring rounded-md border px-2 py-0.5 font-medium outline-none focus-visible:ring-2"
          style={{ color: "inherit" }}
          onClick={() => resizeGroupOnly(g, contents)}
        >
          {over ? `Grow ${g.name || "it"} to fit` : `Shrink ${g.name || "it"} to fit`}
        </button>
      </div>
    );
  };
  const toggleButton = (key: string, name: string) => (
    <button
      type="button"
      aria-expanded={!!open[key]}
      aria-label={`${open[key] ? "Hide" : "Show"} what's inside ${name || "this category"}`}
      onClick={() => toggle(key)}
      className="border-border text-muted-foreground hover:bg-muted focus-visible:ring-ring flex h-8 w-8 shrink-0 items-center justify-center rounded-md border bg-white outline-none focus-visible:ring-2"
    >
      {open[key] ? <Minus className="h-3.5 w-3.5" aria-hidden /> : <Plus className="h-3.5 w-3.5" aria-hidden />}
    </button>
  );
  const onRowDoubleClick = (key: string) => (e: React.MouseEvent) => {
    if (!isControl(e.target)) toggle(key);
  };

  const confirm = async () => {
    try {
      await save.mutateAsync({
        id: draft.id,
        expectedIncome: num(income),
        savingsTarget: num(savings),
        groups: groups.map((g) => ({ key: g.key, parentKey: g.parentKey, name: g.name.trim(), percent: num(g.percent), payFirst: g.payFirst })),
        lines: lines
          .filter((l) => l.category.trim())
          .map((l) => ({
            category: l.category.trim(),
            limit: num(l.limit),
            tier: l.tier,
            rationale: l.rationale.trim() || null,
            maxPerWeek: l.maxPerWeek === "" ? null : Math.round(num(l.maxPerWeek)),
            groupKey: l.groupKey,
            percent: l.percent === "" ? null : num(l.percent),
          })),
      });
      await activate.mutateAsync({ id: draft.id });
      toast.success("Plan started — every transaction now counts against its category and main category");
      onChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't start the plan");
    }
  };

  const renderLine = (l: L) => {
    const i = lines.findIndex((x) => x.key === l.key);
    return (
      <div key={l.key} className="grid grid-cols-[1fr_5.5rem_7rem_auto] items-center gap-2 sm:grid-cols-[minmax(0,1.6fr)_5.5rem_7rem_9rem_4.5rem_auto]">
        <CategoryField
          value={l.category}
          options={categories}
          taken={new Set(lines.filter((x) => x.key !== l.key).map((x) => catKey(x.category)))}
          invalid={isDupe(l)}
          onChange={(c) => patchLine(l.key, { category: c })}
        />
        <ShareFields
          label={l.category || "Tracked category"}
          percent={l.percent !== "" ? l.percent : baseOf(l.groupKey) > 0 ? String(round4((limitOf(i) / baseOf(l.groupKey)) * 100)) : ""}
          amount={limitOf(i)}
          canAmount
          onPercent={(v) => patchLine(l.key, { percent: v })}
          onAmount={(a) => {
            const base = baseOf(l.groupKey);
            // Held as a share of its group, so it follows when the group changes.
            if (base > 0) patchLine(l.key, { percent: String(round4(Math.min(100, (a / base) * 100))) });
            else patchLine(l.key, { percent: "", limit: String(a) });
          }}
        />
        <div className="hidden sm:block">
          <Select value={l.tier} onValueChange={(v) => patchLine(l.key, { tier: v as Tier })}>
            <SelectTrigger aria-label="Type">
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
        </div>
        <label className="hidden sm:block" title="The most times a week you want to spend here. You'll be warned if you go over.">
          <span className="sr-only">Most purchases a week</span>
          <Input
            className="text-right"
            type="number"
            min="0"
            max="50"
            step="1"
            placeholder="×/wk"
            value={l.maxPerWeek}
            onChange={(e) => patchLine(l.key, { maxPerWeek: e.target.value })}
          />
        </label>
        <Button aria-label="Remove line" variant="ghost" size="icon" className="h-8 w-8" style={{ color: textTone(COLORS.red) }} onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}>
          <Trash2 className="h-3.5 w-3.5" />
        </Button>
        {l.rationale && <p className="text-muted-foreground col-span-full pl-1 text-xs">{l.rationale}</p>}
      </div>
    );
  };

  const renderCategory = (c: G) => (
    <div key={c.key} className="space-y-2 rounded-xl p-3" style={{ background: "rgba(228,225,216,0.35)" }}>
      <div className="flex items-center gap-2" onDoubleClick={onRowDoubleClick(c.key)} title="Double-click to show or hide what's inside">
        {toggleButton(c.key, c.name)}
        <div className="grid min-w-0 flex-1 grid-cols-[1fr_5.5rem_7rem_auto] items-center gap-2 sm:grid-cols-[minmax(0,1.6fr)_5.5rem_7rem_9rem_auto]">
          <Input aria-label="Category name" className="font-medium" placeholder="Category, e.g. Food" value={c.name} onChange={(e) => patchGroup(c.key, { name: e.target.value })} />
          <ShareFields
            label={c.name || "Subcategory"}
            percent={c.percent}
            amount={amountOf(c.key)}
            canAmount={baseOf(c.parentKey) > 0}
            onPercent={(v) => patchGroup(c.key, { percent: v })}
            onAmount={(a) => fitGroupTo(c, a)}
          />
          <span className="text-muted-foreground hidden text-xs sm:block">
            {lines.filter((l) => l.groupKey === c.key).length} tracked
          </span>
          <Button aria-label="Remove category" variant="ghost" size="icon" className="h-8 w-8" style={{ color: textTone(COLORS.red) }} onClick={() => removeGroup(c.key)}>
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>
      {open[c.key] && (
        <div className="space-y-2 pl-10">
          {lines.filter((l) => l.groupKey === c.key).map(renderLine)}
          {gap(c)}
          <Button variant="ghost" size="sm" onClick={() => addLine(c.key)}>
            <Plus className="mr-1 h-3.5 w-3.5" /> Track a spending category
          </Button>
        </div>
      )}
    </div>
  );

  const busy = save.isPending || activate.isPending;
  return (
    <div className="space-y-5">
      <div className="rounded-2xl p-5 text-sm" style={{ background: `${COLORS.amber}1F` }}>
        <p className="font-medium">Draft plan — nothing is tracked until you confirm it.</p>
        <p className="text-muted-foreground mt-1 max-w-[68ch]">
          Give every unit of income a job before the month starts. Main categories take a share of income, subcategories take a share of their main category, and the categories you track take a share of those. Main categories marked &ldquo;set aside on payday&rdquo; come off first, so the rest is what you really have to spend.
        </p>
      </div>

      <div className="bg-card rounded-2xl p-5" style={{ boxShadow: CARD_SHADOW }}>
        <div className="grid grid-cols-1 items-end gap-4 sm:grid-cols-[1fr_auto]">
          <div className="flex flex-wrap items-end gap-4">
            <label className="space-y-1.5 text-sm">
              <span className="text-muted-foreground text-xs font-medium">Income this month</span>
              <Input className="w-44" type="number" min="0" step="0.01" value={income} onChange={(e) => setIncome(e.target.value)} />
            </label>
            <label className="space-y-1.5 text-sm">
              <span className="text-muted-foreground text-xs font-medium">Savings target (kept, not spent)</span>
              <Input className="w-44" type="number" min="0" step="0.01" value={savings} onChange={(e) => setSavings(e.target.value)} />
            </label>
          </div>
          <p className="text-sm sm:text-right">
            <span className="text-muted-foreground">Limits </span>
            <strong className="num">{fmt(limitTotal)}</strong>
            <span className="text-muted-foreground"> + savings </span>
            <strong className="num">{fmt(num(savings))}</strong>
            <span className="text-muted-foreground"> of </span>
            <strong className="num">{fmt(num(income))}</strong>
            {overBy > 0.005 && (
              <span style={{ color: textTone(COLORS.red) }}> · {fmt(overBy)} over. Lower a limit or the savings target, or raise the income.</span>
            )}
            <br />
            Main categories use{" "}
            <strong style={{ color: bucketTotal > 100.0001 ? textTone(COLORS.red) : undefined }}>{pct(bucketTotal)}</strong> of income
            {bucketTotal < 99.9999 && <span className="text-muted-foreground"> · {pct(100 - bucketTotal)} unplanned</span>}
            {setAside > 0 && (
              <>
                <br />
                <span className="text-muted-foreground">Set aside on payday </span>
                <strong className="num">{fmt(setAside)}</strong>
                <span className="text-muted-foreground"> · left to spend </span>
                <strong className="num">{fmt(num(income) - setAside)}</strong>
              </>
            )}
          </p>
        </div>
      </div>

      {buckets.map((b) => {
        const cats = groups.filter((g) => g.parentKey === b.key);
        const direct = lines.filter((l) => l.groupKey === b.key);
        return (
          <div key={b.key} className="bg-card space-y-3 rounded-2xl p-5" style={{ boxShadow: CARD_SHADOW }}>
            <div className="flex items-start gap-2" onDoubleClick={onRowDoubleClick(b.key)} title="Double-click to show or hide what's inside">
              <div className="pt-0">{toggleButton(b.key, b.name)}</div>
              <div className="grid min-w-0 flex-1 grid-cols-[1fr_5.5rem_7rem_auto] items-center gap-2 sm:grid-cols-[minmax(0,1.6fr)_5.5rem_7rem_9rem_auto]">
                <Input aria-label="Main category name" className="font-serif text-base" placeholder="Main category, e.g. Living" value={b.name} onChange={(e) => patchGroup(b.key, { name: e.target.value })} />
                <ShareFields
                  label={b.name || "Main category"}
                  percent={b.percent}
                  amount={amountOf(b.key)}
                  canAmount={num(income) > 0}
                  onPercent={(v) => patchGroup(b.key, { percent: v })}
                  onAmount={(a) => fitGroupTo(b, a)}
                />
                <label className="text-muted-foreground col-span-4 flex items-center gap-1.5 text-xs sm:col-span-1">
                  <input type="checkbox" checked={b.payFirst} onChange={(e) => patchGroup(b.key, { payFirst: e.target.checked })} />
                  Set aside on payday
                </label>
                <Button aria-label="Remove main category" variant="ghost" size="icon" className="h-8 w-8" style={{ color: textTone(COLORS.red) }} onClick={() => removeGroup(b.key)}>
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
            {!open[b.key] && (cats.length > 0 || direct.length > 0) && (
              <p className="text-muted-foreground pl-10 text-xs">
                {cats.length > 0 && `${cats.length} categor${cats.length === 1 ? "y" : "ies"}`}
                {cats.length > 0 && direct.length > 0 && " · "}
                {direct.length > 0 && `${direct.length} tracked`}
                {" — press + to edit them"}
              </p>
            )}

            {open[b.key] && (
              <div className="space-y-3 pl-10">
                {cats.map(renderCategory)}
                {direct.length > 0 && <div className="space-y-2">{direct.map(renderLine)}</div>}
                {gap(b)}
                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" size="sm" onClick={() => addGroup(b.key)}>
                    <Plus className="mr-1 h-3.5 w-3.5" /> Add a subcategory
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => addLine(b.key)}>
                    <Plus className="mr-1 h-3.5 w-3.5" /> Track a spending category here
                  </Button>
                </div>
              </div>
            )}
          </div>
        );
      })}

      <p className="text-muted-foreground text-xs">
        Type a percentage or an amount in any row and the other works itself out, and everything inside it moves with it. Rename a main category or subcategory by editing its name. A tracked spending category should match the category your transactions use, so pick it from the suggestions or type one of your own categories.
      </p>

      <Button variant="outline" onClick={() => addGroup(null)}>
        <Plus className="mr-1 h-4 w-4" /> Add a main category
      </Button>

      {dupes.map(([k, at]) => (
        <div key={k} className="space-y-2 rounded-2xl border p-4 text-sm" style={{ borderColor: textTone(COLORS.red) }} role="alert">
          <p>
            <strong>{lines[at[0]].category.trim()}</strong> is tracked {at.length} times: {at.map((i) => `${whereIs(lines[i])} (${fmt(limitOf(i))})`).join(", ")}. A spending category can only be
            tracked once, or its transactions would count twice. Nothing you entered is lost until you choose.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => resolveDupe(at, at[0], true)}>
              Add them together in {whereIs(lines[at[0]])} ({fmt(at.reduce((t, i) => t + limitOf(i), 0))})
            </Button>
            {at.map((i) => (
              <Button key={lines[i].key} size="sm" variant="ghost" onClick={() => resolveDupe(at, i, false)}>
                Keep only the one in {whereIs(lines[i])} ({fmt(limitOf(i))})
              </Button>
            ))}
          </div>
        </div>
      ))}

      {(resolved.errors.length > 0 || resolved.incomplete.length > 0 || blank || emptyGroups.length > 0) && (
        <ul className="space-y-1 text-sm" aria-live="polite">
          {resolved.errors.filter((e) => !dupeKeys.has(catKey(e.match(/^"(.*)" appears twice$/)?.[1] ?? ""))).map((e) => (
            <li key={e} style={{ color: textTone(COLORS.red) }}>{e}</li>
          ))}
          {resolved.incomplete.map((e) => (
            <li key={e} className="text-muted-foreground">{e}</li>
          ))}
          {blank && <li className="text-muted-foreground">A line has no category name. It will be left out.</li>}
          {emptyGroups.map((g) => (
            <li key={g.key} style={{ color: textTone(COLORS.red) }}>
              &ldquo;{g.name.trim() || "A category"}&rdquo; has no named spending category in it. Name one, or remove it.
            </li>
          ))}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={confirm} disabled={busy || resolved.errors.length > 0 || resolved.incomplete.length > 0 || emptyGroups.length > 0 || overBy > 0.005 || buckets.length === 0}>
          {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          Confirm &amp; start tracking
        </Button>
        <Button variant="ghost" onClick={() => discardDraft.mutate({ id: draft.id })} disabled={discardDraft.isPending}>
          Discard
        </Button>
      </div>
    </div>
  );
}
