"use client";

import { useState, useRef, useEffect } from "react";
import { Check, ChevronDown, Search, X } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
// Pure category data lives in @/lib/categories (no server/Prisma); import it
// directly so this client component doesn't pull in a server module.
import { CATEGORY_DEFINITIONS } from "@/lib/categories";
import { trpc } from "@/lib/trpc/client";

const BUILT_IN = CATEGORY_DEFINITIONS.map((c) => c.name);

/** Every category a transaction can have: the user's own (from their budgets) first, then built-in. */
export function usePfCategories(): string[] {
  const { data } = trpc.statementTransactions.categories.useQuery(undefined, {
    staleTime: 60_000,
  });
  return data ? [...data.own, ...data.builtIn] : BUILT_IN;
}

const DOT_COLOR: Record<string, string> = {
  "Food & Dining":     "bg-violet-400",
  "Transport":         "bg-sky-400",
  "Shopping":          "bg-amber-400",
  "Entertainment":     "bg-pink-400",
  "Health & Fitness":  "bg-emerald-400",
  "Utilities":         "bg-yellow-400",
  "Travel":            "bg-cyan-400",
  "Housing":           "bg-orange-400",
  "Education":         "bg-indigo-400",
  "Personal Care":     "bg-fuchsia-400",
  "Business Services": "bg-slate-400",
  "Financial":         "bg-teal-400",
  "Income":            "bg-green-400",
  "Transfer":          "bg-blue-400",
  "Other":             "bg-gray-400",
};

const ACCENT_HOVER: Record<string, string> = {
  "Food & Dining":     "hover:border-l-violet-400",
  "Transport":         "hover:border-l-sky-400",
  "Shopping":          "hover:border-l-amber-400",
  "Entertainment":     "hover:border-l-pink-400",
  "Health & Fitness":  "hover:border-l-emerald-400",
  "Utilities":         "hover:border-l-yellow-400",
  "Travel":            "hover:border-l-cyan-400",
  "Housing":           "hover:border-l-orange-400",
  "Education":         "hover:border-l-indigo-400",
  "Personal Care":     "hover:border-l-fuchsia-400",
  "Business Services": "hover:border-l-slate-400",
  "Financial":         "hover:border-l-teal-400",
  "Income":            "hover:border-l-green-400",
  "Transfer":          "hover:border-l-blue-400",
  "Other":             "hover:border-l-gray-400",
};

const ACCENT_ACTIVE: Record<string, string> = {
  "Food & Dining":     "border-l-violet-400",
  "Transport":         "border-l-sky-400",
  "Shopping":          "border-l-amber-400",
  "Entertainment":     "border-l-pink-400",
  "Health & Fitness":  "border-l-emerald-400",
  "Utilities":         "border-l-yellow-400",
  "Travel":            "border-l-cyan-400",
  "Housing":           "border-l-orange-400",
  "Education":         "border-l-indigo-400",
  "Personal Care":     "border-l-fuchsia-400",
  "Business Services": "border-l-slate-400",
  "Financial":         "border-l-teal-400",
  "Income":            "border-l-green-400",
  "Transfer":          "border-l-blue-400",
  "Other":             "border-l-gray-400",
};

interface Props {
  value: string;
  onChange: (category: string) => void;
  triggerClassName?: string;
}

export function CategoryPicker({ value, onChange, triggerClassName }: Props) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const CATEGORIES = usePfCategories();

  const filtered = search.trim()
    ? CATEGORIES.filter((c) => c.toLowerCase().includes(search.toLowerCase()))
    : CATEGORIES;

  useEffect(() => {
    if (open) {
      setSearch("");
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [open]);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button className={cn("flex items-center gap-0.5", triggerClassName)}>
          {value}
          <ChevronDown className={cn("h-3 w-3 opacity-50 shrink-0 transition-transform duration-200", open && "rotate-180")} />
        </button>
      </PopoverTrigger>

      <PopoverContent className="w-56 p-0 shadow-xl border-border/50 rounded-xl overflow-hidden">
        {/* Header */}
        <div className="px-3 pt-3 pb-2">
          <p className="text-xs font-semibold uppercase tracking-widest text-muted-foreground mb-2">Category</p>
          {/* Search bar */}
          <div className={cn(
            "flex items-center gap-2 rounded-full px-3 py-2 transition-[color,background-color,border-color,box-shadow,transform,opacity,width] duration-150",
            "bg-muted border border-border/40",
            "focus-within:bg-background focus-within:border-border/80"
          )}>
            <Search className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
            <input
              ref={inputRef}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search…"
              className="flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground min-w-0"
            />
            {search && (
              <button aria-label="Clear search"
                onClick={() => { setSearch(""); inputRef.current?.focus(); }}
                className="text-muted-foreground hover:text-foreground transition-colors shrink-0"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
        </div>

        {/* Divider + count */}
        <div className="flex items-center gap-2 px-3 pb-1.5">
          <div className="flex-1 h-px bg-border/40" />
          <span className="text-xs text-muted-foreground tabular-nums shrink-0">
            {filtered.length} of {CATEGORIES.length}
          </span>
        </div>

        {/* Category list */}
        <div className="max-h-52 overflow-y-auto pb-1.5 px-1.5">
          {filtered.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-6 gap-1.5">
              <Search className="h-5 w-5 text-muted-foreground/20" />
              <p className="text-xs text-muted-foreground">No match for &ldquo;{search}&rdquo;</p>
            </div>
          ) : (
            filtered.map((c) => {
              const isSelected = value === c;
              return (
                <button
                  key={c}
                  onClick={() => { onChange(c); setOpen(false); }}
                  className={cn(
                    "flex w-full items-center gap-2 rounded-md pl-2 pr-2 py-1.5 text-xs transition-[color,background-color,border-color,box-shadow,transform,opacity,width] duration-100",
                    "border-l-2 border-l-transparent",
                    "hover:bg-accent/60",
                    ACCENT_HOVER[c] ?? "hover:border-l-gray-400",
                    isSelected && cn("bg-accent/40 font-medium", ACCENT_ACTIVE[c] ?? "border-l-gray-400"),
                  )}
                >
                  <span className={cn("h-2 w-2 rounded-full shrink-0 transition-transform duration-100", DOT_COLOR[c] ?? "bg-gray-400", isSelected && "scale-110")} />
                  <span className="flex-1 text-left truncate">{c}</span>
                  {isSelected && <Check className="h-3 w-3 shrink-0 opacity-60" />}
                </button>
              );
            })
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
