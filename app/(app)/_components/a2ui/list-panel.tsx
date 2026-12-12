"use client";
// Carries out the two things a list panel can ask for, one row per click. Each call
// says what it expects to find, so an old list can't overwrite newer changes.

import { useState } from "react";
import { trpc } from "@/lib/trpc/client";
import type { ChatSurfaceRecord } from "@/lib/a2ui/catalog";
import { RowsContext, type RowState } from "./catalog";
import { ChatSurface, type SurfaceAction } from "./chat-surface";

export function ListPanel({ record }: { record: ChatSurfaceRecord }) {
  const [rows, setRows] = useState<Record<string, RowState>>({});
  const utils = trpc.useUtils();
  const setCategory = trpc.statementTransactions.updateCategory.useMutation();
  const markPaid = trpc.recurringItems.markPaid.useMutation();

  const run = async (id: string, work: () => Promise<string>) => {
    setRows((r) => ({ ...r, [id]: { pending: true } }));
    try {
      const done = await work();
      setRows((r) => ({ ...r, [id]: { pending: false, done } }));
      void utils.invalidate();
    } catch (e) {
      const error = e instanceof Error ? e.message : "That didn't work.";
      setRows((r) => ({ ...r, [id]: { pending: false, error } }));
    }
  };

  const onAction = ({ name, context }: SurfaceAction) => {
    const id = String(context.id);
    if (rows[id]?.pending) return;
    if (name === "set_category") {
      const category = String(context.category);
      void run(id, async () => {
        const { alsoUpdated } = await setCategory.mutateAsync({
          id,
          category,
          remember: context.remember === true,
          onlyIfFlagged: true,
        });
        return alsoUpdated ? `Saved as ${category}, plus ${alsoUpdated} more like it.` : `Saved as ${category}.`;
      });
    } else if (name === "mark_paid") {
      void run(id, async () => {
        const result = await markPaid.mutateAsync({
          id,
          expectedDueDate: String(context.dueDate),
          recordTransaction: context.record === true,
        });
        if (result.recorded) return "Marked paid and added to Transactions.";
        return result.skippedDuplicate ? "Marked paid. It was already in Transactions." : "Marked paid.";
      });
    }
  };

  return (
    <RowsContext.Provider value={rows}>
      <ChatSurface record={record} onAction={onAction} />
    </RowsContext.Provider>
  );
}
