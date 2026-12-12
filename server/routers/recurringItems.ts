import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { createTRPCRouter, orgProcedure } from "@/server/trpc";
import { Prisma } from "@prisma/client";
import {
  nextDueDateAfter,
  calcDueStatus,
  calcRecurringSummary,
} from "@/server/services/easyfinance.service";
import { createManualPfTransaction } from "@/server/services/pf-transaction.service";

export const recurringItemsRouter = createTRPCRouter({
  list: orgProcedure
    .input(z.object({ activeOnly: z.boolean().default(true) }))
    .query(async ({ ctx, input }) => {
      const items = await ctx.db.recurringItem.findMany({
        where: {
          organisationId: ctx.organisationId,
          ...(input.activeOnly ? { isActive: true } : {}),
        },
        orderBy: { nextDueDate: "asc" },
      });

      const now = new Date();
      return items.map((item) => ({
        ...item,
        amount: Number(item.amount),
        ...calcDueStatus(item.nextDueDate, now),
      }));
    }),

  create: orgProcedure
    .input(
      z.object({
        name: z.string().min(1).max(100),
        description: z.string().max(500).optional(),
        amount: z.number().positive(),
        type: z.enum(["INCOME", "EXPENSE"]),
        frequency: z.enum(["DAILY", "WEEKLY", "FORTNIGHTLY", "MONTHLY", "QUARTERLY", "YEARLY"]).default("MONTHLY"),
        category: z.string().max(100).optional(),
        nextDueDate: z.date(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      return ctx.db.recurringItem.create({
        data: {
          organisationId: ctx.organisationId,
          name: input.name,
          description: input.description,
          amount: new Prisma.Decimal(input.amount),
          type: input.type,
          frequency: input.frequency,
          category: input.category,
          nextDueDate: input.nextDueDate,
        },
      });
    }),

  update: orgProcedure
    .input(
      z.object({
        id: z.string(),
        name: z.string().min(1).max(100).optional(),
        description: z.string().max(500).optional(),
        amount: z.number().positive().optional(),
        frequency: z.enum(["DAILY", "WEEKLY", "FORTNIGHTLY", "MONTHLY", "QUARTERLY", "YEARLY"]).optional(),
        category: z.string().max(100).optional(),
        nextDueDate: z.date().optional(),
        isActive: z.boolean().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id, amount, ...rest } = input;
      const existing = await ctx.db.recurringItem.findFirst({ where: { id, organisationId: ctx.organisationId } });
      if (!existing) throw new TRPCError({ code: "NOT_FOUND" });

      return ctx.db.recurringItem.update({
        where: { id },
        data: {
          ...rest,
          ...(amount != null ? { amount: new Prisma.Decimal(amount) } : {}),
        },
      });
    }),

  // Mark as paid: record lastPaidAt + advance nextDueDate.
  //
  // Optional recordTransaction logs a StatementTransaction so a paid recurring
  // item (rent, subscription, salary) also flows into budgets / insights /
  // dashboard / tax. Opt-in (default off) because the same payment may already
  // arrive from a bank-statement import, so recording automatically would
  // double-count it. Dated at the due date just settled and typed by the item's
  // direction (EXPENSE -> DEBIT = money out, INCOME -> CREDIT = money in).
  markPaid: orgProcedure
    .input(
      z.object({
        id: z.string(),
        recordTransaction: z.boolean().optional(),
        /** The due date the caller saw (YYYY-MM-DD), so an old list can't pay the next one too. */
        expectedDueDate: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const item = await ctx.db.recurringItem.findFirst({
        where: { id: input.id, organisationId: ctx.organisationId },
      });
      if (!item) throw new TRPCError({ code: "NOT_FOUND" });

      const alreadyPaid = () => new TRPCError({ code: "CONFLICT", message: "This one has already been marked paid." });
      if (input.expectedDueDate && item.nextDueDate.toISOString().slice(0, 10) !== input.expectedDueDate) {
        throw alreadyPaid();
      }
      const nextDue = nextDueDateAfter(item.nextDueDate, item.frequency);
      // Claimed on the date just read, so two clicks at once can't advance it twice.
      const claim = await ctx.db.recurringItem.updateMany({
        where: { id: input.id, organisationId: ctx.organisationId, nextDueDate: item.nextDueDate },
        data: { lastPaidAt: new Date(), nextDueDate: nextDue },
      });
      if (!claim.count) throw alreadyPaid();
      const updated = await ctx.db.recurringItem.findUniqueOrThrow({ where: { id: input.id } });

      let recorded = false;
      let skippedDuplicate = false;
      let transactionId: string | undefined;

      if (input.recordTransaction) {
        // Dedup: if a transaction already exists for this item on its due date
        // (e.g. the same payment also arrived via a bank-statement import), don't
        // record a second one — that would double-count it in budgets/insights.
        const due = item.nextDueDate;
        const dayStart = new Date(Date.UTC(due.getUTCFullYear(), due.getUTCMonth(), due.getUTCDate(), 0, 0, 0, 0));
        const dayEnd = new Date(Date.UTC(due.getUTCFullYear(), due.getUTCMonth(), due.getUTCDate(), 23, 59, 59, 999));
        const alreadyRecorded = await ctx.db.statementTransaction.findFirst({
          where: {
            organisationId: ctx.organisationId,
            date: { gte: dayStart, lte: dayEnd },
            amount: item.amount,
            OR: [
              { merchantName: { equals: item.name, mode: "insensitive" } },
              { description: { contains: item.name, mode: "insensitive" } },
            ],
          },
          select: { id: true },
        });
        if (alreadyRecorded) {
          skippedDuplicate = true;
        } else {
          const created = await createManualPfTransaction(ctx.db, ctx.organisationId, {
            date: item.nextDueDate,
            description: item.description?.trim() || item.name,
            merchantName: item.name,
            amount: Number(item.amount),
            type: item.type === "EXPENSE" ? "DEBIT" : "CREDIT",
            category: item.category?.trim() || "Other",
          });
          recorded = true;
          transactionId = created.id;
        }
      }

      return { ...updated, recorded, skippedDuplicate, transactionId };
    }),

  delete: orgProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const existing = await ctx.db.recurringItem.findFirst({ where: { id: input.id, organisationId: ctx.organisationId } });
      if (!existing) throw new TRPCError({ code: "NOT_FOUND" });
      await ctx.db.recurringItem.delete({ where: { id: input.id } });
      return { success: true };
    }),

  // Summary: total monthly income/expense from recurring items
  summary: orgProcedure.query(async ({ ctx }) => {
    const items = await ctx.db.recurringItem.findMany({
      where: { organisationId: ctx.organisationId, isActive: true },
    });

    const { monthlyIncome, monthlyExpense, monthlyNet } = calcRecurringSummary(
      items.map((i) => ({ amount: Number(i.amount), frequency: i.frequency, type: i.type }))
    );

    return { monthlyIncome, monthlyExpense, monthlyNet, totalItems: items.length };
  }),
});
