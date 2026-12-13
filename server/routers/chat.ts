import { z } from "zod";
import { createTRPCRouter, orgProcedure } from "../trpc";
import { getAiStatus, type AiStatus } from "../services/ai-status";
import { withEditable } from "../services/chat-edits";
import { formatDay } from "@/lib/utils";

export const chatRouter = createTRPCRouter({
  getConversation: orgProcedure
    .input(z.object({ id: z.string() }))
    .query(async ({ ctx, input }) => {
      const conv = await ctx.db.chatConversation.findFirst({
        // A conversation is private to the user who had it, like the list.
        where: { id: input.id, organisationId: ctx.organisationId, userId: ctx.user.id },
        include: {
          messages: {
            orderBy: { createdAt: "asc" },
            // Approve/Reject cards the assistant attached to each reply
            include: {
              pendingActions: {
                orderBy: { createdAt: "asc" },
                select: {
                  id: true,
                  tool: true,
                  preview: true,
                  status: true,
                  summary: true,
                  error: true,
                  result: true,
                  args: true,
                },
              },
            },
          },
        },
      });
      if (!conv) return null;
      return {
        ...conv,
        messages: conv.messages.map((m) => ({ ...m, pendingActions: m.pendingActions.map(withEditable) })),
      };
    }),

  listConversations: orgProcedure.query(async ({ ctx }) => {
    return ctx.db.chatConversation.findMany({
      where: { organisationId: ctx.organisationId, userId: ctx.user.id },
      orderBy: { updatedAt: "desc" },
      take: 50,
      select: {
        id: true,
        title: true,
        createdAt: true,
        updatedAt: true,
        _count: { select: { messages: true } },
      },
    });
  }),

  /** Which rows of a saved list panel have been dealt with since it was drawn. */
  panelState: orgProcedure
    .input(
      z.object({
        transactionIds: z.array(z.string()).max(50).default([]),
        bills: z.array(z.object({ id: z.string(), dueDate: z.string() })).max(50).default([]),
      })
    )
    .query(async ({ ctx, input }) => {
      const { organisationId } = ctx;
      const done: Record<string, string> = {};
      const [txns, items] = await Promise.all([
        ctx.db.statementTransaction.findMany({
          where: { organisationId, id: { in: input.transactionIds } },
          select: { id: true, category: true, needsCategory: true, isExcluded: true },
        }),
        ctx.db.recurringItem.findMany({
          where: { organisationId, id: { in: input.bills.map((b) => b.id) } },
          select: { id: true, isActive: true, nextDueDate: true },
        }),
      ]);
      for (const id of input.transactionIds) {
        const t = txns.find((x) => x.id === id);
        if (!t) done[id] = "No longer in your transactions.";
        else if (t.isExcluded) done[id] = "Excluded from your spending.";
        else if (!t.needsCategory) done[id] = `Saved as ${t.category}.`;
      }
      for (const bill of input.bills) {
        const item = items.find((x) => x.id === bill.id);
        if (!item || !item.isActive) done[bill.id] = "No longer active.";
        else {
          const next = item.nextDueDate.toISOString().slice(0, 10);
          if (next !== bill.dueDate) done[bill.id] = `Already handled. Next due ${formatDay(item.nextDueDate, { month: "short", day: "numeric" })}.`;
        }
      }
      return done;
    }),

  deleteConversation: orgProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      await ctx.db.chatConversation.deleteMany({
        where: { id: input.id, organisationId: ctx.organisationId, userId: ctx.user.id },
      });
      return { success: true };
    }),

  // AI-assistant availability probe — reports whether a chat turn can be served
  // right now. Desktop mode selects a LOCAL Ollama+Gemma model; the web default is
  // Gemini. `ready=false` tells the UI to offer the Ollama setup flow.
  getAiStatus: orgProcedure.query(async (): Promise<AiStatus> => getAiStatus()),
});
