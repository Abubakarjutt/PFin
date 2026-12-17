"use client";

import { useState, type ReactNode } from "react";
import { Minus, Pencil, Plus } from "lucide-react";
import { formatCurrency } from "@/lib/utils";
import { CARD_SHADOW, COLORS, textTone, type Tree, type TreeNode } from "./types";
import { Bar, statusColor, statusText } from "./plan-view";

type Fmt = (n: number) => string;
type Status = "ON_TRACK" | "WATCH" | "OVER";
const pct = (n: number) => `${Math.round(n * 10) / 10}%`;

/** Name, then Share, Allocated, Spent, Left. Narrow screens drop the last two to a line under the name. */
const COLS = "sm:grid-cols-[minmax(0,1fr)_6.5rem_8.5rem_8.5rem_8.5rem]";

/** True for clicks on the real controls inside a row, which must not toggle it. */
export const isControl = (t: EventTarget) => t instanceof HTMLElement && !!t.closest("input,select,textarea,button,label,a,[role=combobox]");

type NoteLine = { tier: string; status: Status; count: number; projected: number; remaining: number; safePerDay: number | null; overFrequency: boolean; perWeek: number; maxPerWeek: number | null };
/** What the old list said under each line: how often, where it is heading, and what a day can still take. */
function lineNote(l: NoteLine, fmt: Fmt): string | undefined {
  const parts = [
    l.count > 0 ? `${l.count} purchase${l.count === 1 ? "" : "s"}` : null,
    l.overFrequency ? `${l.perWeek} times a week (aim for ${l.maxPerWeek})` : null,
    l.tier !== "ESSENTIAL" && l.status !== "ON_TRACK" ? `heading for ${fmt(l.projected)}` : null,
    l.safePerDay != null && l.remaining > 0 ? `${fmt(l.safePerDay)}/day keeps you inside` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : undefined;
}

function Row({
  name,
  depth,
  share,
  ofIncome,
  allocated,
  spent,
  remaining,
  used,
  status,
  pace,
  expandable,
  open,
  onToggle,
  note,
  fmt,
}: {
  name: string;
  depth: 0 | 1 | 2;
  /** "70%" for a bucket, "30%" for what it is a share of, "fixed" for a fixed amount. */
  share: string;
  ofIncome: number;
  allocated: number;
  spent: number;
  remaining: number;
  used: number;
  status: Status;
  pace: number;
  expandable: boolean;
  open: boolean;
  onToggle: () => void;
  note?: ReactNode;
  fmt: Fmt;
}) {
  const color = statusColor(status);
  const left = remaining >= 0 ? fmt(remaining) : `${fmt(-remaining)} over`;
  const big = depth === 0;
  return (
    <div
      className={`py-3 ${expandable ? "cursor-pointer" : ""}`}
      title={expandable ? (open ? "Double-click to hide what's inside" : "Double-click to show what's inside") : undefined}
      onMouseDown={(e) => {
        if (e.detail > 1) e.preventDefault(); // a double-click toggles; it shouldn't also select text
      }}
      onDoubleClick={(e) => {
        if (expandable && !isControl(e.target)) onToggle();
      }}
    >
      <div className={`grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 ${COLS}`}>
        <div className="flex min-w-0 items-center gap-2" style={{ paddingLeft: depth * 20 }}>
          {expandable ? (
            <button
              type="button"
              aria-expanded={open}
              aria-label={`${open ? "Hide" : "Show"} what's inside ${name}`}
              onClick={onToggle}
              className="border-border text-muted-foreground hover:bg-muted focus-visible:ring-ring flex h-6 w-6 shrink-0 items-center justify-center rounded-md border outline-none focus-visible:ring-2"
            >
              {open ? <Minus className="h-3.5 w-3.5" aria-hidden /> : <Plus className="h-3.5 w-3.5" aria-hidden />}
            </button>
          ) : (
            <span className="h-6 w-6 shrink-0" aria-hidden />
          )}
          <span title={name} className={`truncate ${big ? "font-serif text-lg" : depth === 1 ? "font-medium" : "text-sm"}`}>{name}</span>
          {status !== "ON_TRACK" && (
            <span className="shrink-0 rounded-full px-2 py-0.5 text-xs font-medium" style={{ background: `${color}1A`, color: textTone(color) }}>
              {statusText[status]}
            </span>
          )}
        </div>
        <div className="num text-right text-sm sm:text-left">
          <span className="sm:hidden">{fmt(allocated)}</span>
          <span className="hidden sm:inline">
            {share}
            {depth > 0 && ofIncome > 0 && <span className="text-muted-foreground block whitespace-nowrap font-sans text-xs">{pct(ofIncome)} of income</span>}
          </span>
        </div>
        <div className="num hidden text-right text-sm sm:block">{fmt(allocated)}</div>
        <div className="num hidden text-right text-sm sm:block" style={{ color: textTone(color) }}>
          {fmt(spent)}
        </div>
        <div className="num hidden text-right text-sm sm:block" style={remaining < 0 ? { color: textTone(COLORS.red) } : undefined}>
          {left}
        </div>
      </div>
      <p className="text-muted-foreground mt-1 text-xs sm:hidden" style={{ paddingLeft: depth * 20 + 32 }}>
        {share} · spent {fmt(spent)} · {remaining >= 0 ? `${left} left` : left}
      </p>
      <div className="mt-2" style={{ paddingLeft: depth * 20 + 32 }}>
        <Bar used={used} pace={pace} color={color} over={status === "OVER"} />
        {note && <p className="text-muted-foreground mt-1 text-xs">{note}</p>}
      </div>
    </div>
  );
}

function Branch({
  node,
  depth,
  pace,
  income,
  fmt,
  open,
  toggle,
}: {
  node: TreeNode;
  depth: 0 | 1;
  pace: number;
  income: number;
  fmt: Fmt;
  open: Record<string, boolean>;
  toggle: (key: string) => void;
}) {
  const isOpen = !!open[node.key];
  const expandable = node.children.length > 0 || node.lines.length > 0;
  const notes = [
    node.payFirst ? "set aside on payday" : null,
    node.unassigned > 0.005 ? `${fmt(node.unassigned)} not given to a category yet` : null,
    depth === 0 ? `so far ${pct(node.actualPercent)} of income` : null,
  ].filter(Boolean);
  return (
    <>
      <Row
        name={node.name}
        depth={depth}
        share={pct(node.percent)}
        ofIncome={income > 0 ? (node.amount / income) * 100 : 0}
        allocated={node.amount}
        spent={node.spent}
        remaining={node.remaining}
        used={node.used}
        status={node.status}
        pace={pace}
        expandable={expandable}
        open={isOpen}
        onToggle={() => toggle(node.key)}
        note={notes.length ? notes.join(" · ") : undefined}
        fmt={fmt}
      />
      {isOpen && (
        <div className="divide-y border-l" style={{ marginLeft: 12 }}>
          {node.children.map((c) => (
            <div key={c.key} className="pl-1">
              <Branch node={c} depth={1} pace={pace} income={income} fmt={fmt} open={open} toggle={toggle} />
            </div>
          ))}
          {node.lines.map((l) => (
            <div key={l.category} className="pl-1">
              <Row
                name={l.category}
                depth={depth === 0 ? 1 : 2}
                share={l.percent != null ? pct(l.percent) : "fixed"}
                ofIncome={income > 0 ? (l.limit / income) * 100 : 0}
                allocated={l.limit}
                spent={l.spent}
                remaining={l.remaining}
                used={l.used}
                status={l.status}
                pace={pace}
                expandable={false}
                open={false}
                onToggle={() => {}}
                note={lineNote(l, fmt)}
                fmt={fmt}
              />
            </div>
          ))}
        </div>
      )}
    </>
  );
}

export function TreeView({
  tree,
  pace,
  income,
  currency,
  onEdit,
}: {
  onEdit?: () => void;
  tree: Tree;
  pace: number;
  income: number;
  currency: string;
}) {
  const fmt: Fmt = (n) => formatCurrency(n, currency);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const toggle = (key: string) => setOpen((o) => ({ ...o, [key]: !o[key] }));
  const keys: string[] = [];
  const collect = (n: TreeNode) => {
    if (n.children.length || n.lines.length) keys.push(n.key);
    n.children.forEach(collect);
  };
  tree.buckets.forEach(collect);
  const allOpen = keys.length > 0 && keys.every((k) => open[k]);
  const planned = tree.buckets.reduce((s, b) => s + b.amount, 0);
  const spentTotal = tree.buckets.reduce((s, b) => s + b.spent, 0);

  return (
    <section aria-label="Your plan by main category" className="bg-card rounded-2xl p-5" style={{ boxShadow: CARD_SHADOW }}>
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
        <div>
          <h2 className="font-serif text-lg">Your plan</h2>
          <p className="text-muted-foreground max-w-[60ch] text-xs">
            Each main category holds a share of your income. Press + or double-click a row to see what&apos;s inside it, with its own amount and percentage. The dark tick on a bar shows an even pace for today.
          </p>
        </div>
        <div className="flex items-center gap-4">
          {onEdit && (
            <button
              type="button"
              className="hover:bg-muted focus-visible:ring-ring flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium outline-none focus-visible:ring-2"
              onClick={onEdit}
            >
              <Pencil className="h-3.5 w-3.5" aria-hidden /> Rename or add categories
            </button>
          )}
          <button
            type="button"
            className="text-muted-foreground hover:text-foreground focus-visible:ring-ring rounded-md text-xs underline underline-offset-2 outline-none focus-visible:ring-2"
            onClick={() => setOpen(allOpen ? {} : Object.fromEntries(keys.map((k) => [k, true])))}
          >
            {allOpen ? "Collapse all" : "Expand all"}
          </button>
        </div>
      </div>

      <div className={`text-muted-foreground mt-4 hidden grid-cols-1 gap-x-3 border-b pb-2 text-xs font-medium sm:grid ${COLS}`}>
        <span className="pl-8">Category</span>
        <span>Share</span>
        <span className="text-right">Allocated</span>
        <span className="text-right">Spent</span>
        <span className="text-right">Left</span>
      </div>

      <div className="divide-y">
        {tree.buckets.map((b) => (
          <Branch key={b.key} node={b} depth={0} pace={pace} income={income} fmt={fmt} open={open} toggle={toggle} />
        ))}
      </div>

      <div className="mt-2 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 border-t pt-3 text-sm">
        <span>
          <span className="text-muted-foreground">Allocated </span>
          <span className="num font-medium">{fmt(planned)}</span>
          <span className="text-muted-foreground"> of {fmt(income)} · spent </span>
          <span className="num font-medium">{fmt(spentTotal)}</span>
        </span>
        {tree.setAside > 0 && (
          <span>
            <span className="text-muted-foreground">Set aside on payday </span>
            <span className="num font-medium" style={{ color: COLORS.green }}>{fmt(tree.setAside)}</span>
            <span className="text-muted-foreground"> · left to run the month </span>
            <span className="num font-medium">{fmt(tree.spendable)}</span>
          </span>
        )}
      </div>
      {tree.unallocatedPercent > 0.005 && (
        <p className="text-muted-foreground mt-1 text-xs">
          {pct(tree.unallocatedPercent)} of income ({fmt((income * tree.unallocatedPercent) / 100)}) isn&apos;t in any main category.
        </p>
      )}

      {tree.ungrouped.length > 0 && (
        <div className="mt-4 border-t pt-3">
          <h3 className="font-serif text-base">Other lines</h3>
          <div className="divide-y">
            {tree.ungrouped.map((l) => (
              <Row
                key={l.category}
                name={l.category}
                depth={1}
                share="fixed"
                ofIncome={income > 0 ? (l.limit / income) * 100 : 0}
                allocated={l.limit}
                spent={l.spent}
                remaining={l.remaining}
                used={l.used}
                status={l.status}
                pace={pace}
                expandable={false}
                open={false}
                onToggle={() => {}}
                note={lineNote(l, fmt)}
                fmt={fmt}
              />
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
