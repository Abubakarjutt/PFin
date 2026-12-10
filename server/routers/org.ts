import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { createTRPCRouter, protectedProcedure, orgProcedure, publicProcedure } from "@/server/trpc";
import { SAMPLE_TRANSACTIONS } from "@/lib/sample-data";

// Never sent to the client: the key that makes counterparty tokens unguessable.
const PRIVATE_ORG_FIELDS = { counterpartySecret: true } as const;

const SUPPORTED_CURRENCIES = [
  { code: "USD", name: "US Dollar" },
  { code: "GBP", name: "British Pound" },
  { code: "EUR", name: "Euro" },
  { code: "AUD", name: "Australian Dollar" },
  { code: "CAD", name: "Canadian Dollar" },
  { code: "INR", name: "Indian Rupee" },
  { code: "SGD", name: "Singapore Dollar" },
  { code: "AED", name: "UAE Dirham" },
  { code: "JPY", name: "Japanese Yen" },
  { code: "CHF", name: "Swiss Franc" },
  { code: "NZD", name: "New Zealand Dollar" },
  { code: "ZAR", name: "South African Rand" },
  { code: "MYR", name: "Malaysian Ringgit" },
  { code: "HKD", name: "Hong Kong Dollar" },
  { code: "SEK", name: "Swedish Krona" },
  { code: "NOK", name: "Norwegian Krone" },
  { code: "DKK", name: "Danish Krone" },
  { code: "PKR", name: "Pakistani Rupee" },
  { code: "BDT", name: "Bangladeshi Taka" },
  { code: "NGN", name: "Nigerian Naira" },
];

// Only currencies the app can format; "usd" is accepted as USD.
const currencyCode = z
  .string()
  .trim()
  .transform((c) => c.toUpperCase())
  .refine((c) => SUPPORTED_CURRENCIES.some((s) => s.code === c), {
    message: `Unsupported currency. Use one of: ${SUPPORTED_CURRENCIES.map((s) => s.code).join(", ")}`,
  });

