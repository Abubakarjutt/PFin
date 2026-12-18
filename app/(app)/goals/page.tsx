"use client";

import { useState } from "react";
import { trpc } from "@/lib/trpc/client";
import { PageHeader } from "@/app/(app)/_components/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Loader2, Plus, Target, MoreHorizontal } from "lucide-react";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { StatStrip } from "@/app/(app)/_components/stat-strip";
import { toast } from "sonner";
import { formatCurrency, formatDay } from "@/lib/utils";

/** What to set aside each month to reach the goal by its date. */
function paceNote(
  g: { targetAmount: number; currentAmount: number; targetDate: Date | string | null },
  fmt: (n: number) => string
): string {
  const left = g.targetAmount - g.currentAmount;
  if (left <= 0) return "Target reached. Mark it complete when you're done.";
  if (!g.targetDate) return `${fmt(left)} to go`;
  const days = (new Date(g.targetDate).getTime() - Date.now()) / 86_400_000;
  if (days <= 0) return `${fmt(left)} to go, and the date has passed`;
  const months = Math.max(1, Math.round(days / 30.44));
  return months === 1
    ? `${fmt(left)} to go within a month`
    : `${fmt(Math.ceil((left / months) * 100) / 100)} a month gets you there`;
}

export default function GoalsPage() {
  const utils = trpc.useUtils();
  const { data: orgData } = trpc.org.get.useQuery();
  const currency = orgData?.currency ?? "USD";
  const fmt = (n: number) => formatCurrency(n, currency);
  const [open, setOpen] = useState(false);
  const [contributeOpen, setContributeOpen] = useState<string | null>(null);
  const [contributeAmount, setContributeAmount] = useState("");
  const [statusFilter, setStatusFilter] = useState<"ALL" | "ACTIVE" | "COMPLETED" | "CANCELLED">("ALL");
  const [form, setForm] = useState({ name: "", description: "", targetAmount: "", currentAmount: "", targetDate: "" });

  const { data: goals = [], isLoading } = trpc.goals.list.useQuery({ status: statusFilter });

  const create = trpc.goals.create.useMutation({
    onSuccess: () => { utils.goals.list.invalidate(); setOpen(false); setForm({ name: "", description: "", targetAmount: "", currentAmount: "", targetDate: "" }); toast.success("Goal created"); },
    onError: (e) => toast.error(e.message),
  });

  const contribute = trpc.goals.contribute.useMutation({
    onSuccess: () => {
      utils.goals.list.invalidate();
      // The contribution is now also a real PF transaction.
      utils.statementTransactions.list.invalidate();
      utils.statementTransactions.summary.invalidate();
      setContributeOpen(null);
      setContributeAmount("");
      toast.success("Contribution added to your transactions");
    },
    onError: (e) => toast.error(e.message),
  });

  const updateStatus = trpc.goals.update.useMutation({
    onSuccess: () => { utils.goals.list.invalidate(); toast.success("Goal updated"); },
    onError: (e) => toast.error(e.message),
  });

  const del = trpc.goals.delete.useMutation({
    onSuccess: () => { utils.goals.list.invalidate(); toast.success("Goal deleted"); },
    onError: (e) => toast.error(e.message),
  });

  const totalTarget = goals.filter((g) => g.status === "ACTIVE").reduce((s, g) => s + g.targetAmount, 0);
  const totalSaved = goals.filter((g) => g.status === "ACTIVE").reduce((s, g) => s + g.currentAmount, 0);
  // Per goal: money saved beyond one goal's target can't pay down another's.
  const stillNeeded = goals
    .filter((g) => g.status === "ACTIVE")
    .reduce((s, g) => s + Math.max(0, g.targetAmount - g.currentAmount), 0);

  return (
    <div className="page-stack">
      <PageHeader
        title="Goals"
        description="Set financial targets and track your progress."
        action={
          goals.length > 0 ? (
            <Button size="sm" onClick={() => setOpen(true)}>
              <Plus className="h-4 w-4 mr-1" /> New Goal
            </Button>
          ) : undefined
        }
      />

      {goals.some((g) => g.status === "ACTIVE") && (
        <StatStrip
          items={[
            { label: "Total saved", value: fmt(totalSaved), sub: "across active goals" },
            { label: "Total target", value: fmt(totalTarget) },
            { label: "Still needed", value: fmt(stillNeeded) },
          ]}
        />
      )}

      {/* Filter */}
      <div className="flex flex-wrap gap-2">
        {(["ALL", "ACTIVE", "COMPLETED", "CANCELLED"] as const).map((s) => (
          <Button key={s} size="sm" variant={statusFilter === s ? "default" : "outline"} onClick={() => setStatusFilter(s)}>
            {s.charAt(0) + s.slice(1).toLowerCase()}
          </Button>
        ))}
      </div>

      {/* Cards */}
      {isLoading ? (
        <div className="flex justify-center py-16"><Loader2 className="animate-spin h-6 w-6 text-muted-foreground" /></div>
      ) : goals.length === 0 ? (
        <div className="mx-auto flex max-w-md flex-col items-center gap-3 py-16 text-center">
          <Target className="h-10 w-10 text-primary/40" />
          <p className="font-serif text-lg">Give your savings a target</p>
          <p className="text-sm text-muted-foreground">
            A goal is an amount and a date, like an emergency fund of 3,000 by next June. Trivio shows how much to set
            aside each month and counts every contribution you make.
          </p>
          <Button size="sm" onClick={() => setOpen(true)}><Plus className="h-4 w-4 mr-1" /> Set your first goal</Button>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {goals.map((g) => (
            <article key={g.id} className="bg-card shadow-card flex flex-col rounded-2xl p-5">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h2 className="font-serif text-lg leading-snug break-words">{g.name}</h2>
                  <p className="text-muted-foreground mt-0.5 text-xs">
                    {g.targetDate ? `By ${formatDay(g.targetDate)}` : "No target date"}
                    {g.status !== "ACTIVE" && `, ${g.status.toLowerCase()}`}
                  </p>
                </div>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button aria-label={`More actions for ${g.name}`} size="icon" variant="ghost" className="hit-area text-muted-foreground h-7 w-7 shrink-0">
                      <MoreHorizontal className="h-4 w-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    {g.status === "ACTIVE" && (
                      <>
                        <DropdownMenuItem onClick={() => updateStatus.mutate({ id: g.id, status: "COMPLETED" })}>
                          Mark complete
                        </DropdownMenuItem>
                        <DropdownMenuItem onClick={() => updateStatus.mutate({ id: g.id, status: "CANCELLED" })}>
                          Cancel goal
                        </DropdownMenuItem>
                      </>
                    )}
                    <DropdownMenuItem
                      className="text-destructive"
                      onClick={() => {
                        if (confirm(`Delete "${g.name}"? This cannot be undone.`)) del.mutate({ id: g.id });
                      }}
                    >
                      Delete goal
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
              {g.description && <p className="text-muted-foreground mt-2 text-sm">{g.description}</p>}

              <p className="mt-4 flex flex-wrap items-baseline gap-x-2">
                <span className="num text-2xl font-medium">{fmt(g.currentAmount)}</span>
                <span className="text-muted-foreground text-xs">of <span className="num">{fmt(g.targetAmount)}</span></span>
                <span className="num text-muted-foreground ml-auto text-xs">{g.progress}%</span>
              </p>
              <div
                role="progressbar"
                aria-label={`${g.name} progress`}
                aria-valuenow={g.progress}
                aria-valuemin={0}
                aria-valuemax={100}
                className="bg-muted mt-2 h-2 overflow-hidden rounded-full"
              >
                <div
                  className="h-full rounded-full transition-[width] duration-500"
                  style={{ width: `${g.progress}%`, background: g.status === "ACTIVE" ? "#1A6644" : "#93C4AE" }}
                />
              </div>

              {g.status === "ACTIVE" && (
                <div className="mt-auto pt-3">
                  <p className="text-muted-foreground mb-3 text-xs">{paceNote(g, fmt)}</p>
                  {g.currentAmount >= g.targetAmount ? (
                    <Button size="sm" className="w-full" onClick={() => updateStatus.mutate({ id: g.id, status: "COMPLETED" })}>
                      Mark complete
                    </Button>
                  ) : (
                    <Button size="sm" variant="outline" className="w-full" onClick={() => { setContributeOpen(g.id); setContributeAmount(""); }}>
                      Add funds
                    </Button>
                  )}
                </div>
              )}
            </article>
          ))}
        </div>
      )}

      {/* Create dialog */}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>New Goal</DialogTitle></DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-1.5">
              <Label>Goal name</Label>
              <Input placeholder="e.g. Emergency fund" value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} />
            </div>
            <div className="space-y-1.5">
              <Label>Description <span className="text-muted-foreground">(optional)</span></Label>
              <Input placeholder="What is this goal for?" value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label>Target amount</Label>
                <Input type="number" min="0" step="0.01" placeholder="0.00" value={form.targetAmount} onChange={(e) => setForm((f) => ({ ...f, targetAmount: e.target.value }))} />
              </div>
              <div className="space-y-1.5">
                <Label>Already saved <span className="text-muted-foreground">(optional)</span></Label>
                <Input type="number" min="0" step="0.01" placeholder="0.00" value={form.currentAmount} onChange={(e) => setForm((f) => ({ ...f, currentAmount: e.target.value }))} />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>Target date <span className="text-muted-foreground">(optional)</span></Label>
              <Input type="date" value={form.targetDate} onChange={(e) => setForm((f) => ({ ...f, targetDate: e.target.value }))} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button
              disabled={!form.name || !form.targetAmount || create.isPending}
              onClick={() =>
                create.mutate({
                  name: form.name,
                  description: form.description || undefined,
                  targetAmount: parseFloat(form.targetAmount),
                  currentAmount: parseFloat(form.currentAmount || "0"),
                  targetDate: form.targetDate ? new Date(form.targetDate) : undefined,
                })
              }
            >
              {create.isPending && <Loader2 className="animate-spin h-4 w-4 mr-1" />} Create
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Contribute dialog */}
      <Dialog open={!!contributeOpen} onOpenChange={() => setContributeOpen(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Add funds to goal</DialogTitle></DialogHeader>
          <div className="py-2 space-y-1.5">
            <Label>Amount to add</Label>
            <Input type="number" min="0.01" step="0.01" placeholder="0.00" value={contributeAmount} onChange={(e) => setContributeAmount(e.target.value)} autoFocus />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setContributeOpen(null)}>Cancel</Button>
            <Button
              disabled={!contributeAmount || parseFloat(contributeAmount) <= 0 || contribute.isPending}
              onClick={() => contributeOpen && contribute.mutate({ id: contributeOpen, amount: parseFloat(contributeAmount) })}
            >
              {contribute.isPending && <Loader2 className="animate-spin h-4 w-4 mr-1" />} Add funds
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
