"use client";

import { useEffect } from "react";
import { trpc } from "@/lib/trpc/client";
import { formatCurrency } from "@/lib/utils";
import { budgetAlerts } from "@/lib/budget-alerts";

const STORE = "trivio-pf-budget-alerts";

/** Raises a desktop notification when a budget line nears or passes its limit. Renders nothing. */
export function BudgetAlerts() {
  const { data } = trpc.budgetPlans.current.useQuery(undefined, { refetchInterval: 5 * 60_000, staleTime: 60_000 });
  const { data: org } = trpc.org.get.useQuery(undefined, { staleTime: 60_000 });

  useEffect(() => {
    if (!data?.active || !data.tracking || typeof window === "undefined" || !("Notification" in window)) return;
    let seen: string[] = [];
    try {
      seen = JSON.parse(window.localStorage.getItem(STORE) ?? "[]");
    } catch {
      seen = [];
    }
    const month = data.active.periodStart;
    const fmt = (n: number) => formatCurrency(n, org?.currency ?? "USD");
    const fresh = budgetAlerts(month, data.tracking.lines, new Set(seen), fmt);
    if (!fresh.length) return;
    const show = () => {
      for (const a of fresh) new Notification(a.title, { body: a.body });
      // Keep only this month's keys so the list doesn't grow forever.
      const keep = seen.filter((k) => k.startsWith(`${month}|`)).concat(fresh.map((a) => a.key));
      window.localStorage.setItem(STORE, JSON.stringify(keep));
    };
    if (Notification.permission === "granted") show();
    else if (Notification.permission === "default") void Notification.requestPermission().then((p) => p === "granted" && show());
  }, [data, org?.currency]);

  return null;
}
