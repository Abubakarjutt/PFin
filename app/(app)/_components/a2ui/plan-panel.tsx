"use client";
// Carries out what the user asks for in a plan panel. Only these three actions exist,
// each started by a button, and all go through the app's usual validated procedures.

import { useState } from "react";
import { trpc } from "@/lib/trpc/client";
import type { ChatSurfaceRecord } from "@/lib/a2ui/catalog";
import { PlanStatusContext, type PlanStatus } from "./catalog";
import { ChatSurface, type SurfaceAction } from "./chat-surface";

const IDLE: PlanStatus = { pending: null, done: null, error: null };

export function PlanPanel({ record, onShowPlan }: { record: ChatSurfaceRecord; onShowPlan: () => void }) {
  const [status, setStatus] = useState<PlanStatus>(IDLE);
  const utils = trpc.useUtils();
  const apply = trpc.budgetPlans.applyPanel.useMutation();
  const generate = trpc.budgetPlans.generate.useMutation();

  const run = async (pending: PlanStatus["pending"], done: string, work: () => Promise<unknown>) => {
    setStatus({ pending, done: null, error: null });
    try {
      await work();
      setStatus({ pending: null, done, error: null });
      void utils.invalidate();
    } catch (e) {
      setStatus({ pending: null, done: null, error: e instanceof Error ? e.message : "That didn't work." });
    }
  };

  const onAction = ({ name, context }: SurfaceAction) => {
    if (status.pending) return;
    if (name === "plan_start" || name === "plan_save") {
      const start = name === "plan_start";
      void run(
        start ? "start" : "save",
        start ? "Plan started. Your spending is now tracked against it." : "Draft saved. Nothing is tracked until you start it.",
        () => apply.mutateAsync({ ...JSON.parse(String(context.plan)), start })
      );
    } else if (name === "plan_generate") {
      void run("generate", "Your draft is ready below.", async () => {
        await generate.mutateAsync({
          instructions: String(context.instructions),
          adjust: context.adjust === true,
          keepDraft: true,
        });
        onShowPlan();
      });
    }
  };

  return (
    <PlanStatusContext.Provider value={status}>
      <ChatSurface record={record} onAction={onAction} />
    </PlanStatusContext.Provider>
  );
}
