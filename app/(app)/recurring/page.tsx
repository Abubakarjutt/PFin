"use client";

import { useState } from "react";
import { trpc } from "@/lib/trpc/client";
import { PageHeader } from "@/app/(app)/_components/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import { Loader2, Plus, RefreshCw, CheckCircle2, AlertCircle, MoreHorizontal } from "lucide-react";
import { StatStrip } from "@/app/(app)/_components/stat-strip";
import { COLORS } from "@/app/(app)/budgets/_components/types";
import { toast } from "sonner";
import { formatCurrency, formatDay } from "@/lib/utils";

const FREQUENCIES = ["DAILY", "WEEKLY", "FORTNIGHTLY", "MONTHLY", "QUARTERLY", "YEARLY"] as const;

export default function RecurringPage() {
  const utils = trpc.useUtils();
  const { data: orgData } = trpc.org.get.useQuery();
  const currency = orgData?.currency ?? "USD";
  const fmt = (n: number) => formatCurrency(n, currency);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({
    name: "", description: "", amount: "", type: "EXPENSE",
    frequency: "MONTHLY", category: "", nextDueDate: "",
  });

  const { data: items = [], isLoading } = trpc.recurringItems.list.useQuery({ activeOnly: false });
  const { data: summary } = trpc.recurringItems.summary.useQuery();

  const create = trpc.recurringItems.create.useMutation({
    onSuccess: () => {
      utils.recurringItems.list.invalidate();
      utils.recurringItems.summary.invalidate();
      setOpen(false);
      setForm({ name: "", description: "", amount: "", type: "EXPENSE", frequency: "MONTHLY", category: "", nextDueDate: "" });
      toast.success("Recurring item created");
    },
    onError: (e) => toast.error(e.message),
  });

  const markPaid = trpc.recurringItems.markPaid.useMutation({
    onSuccess: (data) => {
      utils.recurringItems.list.invalidate();
      if (data.skippedDuplicate) {
        toast.success("Marked as paid — already in your transactions", {
          description: "A matching transaction was skipped to avoid double-counting.",
        });
      } else if (data.recorded) {
        toast.success("Marked as paid — recorded in your transactions");
      } else {
        toast.success("Marked as paid — next due date advanced");
      }
    },
    onError: (e) => toast.error(e.message),
  });

  const toggle = trpc.recurringItems.update.useMutation({
    onSuccess: () => { utils.recurringItems.list.invalidate(); },
    onError: (e) => toast.error(e.message),
  });

  const del = trpc.recurringItems.delete.useMutation({
    onSuccess: () => { utils.recurringItems.list.invalidate(); utils.recurringItems.summary.invalidate(); toast.success("Deleted"); },
    onError: (e) => toast.error(e.message),
  });

  const dueItems = items.filter((i) => i.isDue && i.isActive);
  const upcomingItems = items.filter((i) => !i.isDue && i.isActive);
  const inactiveItems = items.filter((i) => !i.isActive);

  return (
    <div className="page-stack">
      <PageHeader
        title="Recurring"
        description="Track regular income and expenses. Mark them paid to advance the due date."
        action={
          items.length > 0 ? (
            <Button size="sm" onClick={() => setOpen(true)}>
              <Plus className="h-4 w-4 mr-1" /> Add Recurring
            </Button>
          ) : undefined
        }
      />

      {summary && items.length > 0 && (
        <StatStrip
          items={[
            { label: "In each month", value: fmt(summary.monthlyIncome) },
            { label: "Out each month", value: fmt(summary.monthlyExpense) },
            {
              label: "Left each month",
              value: fmt(summary.monthlyNet),
              sub: "weekly and yearly items are averaged by month",
              tone: summary.monthlyNet >= 0 ? COLORS.green : COLORS.red,
            },
          ]}
        />
      )}

      {isLoading ? (
        <div className="flex justify-center py-16"><Loader2 className="animate-spin h-6 w-6 text-muted-foreground" /></div>
      ) : items.length === 0 ? (
        <div className="mx-auto flex max-w-md flex-col items-center gap-3 py-16 text-center">
          <RefreshCw className="h-10 w-10 text-primary/40" />
          <p className="font-serif text-lg">List what repeats, so nothing surprises you</p>
          <p className="text-sm text-muted-foreground">
            Rent, salary, subscriptions, insurance. Add each one with how often it comes, and Trivio shows what is due
            next and what your regular costs add up to each month.
          </p>
          <Button size="sm" onClick={() => setOpen(true)}><Plus className="h-4 w-4 mr-1" /> Add your first one</Button>
        </div>
      ) : (
        <div className="space-y-6">
          {dueItems.length > 0 && (
            <section>
              <h2 className="font-serif text-lg text-[#A63F3F] flex items-center gap-1.5 mb-3">
                <AlertCircle className="h-4 w-4" /> Due now ({dueItems.length})
              </h2>
              <RecurringList items={dueItems} onPaid={(id, record) => markPaid.mutate({ id, recordTransaction: record })} onToggle={(id, v) => toggle.mutate({ id, isActive: v })} onDelete={(id) => del.mutate({ id })} fmt={fmt} />
            </section>
          )}
          {upcomingItems.length > 0 && (
            <section>
              <h2 className="font-serif text-lg mb-3">Upcoming ({upcomingItems.length})</h2>
              <RecurringList items={upcomingItems} onPaid={(id, record) => markPaid.mutate({ id, recordTransaction: record })} onToggle={(id, v) => toggle.mutate({ id, isActive: v })} onDelete={(id) => del.mutate({ id })} fmt={fmt} />
            </section>
          )}
          {inactiveItems.length > 0 && (
            <section>
              <h2 className="font-serif text-lg mb-3">Paused ({inactiveItems.length})</h2>
              <RecurringList items={inactiveItems} onPaid={(id, record) => markPaid.mutate({ id, recordTransaction: record })} onToggle={(id, v) => toggle.mutate({ id, isActive: v })} onDelete={(id) => del.mutate({ id })} fmt={fmt} />
            </section>
          )}
        </div>
      )}

      {/* Create dialog */}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Add Recurring Item</DialogTitle></DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-1.5">
              <Label>Name</Label>
              <Input placeholder="e.g. Office rent" value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label>Type</Label>
                <Select value={form.type} onValueChange={(v) => setForm((f) => ({ ...f, type: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="INCOME">Income</SelectItem>
                    <SelectItem value="EXPENSE">Expense</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Amount</Label>
                <Input type="number" min="0.01" step="0.01" placeholder="0.00" value={form.amount} onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))} />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label>Frequency</Label>
                <Select value={form.frequency} onValueChange={(v) => setForm((f) => ({ ...f, frequency: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {FREQUENCIES.map((f) => <SelectItem key={f} value={f}>{f.charAt(0) + f.slice(1).toLowerCase()}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Category <span className="text-muted-foreground">(optional)</span></Label>
                <Input placeholder="e.g. Rent" value={form.category} onChange={(e) => setForm((f) => ({ ...f, category: e.target.value }))} />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>Next due date</Label>
              <Input type="date" value={form.nextDueDate} onChange={(e) => setForm((f) => ({ ...f, nextDueDate: e.target.value }))} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button
              disabled={!form.name || !form.amount || !form.nextDueDate || create.isPending}
              onClick={() => create.mutate({
                name: form.name,
                description: form.description || undefined,
                amount: parseFloat(form.amount),
                type: form.type as "INCOME" | "EXPENSE",
                frequency: form.frequency as typeof FREQUENCIES[number],
                category: form.category || undefined,
                nextDueDate: new Date(form.nextDueDate),
              })}
            >
              {create.isPending && <Loader2 className="animate-spin h-4 w-4 mr-1" />} Add
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

type RecurringItemData = {
  id: string; name: string; amount: number; type: string;
  frequency: string; category: string | null; nextDueDate: Date;
  isDue: boolean; daysUntilDue: number; isActive: boolean;
};

function RecurringList({ items, onPaid, onToggle, onDelete, fmt }: {
  items: RecurringItemData[];
  onPaid: (id: string, record: boolean) => void;
  onToggle: (id: string, active: boolean) => void;
  onDelete: (id: string) => void;
  fmt: (n: number) => string;
}) {
  return (
    <ul className="bg-card shadow-card divide-y overflow-hidden rounded-2xl">
      {items.map((item) => {
        const income = item.type === "INCOME";
        const due = item.isActive && item.isDue;
        const soon = item.isActive && !item.isDue && item.daysUntilDue <= 7;
        const when = !item.isActive ? "Paused" : due ? "Due now" : item.daysUntilDue === 1 ? "Due tomorrow" : `Due in ${item.daysUntilDue} days`;
        return (
          <li key={item.id} className="flex items-center gap-3 px-4 py-3 sm:gap-4">
            {/* The calendar stub: a bill is mostly about when. */}
            <time
              dateTime={formatDay(item.nextDueDate, { year: "numeric", month: "2-digit", day: "2-digit" })}
              className={`flex w-11 shrink-0 flex-col items-center rounded-lg py-1 ${due ? "bg-[#C05151]/10 text-[#A63F3F]" : "bg-muted text-foreground"}`}
            >
              <span className="num text-lg leading-none font-medium">{formatDay(item.nextDueDate, { day: "numeric" })}</span>
              <span className="mt-0.5 text-xs">{formatDay(item.nextDueDate, { month: "short" })}</span>
            </time>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{item.name}</p>
              <p className="text-muted-foreground text-xs">
                <span className={due ? "font-medium text-[#A63F3F]" : soon ? "font-medium text-[#7A5C14]" : ""}>{when}</span>
                {`, ${item.frequency.toLowerCase()}`}
                {item.category && <span className="hidden sm:inline">{`, ${item.category}`}</span>}
              </p>
            </div>
            <p className={`num shrink-0 text-sm font-medium ${income ? "text-[#1A6644]" : ""}`}>
              {income ? "+" : "−"}{fmt(item.amount)}
            </p>
            {item.isActive && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button aria-label={`Mark ${item.name} paid`} size="sm" variant="outline" className="hit-area h-8 shrink-0 px-2 sm:px-3">
                    <CheckCircle2 className="h-4 w-4 sm:hidden" />
                    <span className="hidden sm:inline">{income ? "Mark received" : "Mark paid"}</span>
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onClick={() => onPaid(item.id, false)}>Just move to the next date</DropdownMenuItem>
                  <DropdownMenuItem onClick={() => onPaid(item.id, true)}>Also add it to transactions</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button aria-label={`More actions for ${item.name}`} size="icon" variant="ghost" className="hit-area text-muted-foreground h-7 w-7 shrink-0">
                  <MoreHorizontal className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => onToggle(item.id, !item.isActive)}>
                  {item.isActive ? "Pause" : "Resume"}
                </DropdownMenuItem>
                <DropdownMenuItem
                  className="text-destructive"
                  onClick={() => {
                    if (confirm(`Delete "${item.name}"? This cannot be undone.`)) onDelete(item.id);
                  }}
                >
                  Delete
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </li>
        );
      })}
    </ul>
  );
}
