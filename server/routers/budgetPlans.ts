import { z } from "zod";
import { TRPCError } from "@trpc/server";
import type { BudgetPlan, BudgetPlanGroup, BudgetPlanLine, Prisma, PrismaClient } from "@prisma/client";
import { createTRPCRouter, orgProcedure } from "@/server/trpc";
import {
  getLlm,
  loadPlanContext,
  proposePlan,
  reviewMonth,
  LlmError,
} from "@/server/services/budget-ai.service";
import {
  carryOver,
  categoryKey,
  monthlyEquivalent,
  spendingSignals,
  trackPlan,
  TIERS,
  type PlanInput,
  type Review,
  type SpendRow,
} from "@/server/services/budget-plan.service";
import { flatToTree,
  balancedTemplate,
  growToHoldFixed,
  resolveTree,
  rollupTree,
  type ResolvedGroup,
  type TreeGroupInput,
  type TreeLineInput,
} from "@/server/services/budget-tree";
import { buildHistory } from "@/server/services/budget-history";
import { dateOf, dayOf, loadCycles, localToday } from "@/server/services/pf-cycle.service";
import { ownPfCategories } from "@/server/services/pf-categories.service";
import { planForEditing } from "@/server/services/plan-editing";

type Db = PrismaClient | Prisma.TransactionClient;
type PlanWithLines = BudgetPlan & { lines: BudgetPlanLine[]; groups: BudgetPlanGroup[] };

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const money = z.number().min(0).max(1_000_000_000);
const lineInput = z.object({
  category: z.string().trim().min(1).max(60),
  limit: money,
  tier: z.enum(TIERS),
  rationale: z.string().max(300).nullish(),
  maxPerWeek: z.number().int().min(0).max(50).nullish(),
  /** Multi-level plans: the key of the bucket or category this line sits under. */
  groupKey: z.string().max(64).nullish(),
  /** Share of that group; the limit is then worked out from it. */
  percent: z.number().min(0).max(100).nullish(),
});
const groupInput = z.object({
  key: z.string().min(1).max(64),
  parentKey: z.string().max(64).nullable(),
  name: z.string().trim().min(1).max(60),
  percent: z.number().min(0).max(100),
  payFirst: z.boolean().default(false),
});
type LineInput = z.infer<typeof lineInput>;
type GroupInput = z.infer<typeof groupInput>;

/** Lines and groups of a multi-level plan, checked, with each percentage line's limit filled in. */
function resolveInput(income: number, groups: GroupInput[], lines: LineInput[], mode: "draft" | "start") {
  const treeLines = lines.map((l) => ({
    ...l,
    groupKey: l.groupKey ?? null,
    percent: l.percent ?? null,
  }));
  const r = resolveTree(income, groups.map((g) => ({ ...g, payFirst: g.payFirst && !g.parentKey })), treeLines.map((l) => ({ ...l, tier: l.tier })));
  const problems = mode === "start" ? [...r.errors, ...r.incomplete] : r.errors;
  if (problems.length) throw new TRPCError({ code: "BAD_REQUEST", message: problems[0] });
  return { groups: r.groups, lines: r.lines.map((l, i) => ({ ...lines[i], limit: l.limit, groupKey: l.groupKey, percent: l.percent })) };
}

function assertNoDuplicates(lines: { category: string }[]) {
  const seen = new Set<string>();
  for (const l of lines) {
    const k = l.category.toLowerCase();
    if (seen.has(k)) throw new TRPCError({ code: "BAD_REQUEST", message: `"${l.category}" appears twice` });
    seen.add(k);
  }
}

/** What a plan needs before it can go live. */
/**
 * Gives a flat plan (one limit per category) the percentage layout: its lines under Essentials, Flexible and
 * Discretionary as fixed amounts. Every plan that goes live goes through here, so a live plan always has groups.
 */
async function splitFlatPlan(tx: Prisma.TransactionClient, planId: string): Promise<boolean> {
  const p = await tx.budgetPlan.findUniqueOrThrow({ where: { id: planId }, include: { lines: true, groups: true } });
  if (p.groups.length) return false;
  const flat = p.lines.map((l) => ({
    category: l.category,
    limit: Number(l.limitAmount),
    tier: l.tier,
    rationale: l.rationale,
    maxPerWeek: l.maxPerWeek == null ? null : Number(l.maxPerWeek),
  }));
  const total = flat.reduce((s, l) => s + l.limit, 0);
  // A draft can be over its income; the editor will say so. A live plan never is.
  const income = Math.max(Number(p.expectedIncome), p.status === "DRAFT" ? total : 0);
  const tree = flatToTree(income, flat);
  if (income !== Number(p.expectedIncome)) await tx.budgetPlan.update({ where: { id: p.id }, data: { expectedIncome: income } });
  await writeTree(tx, p.id, tree.groups, tree.lines);
  return true;
}

