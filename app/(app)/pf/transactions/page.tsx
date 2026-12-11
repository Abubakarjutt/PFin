"use client";

import { useState, useEffect, Suspense } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import { trpc } from "@/lib/trpc/client";
import { PageHeader } from "@/app/(app)/_components/page-header";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import {
  Loader2,
  CreditCard,
  TrendingDown,
  TrendingUp,
  RefreshCw,
  Trash2,
  Plus,
} from "lucide-react";
import { toast } from "sonner";
import { SmsReviewBanner } from "./_components/sms-review-sheet";
import { NeedsCategoryBanner } from "./_components/needs-category-banner";
import {
  RememberRuleDialog,
  type PendingCategoryChange,
} from "./_components/remember-rule-dialog";
import { ImportDialog } from "./_components/import-dialog";
import { AddTransactionDialog } from "./_components/add-transaction-dialog";
import { TransactionCard } from "./_components/transaction-card";
import { CategoryPicker, usePfCategories } from "./_components/category-picker";
import {
  PayMonthPicker,
  usePayMonths,
  type PayMonthSelection,
} from "@/app/(app)/pf/_components/pay-month-picker";
import { formatCurrency } from "@/lib/utils";

type PendingBatch = {
  batchId: string;
  items: { date: string | Date; description: string; amount: number }[];
};

function BatchAutoOpen({ onBatchReady }: { onBatchReady: (b: PendingBatch) => void }) {
  const searchParams = useSearchParams();
  const router = useRouter();
  const batchParam = searchParams.get("batch");
  const { data } = trpc.statementTransactions.pendingBatch.useQuery(
    { batchId: batchParam! },
    { enabled: !!batchParam, staleTime: Infinity }
  );
  useEffect(() => {
    if (data) {
      onBatchReady(data);
      router.replace(window.location.pathname);
    }
  }, [data, onBatchReady, router]);
  return null;
}

const CATEGORY_COLORS: Record<string, string> = {
  "Food & Dining": "bg-violet-100 text-violet-700 dark:bg-violet-900/30 dark:text-violet-300",
  Transport: "bg-sky-100 text-sky-700 dark:bg-sky-900/30 dark:text-sky-300",
  Shopping: "bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300",
  Entertainment: "bg-pink-100 text-pink-700 dark:bg-pink-900/30 dark:text-pink-300",
  "Health & Fitness":
    "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300",
  Utilities: "bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-300",
  Travel: "bg-cyan-100 text-cyan-700 dark:bg-cyan-900/30 dark:text-cyan-300",
  Housing: "bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-300",
  Education: "bg-indigo-100 text-indigo-700 dark:bg-indigo-900/30 dark:text-indigo-300",
  "Personal Care": "bg-fuchsia-100 text-fuchsia-700 dark:bg-fuchsia-900/30 dark:text-fuchsia-300",
  "Business Services": "bg-slate-100 text-slate-700 dark:bg-slate-900/30 dark:text-slate-300",
  Financial: "bg-teal-100 text-teal-700 dark:bg-teal-900/30 dark:text-teal-300",
  Income: "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-300",
  Transfer: "bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300",
  Other: "bg-gray-100 text-gray-700 dark:bg-gray-900/30 dark:text-gray-300",
};

