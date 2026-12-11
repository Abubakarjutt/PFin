export interface AlertLine {
  category: string;
  limit: number;
  spent: number;
  tier: string;
}

export interface BudgetAlert {
  key: string;
  title: string;
  body: string;
}

/**
 * Alerts to raise for a month: a line reaching 80% of its limit, and a line going over.
 * `seen` holds keys already shown for this month, so each fires once.
 */
export function budgetAlerts(
  periodStart: string,
  lines: AlertLine[],
  seen: ReadonlySet<string>,
  fmt: (n: number) => string = (n) => String(Math.round(n * 100) / 100)
): BudgetAlert[] {
  const out: BudgetAlert[] = [];
  for (const l of lines) {
    if (l.limit <= 0) continue;
    const used = l.spent / l.limit;
    if (used >= 1) {
      const key = `${periodStart}|${l.category}|over`;
      if (!seen.has(key))
        out.push({
          key,
          title: `${l.category} is over budget`,
          body: `${fmt(l.spent)} spent of ${fmt(l.limit)}, ${fmt(l.spent - l.limit)} over.`,
        });
    } else if (used >= 0.8) {
      const key = `${periodStart}|${l.category}|close`;
      if (!seen.has(key))
        out.push({
          key,
          title: `${l.category} is at ${Math.round(used * 100)}% of its limit`,
          body: `${fmt(l.limit - l.spent)} left of ${fmt(l.limit)}.`,
        });
    }
  }
  return out;
}