function assertStartable(lines: { limit: number }[], savings: number, income: number) {
  if (!lines.length) throw new TRPCError({ code: "BAD_REQUEST", message: "Add at least one category before starting the plan" });
  const total = lines.reduce((s, l) => s + l.limit, 0);
  if (total + savings > income + 0.005) {
    const r = (n: number) => Math.round(n * 100) / 100;
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `Your limits (${r(total)}) plus your savings target (${r(savings)}) come to ${r(total + savings)}, which is more than your income (${r(income)}). Lower a limit, lower the savings target, or raise the income.`,
    });
  }
}

const dto = (p: PlanWithLines) => ({
  id: p.id,
  status: p.status,
  source: p.source,
  periodStart: dayOf(p.periodStart),
  expectedDays: p.expectedDays,
  instructions: p.instructions,
  expectedIncome: Number(p.expectedIncome),
  savingsTarget: Number(p.savingsTarget),
  summary: p.summary,
  groups: [...p.groups]
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((g) => ({ id: g.id, parentId: g.parentId, name: g.name, percent: Number(g.percent), payFirst: g.payFirst })),
  lines: [...p.lines]
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((l) => ({
      id: l.id,
      category: l.category,
      limit: Number(l.limitAmount),
      tier: l.tier,
      rationale: l.rationale,
      maxPerWeek: l.maxPerWeek,
      groupId: l.groupId,
      percent: l.percent == null ? null : Number(l.percent),
    })),
});
type PlanDto = ReturnType<typeof dto>;

const toInput = (p: PlanDto): PlanInput => ({
  periodStart: p.periodStart,
  expectedDays: p.expectedDays,
  expectedIncome: p.expectedIncome,
  savingsTarget: p.savingsTarget,
  lines: p.lines.map((l) => ({ category: l.category, limit: l.limit, tier: l.tier, rationale: l.rationale, maxPerWeek: l.maxPerWeek })),
});

const linesCreate = (lines: z.infer<typeof lineInput>[]) =>
  lines.map((l, i) => ({
    category: l.category,
    limitAmount: l.limit,
    tier: l.tier,
    rationale: l.rationale ?? null,
    maxPerWeek: l.maxPerWeek ?? null,
    sortOrder: i,
  }));

/**
 * Replace a plan's lines and groups. Buckets are written before the categories inside
 * them, and lines last, so each row can point at the id of the one above it.
 */
async function writeTree(
  tx: Prisma.TransactionClient,
  planId: string,
  groups: { key: string; parentKey: string | null; name: string; percent: number; payFirst: boolean }[],
  lines: (LineInput & { groupKey?: string | null; percent?: number | null })[]
) {
  await tx.budgetPlanLine.deleteMany({ where: { planId } });
  await tx.budgetPlanGroup.deleteMany({ where: { planId } });
  const ids = new Map<string, string>();
  for (const wantParent of [false, true]) {
    for (const [i, g] of groups.entries()) {
      if (!!g.parentKey !== wantParent) continue;
      const row = await tx.budgetPlanGroup.create({
        data: {
          planId,
          parentId: g.parentKey ? (ids.get(g.parentKey) ?? null) : null,
          name: g.name,
          percent: g.percent,
          payFirst: g.payFirst && !g.parentKey,
          sortOrder: i,
        },
      });
      ids.set(g.key, row.id);
    }
  }
  await tx.budgetPlanLine.createMany({
    data: linesCreate(lines).map((l, i) => ({
      ...l,
      planId,
      groupId: lines[i].groupKey ? (ids.get(lines[i].groupKey!) ?? null) : null,
      percent: lines[i].groupKey ? (lines[i].percent ?? null) : null,
    })),
  });
}

/** A stored plan's groups and lines in the shape the tree maths wants (ids stand in for keys). */
const treeParts = (p: PlanDto) => ({
  groups: p.groups.map((g): TreeGroupInput => ({ key: g.id, parentKey: g.parentId, name: g.name, percent: g.percent, payFirst: g.payFirst })),
  lines: p.lines.map((l): TreeLineInput => ({ category: l.category, groupKey: l.groupId, percent: l.percent, limit: l.limit, tier: l.tier })),
});

async function openPeriodStart(db: Db, organisationId: string): Promise<string> {
  const cycles = await loadCycles(db as PrismaClient, organisationId, localToday());
  return dayOf(cycles[cycles.length - 1].startDate);
}

async function loadPlan(db: Db, organisationId: string, where: Prisma.BudgetPlanWhereInput): Promise<PlanDto | null> {
  const p = await db.budgetPlan.findFirst({
    where: { organisationId, ...where },
    include: { lines: true, groups: true },
    orderBy: { createdAt: "desc" },
  });
  return p ? dto(p) : null;
}

/** Debits since the plan's month began, as plain rows. */
async function spendRows(db: Db, organisationId: string, from: string): Promise<{ rows: SpendRow[]; incomeSoFar: number }> {
  const txns = await db.statementTransaction.findMany({
    where: { organisationId, isExcluded: false, date: { gte: dateOf(from) } },
    select: { date: true, type: true, amount: true, category: true, merchantName: true },
  });
  let incomeSoFar = 0;
  const rows: SpendRow[] = [];
  for (const t of txns) {
    const amount = Number(t.amount);
    if (t.type === "CREDIT") incomeSoFar += amount;
    else rows.push({ date: dayOf(t.date), merchant: t.merchantName, category: t.category, amount });
  }
  return { rows, incomeSoFar };
}

