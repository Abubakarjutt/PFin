"use client";

import { useState } from "react";
import { Check, ChevronDown, Plus } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * Pick the spending category a line tracks: a searchable list of your categories, or create a new one by
 * typing its name. A category already tracked elsewhere in the plan is marked, since it can only be tracked once.
 */
export function CategoryField({
  value,
  options,
  taken,
  invalid,
  onChange,
}: {
  value: string;
  options: string[];
  /** Loose keys of categories tracked by other lines. */
  taken: Set<string>;
  invalid?: boolean;
  onChange: (category: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const q = search.trim();
  const shown = (q ? options.filter((c) => key(c).includes(key(q))) : options).slice(0, 80);
  const exact = options.some((c) => key(c) === key(q));
  const pick = (c: string) => {
    onChange(c);
    setOpen(false);
  };
  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) setSearch("");
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="Spending category"
          className={cn(
            "border-input bg-background focus-visible:ring-ring flex h-10 w-full items-center justify-between gap-2 rounded-md border px-3 text-left text-sm outline-none focus-visible:ring-2",
            invalid && "border-red-500"
          )}
        >
          <span className={cn("truncate", !value && "text-muted-foreground")}>{value || "Choose or create a category"}</span>
          <ChevronDown className="text-muted-foreground h-4 w-4 shrink-0" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-80">
        <div className="border-b p-2">
          <input
            autoFocus
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && q) {
                e.preventDefault();
                pick(options.find((c) => key(c) === key(q)) ?? shown[0] ?? q);
              }
            }}
            placeholder="Search, or type a new category"
            className="w-full bg-transparent px-1 py-1 text-sm outline-none"
          />
        </div>
        <ul className="max-h-64 overflow-y-auto py-1" role="listbox">
          {q && !exact && (
            <li>
              <button type="button" className="hover:bg-muted flex w-full items-center gap-2 px-3 py-2 text-left text-sm font-medium" onClick={() => pick(q)}>
                <Plus className="h-3.5 w-3.5" aria-hidden /> Create &ldquo;{q}&rdquo;
              </button>
            </li>
          )}
          {shown.map((c) => (
            <li key={c}>
              <button
                type="button"
                role="option"
                aria-selected={key(c) === key(value)}
                className="hover:bg-muted flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm"
                onClick={() => pick(c)}
              >
                <span className="truncate">{c}</span>
                {key(c) === key(value) ? (
                  <Check className="h-3.5 w-3.5 shrink-0" aria-hidden />
                ) : taken.has(key(c)) ? (
                  <span className="text-muted-foreground shrink-0 text-xs">already tracked</span>
                ) : null}
              </button>
            </li>
          ))}
          {!shown.length && !q && <li className="text-muted-foreground px-3 py-2 text-sm">No categories yet. Type a name to create one.</li>}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
