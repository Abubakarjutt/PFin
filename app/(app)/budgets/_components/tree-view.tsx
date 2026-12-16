"use client";

import { useState } from "react";
import { ChevronRight } from "lucide-react";
import { formatCurrency } from "@/lib/utils";
import { CARD_SHADOW, COLORS, textTone, type Tree, type TreeNode } from "./types";
import { Bar, statusColor, statusText } from "./plan-view";

type Fmt = (n: number) => string;
const pct = (n: number) => `${Math.round(n * 10) / 10}%`;

/** One line of a category: a transaction category, what it was given and what has gone out. */
function LineRow({ line, pace, fmt }: { line: TreeNode["lines"][number]; pace: number; fmt: Fmt }) {
  const color = statusColor(line.status);
  return (
    <div className="space-y-1.5 py-2.5 pl-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
        <span className="flex items-center gap-2">
          {line.category}
          {line.percent != null && <span className="text-muted-foreground text-xs">{pct(line.percent)}</span>}
          {line.status !== "ON_TRACK" && (
            <span className="rounded-full px-2 py-0.5 text-xs font-medium" style={{ background: `${color}1A`, color: textTone(color) }}>
              {statusText[line.status]}
            </span>
          )}
        </span>
        <span className="num text-sm">
          <span style={{ color: textTone(color) }}>{fmt(line.spent)}</span>
          <span className="text-muted-foreground"> / {fmt(line.limit)}</span>
        </span>
      </div>
      <Bar used={line.used} pace={pace} color={color} over={line.status === "OVER"} />
      {line.count > 0 && (
        <p className="text-muted-foreground text-xs">
          {line.count} purchase{line.count === 1 ? "" : "s"}
          {line.remaining >= 0 ? ` · ${fmt(line.remaining)} left` : ` · ${fmt(-line.remaining)} over`}
        </p>
      )}
    </div>
  );
}

/** A group's figures and bar. `bucket` is the big card; a category sits inside one. */
function Node({
  node,
  pace,
  fmt,
  income,
}: {
  node: TreeNode;
  pace: number;
  fmt: Fmt;
  income: number;
}) {
  const [open, setOpen] = useState(false);
  const color = statusColor(node.status);
  const bucket = node.depth === 0;
  const hasInside = node.children.length > 0 || node.lines.length > 0;
  const left = node.remaining >= 0 ? `${fmt(node.remaining)} left` : `${fmt(-node.remaining)} over`;

  return (
    <div className={bucket ? "bg-card rounded-2xl p-5" : "py-3"} style={bucket ? { boxShadow: CARD_SHADOW } : undefined}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          {hasInside ? (
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setOpen((v) => !v)}
              className="flex items-center gap-1.5 text-left focus-visible:ring-ring rounded-md outline-none focus-visible:ring-2"
            >
              <ChevronRight className={`text-muted-foreground h-4 w-4 shrink-0 transition-transform ${open ? "rotate-90" : ""}`} aria-hidden />
              <span className={bucket ? "font-serif text-lg" : "font-medium"}>{node.name}</span>
            </button>
          ) : (
            <span className={bucket ? "font-serif text-lg" : "font-medium"}>{node.name}</span>
          )}
          <p className="text-muted-foreground mt-0.5 pl-[22px] text-xs">
            {bucket ? `${pct(node.percent)} of income` : `${pct(node.percent)} of its bucket`}
            {node.payFirst && " · set aside on payday"}
            {bucket && ` · so far ${pct(node.actualPercent)}`}
          </p>
        </div>
        <p className="num text-sm">
          <span style={{ color: textTone(color) }}>{fmt(node.spent)}</span>
          <span className="text-muted-foreground"> / {fmt(node.amount)}</span>
        </p>
      </div>
      <div className="mt-2.5 space-y-1.5">
        <Bar used={node.used} pace={pace} color={color} over={node.status === "OVER"} />
        <p className="text-muted-foreground flex flex-wrap gap-x-3 text-xs">
          <span style={node.status !== "ON_TRACK" ? { color: textTone(color) } : undefined}>
            {node.status !== "ON_TRACK" ? `${statusText[node.status]} · ` : ""}
            {left}
          </span>
          {node.unassigned > 0.005 && <span>{fmt(node.unassigned)} not given to a category yet</span>}
        </p>
      </div>

      {open && hasInside && (
        <div className={`mt-3 divide-y border-t ${bucket ? "pt-1" : ""}`}>
          {node.children.map((c) => (
            <div key={c.key} className="pl-3">
              <Node node={c} pace={pace} fmt={fmt} income={income} />
            </div>
          ))}
          {node.lines.map((l) => (
            <LineRow key={l.category} line={l} pace={pace} fmt={fmt} />
          ))}
        </div>
      )}
    </div>
  );
}

export function TreeView({
  tree,
  pace,
  income,
  currency,
}: {
  tree: Tree;
  pace: number;
  income: number;
  currency: string;
}) {
  const fmt: Fmt = (n) => formatCurrency(n, currency);
  return (
    <section aria-label="Your plan by bucket" className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h2 className="font-serif text-lg">Your plan</h2>
          <p className="text-muted-foreground text-xs">
            Income goes into buckets, buckets into categories. Every purchase counts against its category and the bucket above it. The dark tick shows an even pace.
          </p>
        </div>
        {tree.setAside > 0 && (
          <p className="text-sm">
            <span className="text-muted-foreground">Set aside on payday </span>
            <span className="num font-medium" style={{ color: COLORS.green }}>{fmt(tree.setAside)}</span>
            <span className="text-muted-foreground"> · left to run the month </span>
            <span className="num font-medium">{fmt(tree.spendable)}</span>
          </p>
        )}
      </div>
      {tree.buckets.map((b) => (
        <Node key={b.key} node={b} pace={pace} fmt={fmt} income={income} />
      ))}
      {tree.unallocatedPercent > 0.005 && (
        <p className="text-muted-foreground text-xs">
          {pct(tree.unallocatedPercent)} of income ({fmt((income * tree.unallocatedPercent) / 100)}) isn&apos;t in any bucket.
        </p>
      )}
      {tree.ungrouped.length > 0 && (
        <div className="bg-card rounded-2xl p-5" style={{ boxShadow: CARD_SHADOW }}>
          <h3 className="font-serif text-base">Other lines</h3>
          <div className="divide-y">
            {tree.ungrouped.map((l) => (
              <LineRow key={l.category} line={{ ...l, groupKey: null, percent: null }} pace={pace} fmt={fmt} />
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