export const orgRouter = createTRPCRouter({
  getCurrencies: publicProcedure.query(() => SUPPORTED_CURRENCIES),

  setupStep1: protectedProcedure
    .input(
      z.object({
        businessName: z.string().min(1),
        businessType: z.enum(["SOLE_TRADER", "PARTNERSHIP", "COMPANY", "OTHER"]),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;

      // Guard: user must exist in DB (JWT can be stale after a DB reset or account deletion)
      const userExists = await ctx.db.user.findUnique({
        where: { id: userId },
        select: { id: true },
      });
      if (!userExists) {
        throw new TRPCError({
          code: "UNAUTHORIZED",
          message: "User account not found. Please sign out and sign in again.",
        });
      }

      let org = await ctx.db.organisation.findFirst({
        where: { users: { some: { id: userId } } },
        omit: PRIVATE_ORG_FIELDS,
      });

      if (!org) {
        org = await ctx.db.organisation.create({
          data: {
            name: input.businessName,
            businessType: input.businessType,
            onboardingStep: "CURRENCY_TAX",
            users: { connect: { id: userId } },
          },
          omit: PRIVATE_ORG_FIELDS,
        });
        await ctx.db.user.update({
          where: { id: userId },
          data: { organisationId: org.id, role: "OWNER" },
        });
      } else {
        org = await ctx.db.organisation.update({
          where: { id: org.id },
          data: {
            name: input.businessName,
            businessType: input.businessType,
            onboardingStep: "CURRENCY_TAX",
          },
          omit: PRIVATE_ORG_FIELDS,
        });
      }
      return org;
    }),

  setupStep2: protectedProcedure
    .input(
      z.object({
        currency: currencyCode,
        fiscalYearStartMonth: z.number().min(1).max(12),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const user = await ctx.db.user.findUnique({
        where: { id: ctx.session.user.id },
        include: { organisation: true },
      });
      if (!user?.organisationId) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Complete step 1 first" });
      }
      const org = await ctx.db.organisation.update({
        where: { id: user.organisationId },
        data: {
          currency: input.currency,
          fiscalYearStartMonth: input.fiscalYearStartMonth,
          onboardingStep: "COMPLETE",
          onboardingComplete: true,
        },
        omit: PRIVATE_ORG_FIELDS,
      });

      return org;
    }),

  get: orgProcedure.query(async ({ ctx }) => {
    const now = new Date();

    const org = await ctx.db.organisation.findUnique({
      where: { id: ctx.organisationId },
      omit: PRIVATE_ORG_FIELDS,
    });

    // Use the canonical usageRecord counter — this is what the gate enforces
    const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
    const usageRecord = await ctx.db.usageRecord.findUnique({
      where: { organisationId_month: { organisationId: ctx.organisationId, month } },
      select: { aiExtractionCount: true },
    });
    const aiExtractionsUsed = usageRecord?.aiExtractionCount ?? 0;

    return { ...org, aiExtractionsUsed, hasSampleData: org?.hasSampleData ?? false };
  }),

  update: orgProcedure
    .input(
      z.object({
        name: z.string().min(1).optional(),
        fiscalYearStartMonth: z.number().min(1).max(12).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      if (ctx.user.role !== "OWNER") {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Only the organisation owner can update these settings.",
        });
      }
      return ctx.db.organisation.update({
        where: { id: ctx.organisationId },
        data: input,
        omit: PRIVATE_ORG_FIELDS,
      });
    }),

  setCurrency: orgProcedure
    .input(z.object({ currency: currencyCode }))
    .mutation(async ({ ctx, input }) => {
      if (ctx.user.role !== "OWNER") {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Only the organisation owner can change the currency.",
        });
      }
      await ctx.db.organisation.update({
        where: { id: ctx.organisationId },
        data: { currency: input.currency },
      });
      return { success: true };
    }),

  setTaxJurisdiction: orgProcedure
    .input(z.object({ jurisdiction: z.string().nullable() }))
    .mutation(async ({ ctx, input }) => {
      if (ctx.user.role !== "OWNER") {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Only the organisation owner can change the tax jurisdiction.",
        });
      }
      await ctx.db.organisation.update({
        where: { id: ctx.organisationId },
        data: { taxJurisdiction: input.jurisdiction },
      });
      return { success: true };
    }),

  loadSampleData: orgProcedure.mutation(async ({ ctx }) => {
    // Idempotency guard — do nothing if sample data already loaded
    const org = await ctx.db.organisation.findUnique({
      where: { id: ctx.organisationId },
      select: { hasSampleData: true },
    });
    if (!org) throw new TRPCError({ code: "NOT_FOUND", message: "Organisation not found" });
    if (org.hasSampleData) return { success: true, count: 0 };

    const now = new Date();
    const rows = SAMPLE_TRANSACTIONS.map((t) => {
      const date = new Date(now);
      date.setDate(date.getDate() - t.daysAgo);
      return {
        organisationId: ctx.organisationId,
        date,
        description: t.description,
        merchantName: t.merchantName,
        amount: t.amount,
        type: t.type,
        category: t.category,
        mccCode: "0000",
        mccLabel: "Sample",
        isSampleData: true,
      };
    });

    const count = await ctx.db.$transaction(async (tx) => {
      const batch = await tx.statementImportBatch.create({
        data: {
          organisationId: ctx.organisationId,
          filename: "sample-data.csv",
          fileType: "CSV",
          status: "DONE",
          transactionCount: rows.length,
        },
        select: { id: true },
      });
      const rowsWithBatch = rows.map((r) => ({ ...r, importBatchId: batch.id }));
      const { count } = await tx.statementTransaction.createMany({ data: rowsWithBatch });
      await tx.organisation.update({
        where: { id: ctx.organisationId },
        data: { hasSampleData: true },
      });
      return count;
    });

    return { success: true, count };
  }),
});
