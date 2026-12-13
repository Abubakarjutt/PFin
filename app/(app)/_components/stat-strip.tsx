import { textTone } from "../budgets/_components/types";

export type StatItem = { label: string; value: string; sub?: string; tone?: string };

/** Totals side by side on one ruled sheet, so related figures read as one line of a ledger. */
export function StatStrip({ items }: { items: StatItem[] }) {
  return (
    <dl
      className={`bg-border shadow-card grid gap-px overflow-hidden rounded-2xl ${
        items.length === 4 ? "grid-cols-2 lg:grid-cols-4" : "grid-cols-1 sm:grid-cols-3"
      }`}
    >
      {items.map((s) => (
        <div key={s.label} className="bg-card px-5 py-4">
          <dt className="text-muted-foreground text-xs font-semibold tracking-wider uppercase">
            {s.label}
          </dt>
          <dd
            className="num mt-1.5 text-xl font-medium break-words sm:text-2xl"
            style={s.tone ? { color: textTone(s.tone) } : undefined}
          >
            {s.value}
          </dd>
          {s.sub && <dd className="text-muted-foreground mt-0.5 text-xs">{s.sub}</dd>}
        </div>
      ))}
    </dl>
  );
}
