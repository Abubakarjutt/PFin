// The plan a chat panel edits, and a fingerprint of it. A panel may only save over the
// exact plan it was drawn from, so an old conversation can't overwrite newer work.
import { createHash } from "node:crypto";
import type { BudgetPlan, BudgetPlanLine, Prisma, PrismaClient } from "@prisma/client";

type Db = PrismaClient | Prisma.TransactionClient;

export async function planForEditing(db: Db, organisationId: string) {
  const load = (status: "DRAFT" | "ACTIVE") =>
    db.budgetPlan.findFirst({
      where: { organisationId, status },
      include: { lines: { orderBy: { sortOrder: "asc" } } },
      orderBy: { createdAt: "desc" },
    });
  const draft = await load("DRAFT");
  // A draft is what's being worked on; without one, changes start from the live plan.
  const plan: (BudgetPlan & { lines: BudgetPlanLine[] }) | null = draft ?? (await load("ACTIVE"));
  const kind: "draft" | "active" | "new" = draft ? "draft" : plan ? "active" : "new";
  const fields = plan && {
    id: plan.id,
    income: Number(plan.expectedIncome),
    savings: Number(plan.savingsTarget),
    days: plan.expectedDays,
    lines: plan.lines.map((l) => [l.category, Number(l.limitAmount), l.tier, l.rationale, l.maxPerWeek, l.groupId, l.percent?.toString() ?? null]),
  };
  const basis = createHash("sha256").update(JSON.stringify([kind, fields])).digest("hex").slice(0, 24);
  return { kind, plan, basis };
}