export default function PfTransactionsPage() {
  const utils = trpc.useUtils();
  const [importOpen, setImportOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [pendingBatch, setPendingBatch] = useState<PendingBatch | null>(null);
  const payMonths = usePayMonths();
  const { period } = payMonths;
  // The selected pay month as inclusive date bounds (none = all time).
  const range = period ? { dateFrom: period.from, dateTo: period.to ?? undefined } : {};
  const [category, setCategory] = useState<string>("__all__");
  const [type, setType] = useState<string>("__all__");
  const [search, setSearch] = useState("");
  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const [needsCategoryOnly, setNeedsCategoryOnly] = useState(false);
  const [pendingChange, setPendingChange] = useState<PendingCategoryChange | null>(null);

  const { data: org } = trpc.org.get.useQuery();
  const currency = org?.currency ?? "USD";
  const fmt = (n: number) => formatCurrency(n, currency);

  // When triaging uncategorized transactions the list is all-time, so the summary
  // strip must be too — otherwise its period totals disagree with the rows shown.
  const { data: summary } = trpc.statementTransactions.summary.useQuery(needsCategoryOnly ? {} : range, {
    enabled: payMonths.ready,
  });

  const list = trpc.statementTransactions.list.useQuery(
    {
      // The needs-category count is all-time, so the filtered list is too.
      ...(needsCategoryOnly ? {} : range),
      category: category === "__all__" ? undefined : category,
      type: type === "__all__" ? undefined : (type as "DEBIT" | "CREDIT"),
      search: search || undefined,
      cursor,
      needsCategory: needsCategoryOnly ? true : undefined,
      limit: 50,
    },
    { enabled: payMonths.ready }
  );
  const data = list.data;
  const isLoading = list.isLoading || !payMonths.ready;

  const updateCategory = trpc.statementTransactions.updateCategory.useMutation({
    onSuccess: (r) => {
      utils.statementTransactions.list.invalidate();
      utils.statementTransactions.summary.invalidate();
      utils.statementTransactions.needsCategoryCount.invalidate();
      // "Always use…" may also have filled in SMS waiting for review.
      if (r.alsoUpdated > 0) {
        utils.smsImport.listItems.invalidate();
        utils.smsImport.notifications.invalidate();
      }
      if (r.alsoUpdated > 0)
        toast.success(
          `Also updated ${r.alsoUpdated} other transaction${r.alsoUpdated === 1 ? "" : "s"}`
        );
      setPendingChange(null);
    },
    onError: (e) => toast.error(e.message),
  });

  const changeCategory = (id: string, newCat: string) => {
    const txn = data?.items.find((t) => t.id === id);
    if (txn?.ruleMatchKey)
      setPendingChange({ id, category: newCat, label: txn.ruleLabel ?? txn.merchantName });
    else updateCategory.mutate({ id, category: newCat });
  };

  const deleteTransaction = trpc.statementTransactions.deleteTransaction.useMutation({
    onSuccess: () => {
      utils.statementTransactions.list.invalidate();
      utils.statementTransactions.summary.invalidate();
      utils.statementTransactions.needsCategoryCount.invalidate();
      utils.goals.list.invalidate(); // a goal contribution is taken back off
    },
    onError: (e) => toast.error(e.message),
  });

  const categories = usePfCategories();

  function handleMonthChange(m: PayMonthSelection) {
    payMonths.setSelection(m);
    setCursor(undefined);
    setSearch("");
    setCategory("__all__");
    setType("__all__");
    // The all-time needs-category view is incompatible with a period, so drop it.
    setNeedsCategoryOnly(false);
  }

  return (
    <div className="flex flex-col gap-6 p-6">
      <Suspense fallback={null}>
        <BatchAutoOpen
          onBatchReady={(b) => {
            setPendingBatch(b);
            setImportOpen(true);
          }}
        />
      </Suspense>
      <PageHeader
        title="Transactions"
        description="Import bank and credit card statements, then track and categorize your spending."
        action={
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={() => setAddOpen(true)}>
              <Plus className="mr-2 h-4 w-4" />
              Add Transaction
            </Button>
            <Button size="sm" onClick={() => setImportOpen(true)}>
              <CreditCard className="mr-2 h-4 w-4" />
              Import Statement
            </Button>
          </div>
        }
      />

      <SmsReviewBanner />

      <NeedsCategoryBanner
        active={needsCategoryOnly}
        onToggle={() => {
          setNeedsCategoryOnly((v) => !v);
          setCursor(undefined);
        }}
      />

      {/* Month picker */}
      <div className="flex items-center justify-between">
        <PayMonthPicker {...payMonths} setSelection={handleMonthChange} />
      </div>

      {/* Summary strip */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          {
            label: "Total Debits",
            value: summary ? fmt(summary.totalDebits) : "—",
            icon: TrendingDown,
            color: "text-red-500",
          },
          {
            label: "Total Credits",
            value: summary ? fmt(summary.totalCredits) : "—",
            icon: TrendingUp,
            color: "text-emerald-500",
          },
          {
            label: "Net",
            value: summary ? fmt(summary.totalCredits - summary.totalDebits) : "—",
            icon: RefreshCw,
            color: "text-foreground",
          },
          {
            label: "Count",
            value: summary?.totalCount?.toLocaleString() ?? "—",
            icon: CreditCard,
            color: "text-muted-foreground",
          },
        ].map(({ label, value, icon: Icon, color }) => (
          <div key={label} className="bg-card rounded-lg border p-4">
            <div className="flex items-center justify-between">
              <p className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
                {label}
              </p>
              <Icon className={`h-4 w-4 ${color}`} />
            </div>
            <p className={`mt-1 text-xl font-semibold ${color}`}>{value}</p>
          </div>
        ))}
      </div>

      {/* Filters */}
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        <Input
          placeholder="Search merchants..."
          className="h-8 w-full text-sm sm:w-48"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setCursor(undefined);
          }}
        />
        <Select
          value={category}
          onValueChange={(v) => {
            setCategory(v);
            setCursor(undefined);
          }}
        >
          <SelectTrigger className="h-8 w-full text-sm sm:w-44">
            <SelectValue placeholder="Category: All" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="__all__">All categories</SelectItem>
            {categories.map((c) => (
              <SelectItem key={c} value={c}>
                {c}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={type}
          onValueChange={(v) => {
            setType(v);
            setCursor(undefined);
          }}
        >
          <SelectTrigger className="h-8 w-full text-sm sm:w-36">
            <SelectValue placeholder="Type: All" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="__all__">All types</SelectItem>
            <SelectItem value="DEBIT">Debits</SelectItem>
            <SelectItem value="CREDIT">Credits</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {/* Table */}
      {isLoading ? (
        <div className="flex items-center justify-center py-12">
          <Loader2 className="text-muted-foreground h-6 w-6 animate-spin" />
        </div>
      ) : !data?.items.length ? (
        <div className="flex flex-col items-center justify-center rounded-lg border border-dashed py-16 text-center">
          <CreditCard className="text-muted-foreground mb-3 h-10 w-10" />
          {period ? (
            <>
              <p className="text-muted-foreground text-sm font-medium">
                No transactions in this month
              </p>
              <p className="text-muted-foreground mt-1 text-xs">
                Your data may be in a different year — use &laquo; to jump back
              </p>
              <Button
                size="sm"
                variant="outline"
                className="mt-4"
                onClick={() => handleMonthChange("all")}
              >
                View all transactions
              </Button>
            </>
          ) : (
            <>
              <p className="text-muted-foreground text-sm font-medium">No transactions yet</p>
              <p className="text-muted-foreground mt-1 text-xs">
                Import a bank statement, or add one manually
              </p>
              <div className="mt-4 flex gap-2">
                <Button size="sm" variant="outline" onClick={() => setAddOpen(true)}>
                  Add Transaction
                </Button>
                <Button size="sm" onClick={() => setImportOpen(true)}>
                  Import Statement
                </Button>
              </div>
            </>
          )}
        </div>
      ) : (
        <>
          {/* Desktop table */}
          <div className="hidden overflow-hidden rounded-lg border md:block">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-muted/40 border-b">
                  <th className="text-muted-foreground px-4 py-2.5 text-left text-xs font-medium tracking-wide uppercase">
                    Date
                  </th>
                  <th className="text-muted-foreground px-4 py-2.5 text-left text-xs font-medium tracking-wide uppercase">
                    Merchant
                  </th>
                  <th className="text-muted-foreground px-4 py-2.5 text-left text-xs font-medium tracking-wide uppercase">
                    Category
                  </th>
                  <th className="text-muted-foreground px-4 py-2.5 text-right text-xs font-medium tracking-wide uppercase">
                    Amount
                  </th>
                  <th className="w-10 px-4 py-2.5"></th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((txn) => (
                  <tr
                    key={txn.id}
                    className="hover:bg-muted/20 border-b transition-colors last:border-0"
                  >
                    <td className="text-muted-foreground px-4 py-3 whitespace-nowrap">
                      {new Date(txn.date).toLocaleDateString("en-US", {
                        month: "short",
                        day: "numeric",
                        year: "numeric",
                        timeZone: "UTC",
                      })}
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-medium">{txn.merchantName}</div>
                      <div className="text-muted-foreground max-w-xs truncate text-xs">
                        {txn.description}
                      </div>
                      {txn.goal && (
                        <div className="text-xs text-emerald-700">Added to goal: {txn.goal.name}</div>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <CategoryPicker
                        value={txn.category}
                        onChange={(newCat) => changeCategory(txn.id, newCat)}
                        triggerClassName={`h-6 px-2 text-xs rounded-full ${CATEGORY_COLORS[txn.category] ?? CATEGORY_COLORS["Other"]}`}
                      />
                      {txn.needsCategory && (
                        <span className="ml-1 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-900/30 dark:text-amber-300">
                          Needs category
                        </span>
                      )}
                    </td>
                    <td
                      className={`px-4 py-3 text-right font-medium tabular-nums ${txn.type === "DEBIT" ? "text-red-500" : "text-emerald-500"}`}
                    >
                      {txn.type === "DEBIT" ? "−" : "+"}
                      {fmt(Number(txn.amount))}
                    </td>
                    <td className="px-4 py-3">
                      <button aria-label="Delete transaction"
                        onClick={() => {
                          if (confirm("Delete this transaction? This cannot be undone.")) {
                            deleteTransaction.mutate({ id: txn.id });
                          }
                        }}
                        className="text-gray-300 transition-colors hover:text-red-500"
                        title="Delete transaction"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {data.nextCursor && (
              <div className="flex justify-center border-t py-3">
                <Button variant="ghost" size="sm" onClick={() => setCursor(data.nextCursor)}>
                  Load more
                </Button>
              </div>
            )}
          </div>

          {/* Mobile card list */}
          <div className="bg-card flex flex-col divide-y overflow-hidden rounded-lg border md:hidden">
            {data.items.map((txn) => (
              <TransactionCard
                key={txn.id}
                txn={{ ...txn, amount: Number(txn.amount) }}
                onCategoryChange={changeCategory}
                onDelete={(id) => deleteTransaction.mutate({ id })}
                fmt={fmt}
              />
            ))}
            {data.nextCursor && (
              <div className="flex justify-center py-3">
                <Button variant="ghost" size="sm" onClick={() => setCursor(data.nextCursor)}>
                  Load more
                </Button>
              </div>
            )}
          </div>
        </>
      )}

      <ImportDialog
        open={importOpen}
        onOpenChange={(open) => {
          setImportOpen(open);
          if (!open) setPendingBatch(null);
        }}
        pendingBatch={pendingBatch}
        currency={currency}
        onComplete={() => {
          setPendingBatch(null);
          payMonths.setSelection("all"); // show All time so imported transactions are visible
          setCursor(undefined);
          utils.statementTransactions.list.invalidate();
          utils.statementTransactions.summary.invalidate();
          utils.statementTransactions.needsCategoryCount.invalidate();
        }}
      />

      <RememberRuleDialog
        change={pendingChange}
        busy={updateCategory.isPending}
        onCancel={() => setPendingChange(null)}
        onConfirm={(remember) =>
          pendingChange &&
          updateCategory.mutate({
            id: pendingChange.id,
            category: pendingChange.category,
            remember,
          })
        }
      />

      <AddTransactionDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        onComplete={() => {
          utils.statementTransactions.list.invalidate();
          utils.statementTransactions.summary.invalidate();
          utils.statementTransactions.needsCategoryCount.invalidate();
        }}
      />
    </div>
  );
}
