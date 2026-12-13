"use client";

import { useState } from "react";
import { trpc } from "@/lib/trpc/client";
import { PageHeader } from "@/app/(app)/_components/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Loader2, Plus, Eye, EyeOff, AlertTriangle, MoreHorizontal } from "lucide-react";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { COLORS, textTone } from "@/app/(app)/budgets/_components/types";
import { usePfCategories } from "@/app/(app)/pf/transactions/_components/category-picker";
import { toast } from "sonner";
import { formatCurrency } from "@/lib/utils";

const PERIODS = ["WEEKLY", "MONTHLY", "QUARTERLY", "YEARLY"] as const;

export default function WatchlistsPage() {
  const utils = trpc.useUtils();
  const { data: orgData } = trpc.org.get.useQuery();
  const currency = orgData?.currency ?? "USD";
  const fmt = (n: number) => formatCurrency(n, currency);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ name: "", category: "", threshold: "", period: "MONTHLY" });
  const [showPaused, setShowPaused] = useState(false);

  const { data: watchlists = [], isLoading } = trpc.watchlists.list.useQuery({ includeInactive: showPaused });

  const create = trpc.watchlists.create.useMutation({
    onSuccess: () => {
      utils.watchlists.list.invalidate();
      setOpen(false);
      setForm({ name: "", category: "", threshold: "", period: "MONTHLY" });
      toast.success("Watchlist created");
    },
    onError: (e) => toast.error(e.message),
  });

  const toggle = trpc.watchlists.update.useMutation({
    onSuccess: () => { utils.watchlists.list.invalidate(); },
    onError: (e) => toast.error(e.message),
  });

  const del = trpc.watchlists.delete.useMutation({
    onSuccess: () => { utils.watchlists.list.invalidate(); toast.success("Removed from watchlist"); },
    onError: (e) => toast.error(e.message),
  });

  const breached = watchlists.filter((w) => w.isBreached);
  const categories = usePfCategories();
  // Closest to (or furthest past) their limit first.
  const ordered = [...watchlists].sort((a, b) => b.percentUsed - a.percentUsed);

  return (
    <div className="page-stack">
      <PageHeader
        title="Watchlists"
        description="Put a limit on a category and see when you go over it."
        action={
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={() => setShowPaused((v) => !v)}>
              {showPaused ? <EyeOff className="h-4 w-4 mr-1" /> : <Eye className="h-4 w-4 mr-1" />}
              {showPaused ? "Hide paused" : "Show paused"}
            </Button>
            <Button size="sm" onClick={() => setOpen(true)}>
              <Plus className="h-4 w-4 mr-1" /> Add watch
            </Button>
          </div>
        }
      />

      {breached.length > 0 && (
        <p className="flex items-center gap-3 rounded-2xl bg-[#C05151]/10 px-4 py-3 text-sm font-medium text-[#A63F3F]">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          {breached.length === 1 ? "1 watch is" : `${breached.length} watches are`} over the limit: {breached.map((w) => w.name).join(", ")}
        </p>
      )}

      {isLoading ? (
        <div className="flex justify-center py-16"><Loader2 className="animate-spin h-6 w-6 text-muted-foreground" /></div>
      ) : watchlists.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-20 gap-3 text-center">
          <Eye className="h-10 w-10 text-muted-foreground/30" />
          <p className="font-medium">No watchlists</p>
          <p className="text-sm text-muted-foreground">Monitor specific spending categories and set alert thresholds.</p>
          <Button size="sm" onClick={() => setOpen(true)}><Plus className="h-4 w-4 mr-1" /> Add watch</Button>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {ordered.map((w) => {
            const near = !w.isBreached && w.percentUsed >= 80;
            const color = w.isBreached ? COLORS.red : near ? COLORS.amber : COLORS.green;
            // Past the limit the track stands for what was spent, and the tick marks where the limit was.
            const limitAt = w.isBreached ? (w.threshold / w.spent) * 100 : 100;
            return (
              <article key={w.id} className={`bg-card shadow-card rounded-2xl p-5 ${w.isActive ? "" : "opacity-60"}`}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h2 className="font-serif text-lg leading-snug break-words">{w.name}</h2>
                    <p className="text-muted-foreground mt-0.5 text-xs">
                      {w.category}, {w.period.toLowerCase()}{!w.isActive && ", paused"}
                    </p>
                  </div>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button aria-label={`More actions for ${w.name}`} variant="ghost" size="icon" className="hit-area text-muted-foreground h-7 w-7 shrink-0">
                        <MoreHorizontal className="h-4 w-4" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onClick={() => toggle.mutate({ id: w.id, isActive: !w.isActive })}>
                        {w.isActive ? "Pause" : "Resume"}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        className="text-destructive"
                        onClick={() => {
                          if (confirm(`Stop watching "${w.name}"?`)) del.mutate({ id: w.id });
                        }}
                      >
                        Delete
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>

                <p className="mt-4 flex flex-wrap items-baseline gap-x-2">
                  <span className="num text-2xl font-medium" style={w.isBreached ? { color: textTone(COLORS.red) } : undefined}>
                    {fmt(Math.abs(w.threshold - w.spent))}
                  </span>
                  <span className="text-muted-foreground text-xs">{w.isBreached ? "over the limit" : "left"}</span>
                </p>
                <div className="relative mt-2">
                  <div className="bg-muted h-2 overflow-hidden rounded-full">
                    <div className="h-full rounded-full transition-[width]" style={{ width: `${Math.min(w.percentUsed, 100)}%`, background: color }} />
                  </div>
                  {w.isBreached && (
                    <span aria-hidden className="bg-foreground ring-card absolute -top-1 h-4 w-0.5 ring-2" style={{ left: `${limitAt}%` }} />
                  )}
                </div>
                <p className="text-muted-foreground mt-1.5 flex justify-between gap-2 text-xs">
                  <span>Spent <span className="num">{fmt(w.spent)}</span></span>
                  <span>Limit <span className="num">{fmt(w.threshold)}</span></span>
                </p>
              </article>
            );
          })}
        </div>
      )}

      {/* Create dialog */}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Add watch</DialogTitle></DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-1.5">
              <Label>Name</Label>
              <Input placeholder="e.g. Eating out" value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} />
            </div>
            <div className="space-y-1.5">
              <Label>Category</Label>
              <Input list="watch-categories" placeholder="e.g. Restaurants & Cafes" value={form.category} onChange={(e) => setForm((f) => ({ ...f, category: e.target.value }))} />
              <datalist id="watch-categories">
                {categories.map((c) => <option key={c} value={c} />)}
              </datalist>
              <p className="text-xs text-muted-foreground">Counts spending in any category whose name contains this text.</p>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label>Limit</Label>
                <Input type="number" min="0.01" step="0.01" placeholder="0.00" value={form.threshold} onChange={(e) => setForm((f) => ({ ...f, threshold: e.target.value }))} />
              </div>
              <div className="space-y-1.5">
                <Label>Period</Label>
                <Select value={form.period} onValueChange={(v) => setForm((f) => ({ ...f, period: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {PERIODS.map((p) => <SelectItem key={p} value={p}>{p.charAt(0) + p.slice(1).toLowerCase()}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button
              disabled={!form.name || !form.category || !form.threshold || create.isPending}
              onClick={() => create.mutate({ name: form.name, category: form.category, threshold: parseFloat(form.threshold), period: form.period as "WEEKLY" | "MONTHLY" | "QUARTERLY" | "YEARLY" })}
            >
              {create.isPending && <Loader2 className="animate-spin h-4 w-4 mr-1" />} Add
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
