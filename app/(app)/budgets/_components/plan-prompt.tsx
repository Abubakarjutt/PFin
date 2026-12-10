"use client";

import { useState } from "react";
import { Loader2, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";

const EXAMPLES = [
  "I earn 3,000 a month. Save 20% and keep eating out to once a week.",
  "Tight month: rent is 900, cut everything non-essential, I want to save 300.",
  "Save for a laptop (800) by next month, keep transport and groceries as they are.",
];

export function PlanPrompt({
  onSubmit,
  pending,
  submitLabel,
  initial = "",
  compact = false,
}: {
  onSubmit: (instructions: string) => void;
  pending: boolean;
  submitLabel: string;
  initial?: string;
  compact?: boolean;
}) {
  const [text, setText] = useState(initial);
  return (
    <div className="space-y-3">
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={compact ? 3 : 4}
        maxLength={2000}
        placeholder="Tell the planner about your month: your income, what you want to save, what to cut back on…"
        className="border-input bg-background focus-visible:ring-ring w-full resize-y rounded-lg border px-3 py-2 text-sm shadow-sm outline-none focus-visible:ring-2"
      />
      {!compact && (
        <div className="flex flex-wrap gap-2">
          {EXAMPLES.map((ex) => (
            <button
              key={ex}
              type="button"
              onClick={() => setText(ex)}
              className="text-muted-foreground hover:text-foreground rounded-full border px-3 py-1 text-left text-xs transition-colors"
            >
              {ex}
            </button>
          ))}
        </div>
      )}
      <div className="flex items-center gap-3">
        <Button onClick={() => onSubmit(text)} disabled={pending}>
          {pending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Sparkles className="mr-2 h-4 w-4" />}
          {pending ? "Planning…" : submitLabel}
        </Button>
        {pending && (
          <p className="text-muted-foreground text-xs">
            Your local model is working on it. This can take a minute.
          </p>
        )}
      </div>
    </div>
  );
}
