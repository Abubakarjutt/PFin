import { addDays } from "./pf-cycle.service";

export interface HistoryPlan {
  periodStart: string;
  expectedDays: number;
  expectedIncome: number;
  savingsTarget: number;
  lines: { category: string; limit: number }[];
}

export interface HistoryRow {
  date: string;
  type: "DEBIT" | "CREDIT";
  category: string;
  amount: number;
}

export interface MonthHistory {
  periodStart: string;
  periodEnd: string;
  planned: number;
  spent: number;
  income: number;
  /** income - spent */
  saved: number;
  savingsTarget: number;
  lines: { category: string; limit: number; spent: number; over: boolean }[];
  unplannedSpent: number;
}

export interface History {
  months: MonthHistory[];
  /** Categories over their limit in the most recent months running (2 or more). */
  repeatOver: { category: string; months: number; avgOverBy: number }[];
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Plan vs what really happened for every finished plan month. A plan's month ends the day
 * before the next plan starts (or after its expected length when nothing followed it).
 * `plans` are the finished plans, in any order.
 */
export function buildHistory(plans: HistoryPlan[], rows: HistoryRow[], newestFirst = 6): History {
  const sorted = [...plans].sort((a, b) => a.periodStart.localeCompare(b.periodStart));
  const months: MonthHistory[] = sorted.map((p, i) => {
    const next = sorted[i + 1];
    const end = next && next.periodStart > p.periodStart ? addDays(next.periodStart, -1) : addDays(p.periodStart, p.expectedDays - 1);
    const spentBy = new Map<string, number>();
    let spent = 0;
    let income = 0;
    for (const r of rows) {
      if (r.date < p.periodStart || r.date > end) continue;
      if (r.type === "CREDIT") income += r.amount;
      else {
        spent += r.amount;
        spentBy.set(norm(r.category), (spentBy.get(norm(r.category)) ?? 0) + r.amount);
      }
    }
    const lines = p.lines.map((l) => {
      const s = spentBy.get(norm(l.category)) ?? 0;
      spentBy.delete(norm(l.category));
      return { category: l.category, limit: l.limit, spent: r2(s), over: s > l.limit + 0.005 };
    });
    const unplanned = [...spentBy.values()].reduce((a, b) => a + b, 0);
    return {
      periodStart: p.periodStart,
      periodEnd: end,
      planned: r2(p.lines.reduce((s, l) => s + l.limit, 0)),
      spent: r2(spent),
      income: r2(income),
      saved: r2(income - spent),
      savingsTarget: p.savingsTarget,
      lines,
      unplannedSpent: r2(unplanned),
    };
  });
  const recent = months.slice(-newestFirst).reverse();

  // A category counts when it was over in the newest month and in each month before it, back to back.
  const repeatOver: History["repeatOver"] = [];
  const latest = recent[0];
  if (latest) {
    for (const l of latest.lines.filter((x) => x.over)) {
      let run = 0;
      let overBy = 0;
      for (const m of recent) {
        const hit = m.lines.find((x) => norm(x.category) === norm(l.category) && x.over);
        if (!hit) break;
        run += 1;
        overBy += hit.spent - hit.limit;
      }
      if (run >= 2) repeatOver.push({ category: l.category, months: run, avgOverBy: r2(overBy / run) });
    }
    repeatOver.sort((a, b) => b.months - a.months || b.avgOverBy - a.avgOverBy);
  }
  return { months: recent, repeatOver };
}