function aiError(e: unknown): never {
  if (e instanceof LlmError) throw new TRPCError({ code: "PRECONDITION_FAILED", message: e.message });
  throw e;
}

export const budgetPlansRouter = createTRPCRouter({
  /** Everything the Budget page shows: the live plan with tracking, any draft, and a cached review. */
  current: orgProcedure.query(async ({ ctx }) => {
    const today = localToday();
    const [org, openStart, active, draft, legacyCount] = await Promise.all([
      ctx.db.organisation.findUniqueOrThrow({ where: { id: ctx.organisationId }, select: { currency: true } }),
      openPeriodStart(ctx.db, ctx.organisationId),
      loadPlan(ctx.db, ctx.organisationId, { status: "ACTIVE" }),
      loadPlan(ctx.db, ctx.organisationId, { status: "DRAFT" }),
      ctx.db.budget.count({ where: { organisationId: ctx.organisationId, isArchived: false } }),
    ]);
    const planCount = active || draft ? 1 : await ctx.db.budgetPlan.count({ where: { organisationId: ctx.organisationId } });

    let tracking = null;
    let tree = null;
    let signals = null;
    let review: Review | null = null;
    if (active) {
      const { rows, incomeSoFar } = await spendRows(ctx.db, ctx.organisationId, active.periodStart);
      const input = toInput(active);
      tracking = trackPlan(input, rows, today, incomeSoFar);
      if (active.groups.length) {
        const parts = treeParts(active);
        tree = rollupTree(resolveTree(active.expectedIncome, parts.groups, parts.lines).groups, parts.lines, tracking, active.expectedIncome);
      }
      const s = spendingSignals(input, rows, today);
      signals = { frequent: s.frequent, merchants: s.merchants.slice(0, 8) };
      const cached = await ctx.db.budgetReview.findUnique({
        where: { planId_asOf: { planId: active.id, asOf: dateOf(today) } },
      });
      review = (cached?.payload as unknown as Review | undefined) ?? null;
    }
    return {
      currency: org.currency,
      today,
      openPeriodStart: openStart,
      active,
      draft,
      tracking,
      /** Spending rolled up through buckets and categories, for a multi-level plan. */
      tree,
      signals,
      review,
      /** The plan is for a pay month that has since been closed. */
      needsRollover: !!active && active.periodStart < openStart,
      /** Old per-category budgets that can be imported as the first plan. */
      legacyBudgets: planCount === 0 ? legacyCount : 0,
    };
  }),

  /** Plan vs actual for past months, with categories that keep going over. */
  history: orgProcedure.query(async ({ ctx }) => {
    // Only months that are over: a plan swapped mid-month for the open month isn't history yet.
    const openStart = await openPeriodStart(ctx.db, ctx.organisationId);
    const plans = await ctx.db.budgetPlan.findMany({
      where: { organisationId: ctx.organisationId, status: "ARCHIVED", periodStart: { lt: dateOf(openStart) } },
      include: { lines: true },
      orderBy: [{ periodStart: "asc" }, { createdAt: "asc" }],
    });
    if (!plans.length) return { months: [], repeatOver: [] };
    // Keep one plan per month (the latest written), then ask for the spending those months cover.
    const byStart = new Map<string, (typeof plans)[number]>();
    for (const p of plans) byStart.set(dayOf(p.periodStart), p);
    const inputs = [...byStart.values()].map((p) => ({
      periodStart: dayOf(p.periodStart),
      expectedDays: p.expectedDays,
      expectedIncome: Number(p.expectedIncome),
      savingsTarget: Number(p.savingsTarget),
      lines: p.lines.map((l) => ({ category: l.category, limit: Number(l.limitAmount) })),
    }));
    const txns = await ctx.db.statementTransaction.findMany({
      where: { organisationId: ctx.organisationId, isExcluded: false, date: { gte: dateOf(inputs[0].periodStart) } },
      select: { date: true, type: true, amount: true, category: true },
    });
    return buildHistory(
      inputs,
      txns.map((t) => ({ date: dayOf(t.date), type: t.type as "DEBIT" | "CREDIT", category: t.category, amount: Number(t.amount) }))
    );
  }),

  /** Ask the model for a plan from the user's instructions. Saved as a DRAFT only. */
  generate: orgProcedure
    .input(
      z.object({
        instructions: z.string().trim().max(2000),
        /** Start from the live plan and change it, instead of from scratch. */
        adjust: z.boolean().default(false),
        expectedDays: z.number().int().min(7).max(62).default(30),
        /** Refuse instead of replacing a draft the user hasn't seen. */
        keepDraft: z.boolean().default(false),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const hasDraft = async (db: Db) =>
        input.keepDraft && (await db.budgetPlan.count({ where: { organisationId: ctx.organisationId, status: "DRAFT" } })) > 0;
      const draftExists = () =>
        new TRPCError({ code: "CONFLICT", message: "You already have a draft plan. Finish or discard it on the Budgets page." });
      if (await hasDraft(ctx.db)) throw draftExists();
      // A plan split into buckets is changed by the user, or by small edits in the chat. Drafting a
      // whole new flat plan would throw the structure away when it is confirmed.
      if (await ctx.db.budgetPlanGroup.count({ where: { plan: { organisationId: ctx.organisationId, status: "ACTIVE" } } })) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "Your plan is split by percentage. Choose Edit plan to change it, or ask in the chat, for example \"give groceries 3% more and take it from eating out\".",
        });
      }
      const today = localToday();
      const org = await ctx.db.organisation.findUniqueOrThrow({
        where: { id: ctx.organisationId },
        select: { currency: true },
      });
      const [pc, own, active] = await Promise.all([
        loadPlanContext(ctx.db, ctx.organisationId, org.currency, today),
        ownPfCategories(ctx.db, ctx.organisationId),
        input.adjust ? loadPlan(ctx.db, ctx.organisationId, { status: "ACTIVE" }) : null,
      ]);
      pc.expectedDays = input.expectedDays;
      const base = active
        ? { expectedIncome: active.expectedIncome, savingsTarget: active.savingsTarget, lines: active.lines.map((l) => ({ category: l.category, limit: l.limit, tier: l.tier })) }
        : null;

      let plan;
      try {
        plan = await proposePlan(getLlm(), pc, input.instructions, own, base);
      } catch (e) {
        aiError(e);
      }

      const openStart = await openPeriodStart(ctx.db, ctx.organisationId);
      const draft = await ctx.db.$transaction(async (tx) => {
        // The model took a while: a draft may have appeared in the meantime.
        if (await hasDraft(tx)) throw draftExists();
        await tx.budgetPlan.deleteMany({ where: { organisationId: ctx.organisationId, status: "DRAFT" } });
        return tx.budgetPlan.create({
          data: {
            organisationId: ctx.organisationId,
            periodStart: dateOf(openStart),
            expectedDays: input.expectedDays,
            instructions: input.instructions,
            expectedIncome: plan.expectedIncome,
            savingsTarget: plan.savingsTarget,
            summary: plan.summary || null,
            status: "DRAFT",
            source: "AI",
            lines: { create: linesCreate(plan.lines.map((l) => ({ ...l, rationale: l.rationale ?? null }))) },
          },
          include: { lines: true, groups: true },
        });
      });
      return { draft: dto(draft), notes: plan.notes };
    }),

  /**
   * Moves any flat plan (live or draft) to the percentage layout, keeping every limit as a fixed amount
   * under Essentials, Flexible and Discretionary. The Budget page only shows the percentage layout.
   */
  convertFlat: orgProcedure.mutation(async ({ ctx }) => {
    const plans = await ctx.db.budgetPlan.findMany({
      where: { organisationId: ctx.organisationId, status: { in: ["ACTIVE", "DRAFT"] }, groups: { none: {} } },
      include: { lines: true, groups: true },
    });
    for (const p of plans) await ctx.db.$transaction((tx) => splitFlatPlan(tx, p.id));
    return { converted: plans.length };
  }),

  /** Open the live plan for editing: a draft copy with the same buckets, categories and lines. */
  startEdit: orgProcedure.mutation(async ({ ctx }) => {
    const [active, openStart] = await Promise.all([
      loadPlan(ctx.db, ctx.organisationId, { status: "ACTIVE" }),
      openPeriodStart(ctx.db, ctx.organisationId),
    ]);
    if (!active) throw new TRPCError({ code: "NOT_FOUND", message: "There is no live plan to edit" });
    const parts = treeParts(active);
    const id = await ctx.db.$transaction(async (tx) => {
      await tx.budgetPlan.deleteMany({ where: { organisationId: ctx.organisationId, status: "DRAFT" } });
      const plan = await tx.budgetPlan.create({
        data: {
          organisationId: ctx.organisationId,
          periodStart: dateOf(openStart),
          expectedDays: active.expectedDays,
          instructions: active.instructions,
          expectedIncome: active.expectedIncome,
          savingsTarget: active.savingsTarget,
          summary: active.summary,
          status: "DRAFT",
          source: active.source,
        },
      });
      await writeTree(
        tx,
        plan.id,
        parts.groups,
        active.lines.map((l) => ({ category: l.category, limit: l.limit, tier: l.tier, rationale: l.rationale, maxPerWeek: l.maxPerWeek, groupKey: l.groupId, percent: l.percent }))
      );
      return plan.id;
    });
    return (await loadPlan(ctx.db, ctx.organisationId, { id }))!;
  }),

  /** A blank draft to fill in by hand (no AI needed). */
  startBlank: orgProcedure
    .input(z.object({ expectedIncome: money, savingsTarget: money.default(0), expectedDays: z.number().int().min(7).max(62).default(30) }))
    .mutation(async ({ ctx, input }) => {
      const openStart = await openPeriodStart(ctx.db, ctx.organisationId);
      const draft = await ctx.db.$transaction(async (tx) => {
        await tx.budgetPlan.deleteMany({ where: { organisationId: ctx.organisationId, status: "DRAFT" } });
        return tx.budgetPlan.create({
          data: {
            organisationId: ctx.organisationId,
            periodStart: dateOf(openStart),
            expectedDays: input.expectedDays,
            expectedIncome: input.expectedIncome,
            savingsTarget: input.savingsTarget,
            status: "DRAFT",
            source: "MANUAL",
          },
          include: { lines: true, groups: true },
        });
      });
      return dto(draft);
    }),

  /**
   * A draft split by percentages: buckets of income, categories inside them, and the
   * transaction categories that get tracked. Starts from the balanced split; every
   * number can be edited before the plan is confirmed.
   */
  startPercentPlan: orgProcedure
    .input(z.object({ expectedIncome: money.refine((n) => n > 0, "Enter your monthly income first"), expectedDays: z.number().int().min(7).max(62).default(30) }))
    .mutation(async ({ ctx, input }) => {
      const openStart = await openPeriodStart(ctx.db, ctx.organisationId);
      const t = balancedTemplate();
      const resolved = resolveTree(input.expectedIncome, t.groups, t.lines);
      const id = await ctx.db.$transaction(async (tx) => {
        await tx.budgetPlan.deleteMany({ where: { organisationId: ctx.organisationId, status: "DRAFT" } });
        const plan = await tx.budgetPlan.create({
          data: {
            organisationId: ctx.organisationId,
            periodStart: dateOf(openStart),
            expectedDays: input.expectedDays,
            expectedIncome: input.expectedIncome,
            savingsTarget: 0,
            instructions: "Split by percentage: living, growth, investing, giving and self-development.",
            status: "DRAFT",
            source: "MANUAL",
          },
        });
        await writeTree(tx, plan.id, resolved.groups, resolved.lines);
        return plan.id;
      });
      const draft = await loadPlan(ctx.db, ctx.organisationId, { id });
      return draft!;
    }),

  /** The user's edits to a draft (numbers, tiers, lines added or removed). */
  saveDraft: orgProcedure
    .input(
      z.object({
        id: z.string(),
        expectedIncome: money,
        savingsTarget: money,
        lines: z.array(lineInput).max(60),
        /** Buckets and categories of a multi-level plan; empty for a flat one. */
        groups: z.array(groupInput).max(40).default([]),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const draft = await ctx.db.budgetPlan.findFirst({
        where: { id: input.id, organisationId: ctx.organisationId, status: "DRAFT" },
        select: { id: true },
      });
      if (!draft) throw new TRPCError({ code: "NOT_FOUND", message: "Draft not found" });
      assertNoDuplicates(input.lines);
      const tree = resolveInput(input.expectedIncome, input.groups, input.lines, "draft");
      await ctx.db.$transaction(async (tx) => {
        const savingsTarget = input.savingsTarget;
        await tx.budgetPlan.update({
          where: { id: draft.id },
          data: { expectedIncome: input.expectedIncome, savingsTarget },
        });
        await writeTree(tx, draft.id, tree.groups, tree.lines);
      });
      return (await loadPlan(ctx.db, ctx.organisationId, { id: draft.id }))!;
    }),

  /** The user confirms a draft: it becomes the live plan, the previous one is archived. */
  activate: orgProcedure.input(z.object({ id: z.string() })).mutation(async ({ ctx, input }) => {
    const draft = await ctx.db.budgetPlan.findFirst({
      where: { id: input.id, organisationId: ctx.organisationId, status: "DRAFT" },
      include: { lines: true, groups: true },
    });
    if (!draft) throw new TRPCError({ code: "NOT_FOUND", message: "Draft not found" });
    assertStartable(
      draft.lines.map((l) => ({ limit: Number(l.limitAmount) })),
      Number(draft.savingsTarget),
      Number(draft.expectedIncome)
    );
    if (draft.groups.length) {
      const parts = treeParts(dto(draft));
      const check = resolveTree(Number(draft.expectedIncome), parts.groups, parts.lines);
      const problem = check.errors[0] ?? check.incomplete[0];
      if (problem) throw new TRPCError({ code: "BAD_REQUEST", message: problem });
    }
    await ctx.db.$transaction(async (tx) => {
      await splitFlatPlan(tx, draft.id); // a plan going live always has the percentage layout
      // Claim the draft first: if another confirm already took it, this one stops and changes nothing.
      const claimed = await tx.budgetPlan.updateMany({ where: { id: draft.id, status: "DRAFT" }, data: { status: "ACTIVE" } });
      if (!claimed.count) throw new TRPCError({ code: "CONFLICT", message: "This plan was already confirmed." });
      await tx.budgetPlan.updateMany({ where: { organisationId: ctx.organisationId, status: "ACTIVE", id: { not: draft.id } }, data: { status: "ARCHIVED" } });
    });
    return { success: true };
  }),

  /** Save (and optionally start) the plan edited in a chat panel, in one step. */
  applyPanel: orgProcedure
    .input(
      z.object({
        /** Fingerprint of the plan the panel was drawn from. */
        basis: z.string(),
        expectedIncome: money,
        savingsTarget: money,
        lines: z.array(lineInput).max(40),
        start: z.boolean(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertNoDuplicates(input.lines);
      if (input.start) assertStartable(input.lines, input.savingsTarget, input.expectedIncome);
      const openStart = await openPeriodStart(ctx.db, ctx.organisationId);
      await ctx.db.$transaction(
        async (tx) => {
          const { kind, plan, basis } = await planForEditing(tx, ctx.organisationId);
          if (basis !== input.basis) {
            throw new TRPCError({ code: "CONFLICT", message: "Your plan has changed since this was shown. Ask for the plan again to edit the current one." });
          }
          // The panel edits a flat list of lines; keep each surviving line's place in the tree.
          const oldGroups = plan ? await tx.budgetPlanGroup.findMany({ where: { planId: plan.id }, orderBy: { sortOrder: "asc" } }) : [];
          const oldLines = plan?.lines ?? [];
          const figures = { expectedIncome: input.expectedIncome, savingsTarget: input.savingsTarget };
          const draft =
            kind === "draft"
              ? await tx.budgetPlan.update({ where: { id: plan!.id }, data: figures })
              : await tx.budgetPlan.create({
                  data: {
                    ...figures,
                    organisationId: ctx.organisationId,
                    periodStart: dateOf(openStart),
                    expectedDays: plan?.expectedDays ?? 30,
                    status: "DRAFT",
                    source: "MANUAL",
                  },
                });
          const placed = input.lines.map((l) => {
            const old = oldLines.find((o) => categoryKey(o.category) === categoryKey(l.category));
            const stillPercent = old?.percent != null && Math.abs(Number(old.limitAmount) - l.limit) < 0.005;
            return { ...l, groupKey: old?.groupId ?? null, percent: stillPercent ? Number(old.percent) : null };
          });
          const keptGroups = oldGroups.map((g) => ({
            key: g.id,
            parentKey: g.parentId,
            name: g.name,
            percent: Number(g.percent),
            payFirst: g.payFirst,
          }));
          if (input.start && keptGroups.length) {
            const check = resolveTree(input.expectedIncome, keptGroups, placed.map((l) => ({ ...l, groupKey: l.groupKey, tier: l.tier })));
            const problem = check.errors[0] ?? check.incomplete[0];
            if (problem) throw new TRPCError({ code: "BAD_REQUEST", message: problem });
          }
          await writeTree(tx, draft.id, keptGroups, placed);
          if (input.start) {
            await splitFlatPlan(tx, draft.id);
            await tx.budgetPlan.updateMany({ where: { organisationId: ctx.organisationId, status: "ACTIVE" }, data: { status: "ARCHIVED" } });
            await tx.budgetPlan.update({ where: { id: draft.id }, data: { status: "ACTIVE" } });
          }
        },
        // Two panels saving at once must not both pass the fingerprint check.
        { isolationLevel: "Serializable" }
      );
      return { started: input.start };
    }),

  /**
   * Spending filed under a category the plan doesn't track ("Petrol" while the plan tracks "Fuel & Gas")
   * is moved into one it does, for this pay month, so the budget counts it.
   */
  moveSpending: orgProcedure
    .input(z.object({ from: z.string().min(1).max(100), to: z.string().min(1).max(100) }))
    .mutation(async ({ ctx, input }) => {
      const active = await loadPlan(ctx.db, ctx.organisationId, { status: "ACTIVE" });
      if (!active) throw new TRPCError({ code: "NOT_FOUND", message: "There is no live plan" });
      const key = (c: string) => c.trim().toLowerCase();
      const target = active.lines.find((l) => key(l.category) === key(input.to));
      if (!target) throw new TRPCError({ code: "BAD_REQUEST", message: `"${input.to}" isn't a category your plan tracks. Add it to the plan first.` });
      if (key(input.from) === key(input.to)) throw new TRPCError({ code: "BAD_REQUEST", message: "That is already the category it is tracked in." });
      const rows = await ctx.db.statementTransaction.findMany({
        where: { organisationId: ctx.organisationId, type: "DEBIT", date: { gte: dateOf(active.periodStart), lte: dateOf(localToday()) } },
        select: { id: true, category: true },
      });
      const ids = rows.filter((r) => key(r.category) === key(input.from)).map((r) => r.id);
      if (!ids.length) return { moved: 0 };
      const r = await ctx.db.statementTransaction.updateMany({
        where: { organisationId: ctx.organisationId, id: { in: ids } },
        data: { category: target.category, needsCategory: false },
      });
      return { moved: r.count };
    }),

  discardDraft: orgProcedure.input(z.object({ id: z.string() })).mutation(async ({ ctx, input }) => {
    const r = await ctx.db.budgetPlan.deleteMany({ where: { id: input.id, organisationId: ctx.organisationId, status: "DRAFT" } });
    if (!r.count) throw new TRPCError({ code: "NOT_FOUND", message: "Draft not found" });
    return { success: true };
  }),

  /** The month was closed: carry the live plan into the new pay month unchanged. */
  rollOver: orgProcedure
    .input(
      z
        .object({
          /** New expected income for the month; the plan is re-fitted if its limits no longer fit. */
          expectedIncome: money.optional(),
          /** Carry unspent money forward and take back overspending on flexible lines. */
          carry: z.boolean().default(false),
        })
        .default({ carry: false })
    )
    .mutation(async ({ ctx, input }) => {
      const [active, openStart] = await Promise.all([
        loadPlan(ctx.db, ctx.organisationId, { status: "ACTIVE" }),
        openPeriodStart(ctx.db, ctx.organisationId),
      ]);
      if (!active) throw new TRPCError({ code: "NOT_FOUND", message: "There is no live plan" });
      if (active.periodStart >= openStart) return { success: true, notes: [] as string[] };

      const notes: string[] = [];
      const income = input.expectedIncome ?? active.expectedIncome;
      // A percentage plan follows income: the limits are worked out again for the new month.
      const parts = treeParts(active);
      // Fixed amounts don't follow income, so a main category that can no longer hold the ones it already has
      // is made bigger first. Then every percentage line is worked out against the final groups.
      const grown = active.groups.length ? growToHoldFixed(income, parts.groups, parts.lines) : null;
      const groupsNow = grown ? grown.groups : parts.groups;
      if (grown?.raised.length) notes.push(`${grown.raised.join(", ")} ${grown.raised.length === 1 ? "was" : "were"} made bigger so the fixed amounts inside still fit.`);
      const resolvedNow = active.groups.length ? resolveTree(income, groupsNow, parts.lines) : null;
      const fitted = resolvedNow ? resolvedNow.lines : null;
      let lines = active.lines.map((l, i) => ({ ...l, limit: fitted ? fitted[i].limit : l.limit }));
      const fittedLimits = lines.map((l) => l.limit);
      if (input.carry) {
        const txns = await ctx.db.statementTransaction.findMany({
          where: {
            organisationId: ctx.organisationId,
            isExcluded: false,
            type: "DEBIT",
            date: { gte: dateOf(active.periodStart), lt: dateOf(openStart) },
          },
          select: { category: true, amount: true },
        });
        const spent = new Map<string, number>();
        for (const t of txns) {
          const k = categoryKey(t.category);
          spent.set(k, (spent.get(k) ?? 0) + Number(t.amount));
        }
        const carried = carryOver(lines, spent);
        lines = lines.map((l, i) => ({ ...l, limit: carried.lines[i].limit }));
        notes.push(...carried.notes);
        if (resolvedNow) {
          // A leftover can only be carried into a category that has room for it: the plan's percentages
          // are not stretched to make space.
          const amountOf = (key: string) => resolvedNow.groups.find((g) => g.key === key)?.amount ?? 0;
          const roomIn = (key: string) =>
            amountOf(key) -
            resolvedNow.groups.filter((g) => g.parentKey === key).reduce((t, g) => t + g.amount, 0) -
            fitted!.reduce((t, l, i) => (l.groupKey === key ? t + fittedLimits[i] : t), 0);
          const granted = new Map<string, number>();
          lines = lines.map((l, i) => {
            const extra = l.limit - fittedLimits[i];
            if (extra <= 0.005 || !l.groupId) return l;
            const allowed = Math.min(extra, Math.max(0, roomIn(l.groupId) - (granted.get(l.groupId) ?? 0)));
            granted.set(l.groupId, (granted.get(l.groupId) ?? 0) + allowed);
            if (allowed < extra - 0.005) {
              const r = (n: number) => Math.round(n * 100) / 100;
              notes.push(`${l.category}: ${r(allowed)} of the ${r(extra)} left over fits in its category, so the rest isn't carried.`);
            }
            return { ...l, limit: fittedLimits[i] + allowed };
          });
        }
      }

      const room = income - active.savingsTarget;
      const total = lines.reduce((s, l) => s + l.limit, 0);
      if (total > room + 0.005) {
        // Scale the non-essential lines down so the plan still fits; essentials stay put.
        const fixed = lines.filter((l) => l.tier === "ESSENTIAL").reduce((s, l) => s + l.limit, 0);
        const flex = total - fixed;
        const factor = flex > 0 ? Math.max(0, (room - fixed) / flex) : 1;
        lines = lines.map((l) => (l.tier === "ESSENTIAL" ? l : { ...l, limit: Math.round(l.limit * factor * 100) / 100 }));
        notes.push(
          fixed > room + 0.005
            ? `Your essential lines alone (${Math.round(fixed * 100) / 100}) are more than income after savings (${Math.round(room * 100) / 100}). Raise income or lower the savings target.`
            : "The limits were above your income after savings, so flexible lines were scaled down to fit."
        );
      }
      if (input.expectedIncome != null && input.expectedIncome !== active.expectedIncome) {
        notes.unshift(`Income set to ${input.expectedIncome}.`);
      }

      // A line the carry-over or the fit-to-income changed is a fixed amount from now on.
      const next = lines.map((l, i) => ({
        ...l,
        groupKey: l.groupId,
        percent: l.percent != null && Math.abs(l.limit - fittedLimits[i]) < 0.005 ? l.percent : null,
      }));
      const nextGroups = groupsNow;
      if (nextGroups.length) {
        const check = resolveTree(income, nextGroups, next);
        const problem = check.errors[0] ?? check.incomplete[0];
        if (problem) {
          throw new TRPCError({ code: "BAD_REQUEST", message: `${problem}. Edit the plan or raise the income, then use it again.` });
        }
        check.lines.forEach((l, i) => (next[i].limit = l.limit));
      }

      await ctx.db.$transaction(async (tx) => {
        // Only the call that finds this plan still live may replace it; a second one at the same time is stopped.
        const retired = await tx.budgetPlan.updateMany({ where: { id: active.id, status: "ACTIVE" }, data: { status: "ARCHIVED" } });
        if (!retired.count) throw new TRPCError({ code: "CONFLICT", message: "This plan was already moved on to the new month." });
        const plan = await tx.budgetPlan.create({
          data: {
            organisationId: ctx.organisationId,
            periodStart: dateOf(openStart),
            expectedDays: active.expectedDays,
            instructions: active.instructions,
            expectedIncome: income,
            savingsTarget: active.savingsTarget,
            summary: active.summary,
            status: "ACTIVE",
            source: active.source,
          },
        });
        await writeTree(tx, plan.id, nextGroups, next);
      });
      return { success: true, notes };
    }),

  /** Turn the old per-category budgets into the first plan (once). */
  importLegacy: orgProcedure.mutation(async ({ ctx }) => {
    if (await ctx.db.budgetPlan.count({ where: { organisationId: ctx.organisationId } })) return { imported: 0 };
    const legacy = await ctx.db.budget.findMany({ where: { organisationId: ctx.organisationId, isArchived: false } });
    if (!legacy.length) return { imported: 0 };
    const openStart = await openPeriodStart(ctx.db, ctx.organisationId);
    const byCat = new Map<string, number>();
    for (const b of legacy) {
      const k = b.category.trim();
      byCat.set(k, (byCat.get(k) ?? 0) + monthlyEquivalent(Number(b.limitAmount), b.period));
    }
    const total = [...byCat.values()].reduce((s, n) => s + n, 0);
    await ctx.db.$transaction(async (tx) => {
      const imported = await tx.budgetPlan.create({
        data: {
          organisationId: ctx.organisationId,
          periodStart: dateOf(openStart),
          instructions: "Imported from your earlier category budgets.",
          // The old budgets never recorded income, so the plan has to hold at least their total.
          expectedIncome: Math.round(total * 100) / 100,
          status: "ACTIVE",
          source: "LEGACY",
          lines: {
            create: [...byCat.entries()].map(([category, limit], i) => ({
              category,
              limitAmount: Math.round(limit * 100) / 100,
              tier: "FLEXIBLE" as const,
              sortOrder: i,
            })),
          },
        },
      });
      await splitFlatPlan(tx, imported.id);
      // Their categories live on in the plan, so the old rows are put away, not deleted.
      await tx.budget.updateMany({ where: { organisationId: ctx.organisationId, isArchived: false }, data: { isArchived: true } });
    });
    return { imported: byCat.size };
  }),

  /** The model's read of the month so far. Cached per day; `refresh` asks again. */
  review: orgProcedure.input(z.object({ refresh: z.boolean().default(false) })).mutation(async ({ ctx, input }) => {
    const today = localToday();
    const active = await loadPlan(ctx.db, ctx.organisationId, { status: "ACTIVE" });
    if (!active) throw new TRPCError({ code: "NOT_FOUND", message: "Start a plan first" });
    const asOf = dateOf(today);
    if (!input.refresh) {
      const cached = await ctx.db.budgetReview.findUnique({ where: { planId_asOf: { planId: active.id, asOf } } });
      if (cached) return cached.payload as unknown as Review;
    }
    const org = await ctx.db.organisation.findUniqueOrThrow({ where: { id: ctx.organisationId }, select: { currency: true } });
    const { rows, incomeSoFar } = await spendRows(ctx.db, ctx.organisationId, active.periodStart);
    const plan = toInput(active);
    const tracking = trackPlan(plan, rows, today, incomeSoFar);
    if (!tracking.totals.spent) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "There's no spending in this month yet, so there is nothing to review." });
    }
    let review: Review;
    try {
      review = await reviewMonth(getLlm(), plan, tracking, spendingSignals(plan, rows, today), active.instructions, org.currency);
    } catch (e) {
      aiError(e);
    }
    const payload = review as unknown as Prisma.InputJsonValue;
    await ctx.db.budgetReview.upsert({
      where: { planId_asOf: { planId: active.id, asOf } },
      create: { organisationId: ctx.organisationId, planId: active.id, asOf, payload },
      update: { payload, createdAt: new Date() },
    });
    return review;
  }),
});
