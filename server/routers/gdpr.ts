import { z } from "zod";
import { createTRPCRouter, orgProcedure, protectedProcedure } from "@/server/trpc";
import { TRPCError } from "@trpc/server";
import { headers } from "next/headers";
import { exportRateLimiter, deletionRateLimiter } from "@/server/middleware/rateLimit";
import { writeAuditLog } from "@/lib/audit-log";
import { storageRoot } from "@/lib/storage";
import fs from "fs/promises";
import path from "path";
export { writeAuditLog } from "@/lib/audit-log";

export const gdprRouter = createTRPCRouter({
  // ── Audit log ───────────────────────────────────────────────────────────────
  auditLog: orgProcedure
    .input(z.object({ limit: z.number().min(1).max(200).default(50) }))
    .query(async ({ ctx, input }) => {
      const logs = await ctx.db.auditLog.findMany({
        where: { organisationId: ctx.organisationId },
        orderBy: { createdAt: "desc" },
        take: input.limit,
        include: { user: { select: { name: true, email: true } } },
      });
      return { logs };
    }),

  // ── Data export (GDPR portability) ─────────────────────────────────────────
  exportData: orgProcedure.mutation(async ({ ctx }) => {
    const userId = ctx.session.user.id;
    await exportRateLimiter(`${userId}:exportData`);

    const [user, org, budgets, goals, transactions] = await Promise.all([
      ctx.db.user.findUnique({
        where: { id: userId },
        select: { id: true, name: true, email: true, role: true, createdAt: true, gdprConsentAt: true },
      }),
      ctx.db.organisation.findUnique({
        where: { id: ctx.organisationId },
        select: { id: true, name: true, currency: true, createdAt: true },
      }),
      ctx.db.budget.findMany({
        where: { organisationId: ctx.organisationId },
        select: { id: true, name: true, category: true, limitAmount: true, period: true, createdAt: true },
      }),
      ctx.db.goal.findMany({
        where: { organisationId: ctx.organisationId },
        select: { id: true, name: true, targetAmount: true, currentAmount: true, createdAt: true },
      }),
      ctx.db.statementTransaction.findMany({
        where: { organisationId: ctx.organisationId },
        select: { id: true, date: true, description: true, amount: true, type: true, category: true },
        orderBy: { date: "desc" },
        take: 5000,
      }),
    ]);

    await writeAuditLog({
      db: ctx.db,
      organisationId: ctx.organisationId,
      userId,
      action: "EXPORT",
      entityType: "Organisation",
      entityId: ctx.organisationId,
      after: { exportedAt: new Date().toISOString() },
    });

    return {
      exportedAt: new Date().toISOString(),
      user,
      organisation: org,
      budgets: budgets.map((b) => ({ ...b, limitAmount: b.limitAmount.toString() })),
      goals: goals.map((g) => ({
        ...g,
        targetAmount: g.targetAmount.toString(),
        currentAmount: g.currentAmount.toString(),
      })),
      transactions: transactions.map((t) => ({ ...t, amount: t.amount.toString() })),
    };
  }),

  // ── Delete account (GDPR right to erasure) ─────────────────────────────────
  deleteAccount: protectedProcedure
    .input(z.object({ confirmText: z.literal("DELETE") }))
    .mutation(async ({ ctx }) => {
      const userId = ctx.session.user.id;
      await deletionRateLimiter(`${userId}:deleteAccount`);

      const user = await ctx.db.user.findUnique({
        where: { id: userId },
        select: { email: true, organisationId: true },
      });
      if (!user) throw new TRPCError({ code: "NOT_FOUND" });

      // Write audit log BEFORE the transaction so it survives if the org cascade-deletes audit rows
      if (user.organisationId) {
        await writeAuditLog({
          db: ctx.db,
          organisationId: user.organisationId,
          userId,
          action: "DELETE",
          entityType: "Account",
          entityId: userId,
          after: { reason: "GDPR right to erasure" },
        });
      }

      let isOnlyUser = false;
      await ctx.db.$transaction(async (tx) => {
        // Anonymise user PII
        await tx.user.update({
          where: { id: userId },
          data: {
            name: "Deleted User",
            email: `deleted-${userId}@deleted.invalid`,
            hashedPassword: null,
            image: null,
          },
        });

        // If only user in org, delete the organisation (cascades all data)
        if (user.organisationId) {
          const org = await tx.organisation.findUnique({
            where: { id: user.organisationId },
            select: { users: { select: { id: true } } },
          });
          isOnlyUser = (org?.users ?? []).length === 1;
          if (isOnlyUser) {
            await tx.organisation.delete({ where: { id: user.organisationId } });
          }
        }

        // Delete sessions
        await tx.session.deleteMany({ where: { userId } });
      });

      // Delete org attachment files from disk after DB records are gone
      if (isOnlyUser && user.organisationId) {
        const orgDir = path.join(storageRoot(), "attachments", user.organisationId);
        await fs.rm(orgDir, { recursive: true, force: true }).catch(() => {});
      }

      return { success: true };
    }),

  // ── Record GDPR consent ─────────────────────────────────────────────────────
  recordConsent: protectedProcedure.mutation(async ({ ctx }) => {
    const userId = ctx.session.user.id;
    const headersList = await headers();
    const ip = headersList.get("x-forwarded-for")?.split(",")[0]?.trim()
      ?? headersList.get("x-real-ip")
      ?? "unknown";

    const consentAt = new Date();
    const updatedUser = await ctx.db.user.update({
      where: { id: userId },
      data: { gdprConsentAt: consentAt },
      select: { organisationId: true },
    });

    if (updatedUser.organisationId) {
      await writeAuditLog({
        db: ctx.db,
        organisationId: updatedUser.organisationId,
        userId,
        action: "CREATE",
        entityType: "GdprConsent",
        entityId: userId,
        after: { consentAt: consentAt.toISOString(), policyVersion: "2026-06", ipAddress: ip },
      });
    }

    return { success: true };
  }),
});
