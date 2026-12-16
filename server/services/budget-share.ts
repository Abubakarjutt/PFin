// Small edits to a multi-level plan: change one bucket, category or tracked line's share,
// add a tracked category, or remove one. This is what the chat assistant is allowed to do
// to a plan — it never drafts or replaces the whole thing. Every edit is checked with the
// same rules the editor uses, so a change either leaves a valid plan or is refused with the
// reason.
//
// applyShareOp is pure; changeBudgetShare applies it to the live plan in the database.
import type { Prisma, PrismaClient } from "@prisma/client";
import {
  resolveTree,
  type TreeGroupInput,
  type TreeLineInput,
} from "@/server/services/budget-tree";

const round2 = (n: number) => Math.round(n * 100) / 100;
const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** A request the plan can't take; the message is written for the person (or model) who asked. */
export class ShareError extends Error {}

export type ShareOp =
  | { kind: "set"; name: string; percent?: number; amount?: number; takeFrom?: string }
  | { kind: "add"; category: string; group: string; percent?: number; amount?: number; takeFrom?: string }
  | { kind: "remove"; category: string }
  | { kind: "rename"; name: string; newName: string }
  /** A new main category (no parent) or subcategory, holding its first tracked category. */
  | { kind: "addGroup"; name: string; parent?: string; category: string; percent: number; takeFrom?: string };

export interface TreeParts {
  income: number;
  groups: TreeGroupInput[];
  lines: TreeLineInput[];
}

export interface ShareChange {
  name: string;
  level: "bucket" | "category" | "line";
  renamedFrom?: string;
  before: { percent: number | null; amount: number } | null;
  after: { percent: number | null; amount: number } | null;
}

type Node = { type: "group"; g: TreeGroupInput } | { type: "line"; l: TreeLineInput };
const nameOf = (n: Node) => (n.type === "group" ? n.g.name : n.l.category);

function allNodes(p: Pick<TreeParts, "groups" | "lines">): Node[] {
  return [
    ...p.groups.map((g): Node => ({ type: "group", g })),
    ...p.lines.map((l): Node => ({ type: "line", l })),
  ];
}

/** A bucket, category or line by name: case and punctuation don't matter, a unique part of the name will do. */
function find(p: Pick<TreeParts, "groups" | "lines">, wanted: string, only?: "group" | "line"): Node {
  const k = key(wanted);
  const nodes = allNodes(p).filter((n) => !only || n.type === only);
  const exact = nodes.filter((n) => key(nameOf(n)) === k);
  const hits = exact.length ? exact : k.length >= 3 ? nodes.filter((n) => key(nameOf(n)).includes(k)) : [];
  if (hits.length === 1) return hits[0];
  const names = nodes.map(nameOf).join(", ");
  if (hits.length > 1) throw new ShareError(`"${wanted}" matches more than one thing in your plan (${hits.map(nameOf).join(", ")}). Use the full name.`);
  throw new ShareError(`Couldn't find "${wanted}" in your plan. It has: ${names}.`);
}

const parentOf = (n: Node) => (n.type === "group" ? n.g.parentKey : n.l.groupKey);
const levelOf = (n: Node): ShareChange["level"] => (n.type === "line" ? "line" : n.g.parentKey ? "category" : "bucket");

function snapshot(p: TreeParts) {
  const r = resolveTree(p.income, p.groups, p.lines);
  return {
    r,
    of(n: Node): { percent: number | null; amount: number } | null {
      if (n.type === "group") {
        const g = r.groups.find((x) => x.key === n.g.key);
        return g ? { percent: g.percent, amount: g.amount } : null;
      }
      const l = r.lines.find((x) => key(x.category) === key(n.l.category));
      return l ? { percent: l.percent, amount: l.limit } : null;
    },
  };
}

function shareFrom(op: { percent?: number; amount?: number }): { percent: number | null; amount: number | null } {
  const { percent, amount } = op;
  if (percent === undefined && amount === undefined) throw new ShareError("Give either a percent or an amount.");
  if (percent !== undefined && !(Number.isFinite(percent) && percent >= 0 && percent <= 100)) throw new ShareError("A percent must be between 0 and 100.");
  if (amount !== undefined && !(Number.isFinite(amount) && amount >= 0 && amount <= 1e9)) throw new ShareError("An amount can't be negative.");
  return { percent: percent ?? null, amount: percent === undefined ? (amount ?? null) : null };
}

/** Move `delta` percentage points off a sibling that sits alongside `node`. */
function takeFromSibling(parts: TreeParts, node: Node, siblingName: string, delta: number): Node {
  const sib = find(parts, siblingName);
  if (sib === node || nameOf(sib) === nameOf(node)) throw new ShareError("Take the share from a different category.");
  if (parentOf(sib) !== parentOf(node)) {
    throw new ShareError(`"${nameOf(sib)}" isn't alongside "${nameOf(node)}" — take share from something in the same group.`);
  }
  const current = sib.type === "group" ? sib.g.percent : sib.l.percent;
  if (current == null) throw new ShareError(`"${nameOf(sib)}" is a fixed amount, not a share, so nothing can be taken from it.`);
  const next = round2(current - delta);
  if (next < 0) throw new ShareError(`"${nameOf(sib)}" only has ${current}%, so it can't give up ${round2(delta)}%.`);
  if (sib.type === "group") sib.g.percent = next;
  else sib.l.percent = next;
  return sib;
}

export function applyShareOp(input: TreeParts, op: ShareOp): TreeParts & { changes: ShareChange[] } {
  // Work on copies: a refused edit must leave the caller's plan alone.
  const parts: TreeParts = {
    income: input.income,
    groups: input.groups.map((g) => ({ ...g })),
    lines: input.lines.map((l) => ({ ...l })),
  };
  const before = snapshot(parts);
  const touched: { node: Node; was: ShareChange["before"] }[] = [];
  let renamedFrom: string | undefined;
  let added: { node: Node } | undefined;
  const touch = (node: Node) => touched.push({ node, was: before.of(node) });

  if (op.kind === "set") {
    const node = find(parts, op.name);
    const share = shareFrom(op);
    if (node.type === "group") {
      if (share.percent === null) throw new ShareError(`"${node.g.name}" is a ${node.g.parentKey ? "subcategory" : "main category"}, so it is set by percentage. Give a percent.`);
      touch(node);
      const delta = share.percent - node.g.percent;
      node.g.percent = share.percent;
      if (op.takeFrom) {
        const sib = takeFromSibling(parts, node, op.takeFrom, delta);
        touched.push({ node: sib, was: before.of(sib) });
      }
    } else {
      touch(node);
      const old = node.l.percent;
      node.l.percent = share.percent;
      if (share.amount !== null) node.l.limit = share.amount;
      if (op.takeFrom) {
        if (share.percent === null || old === null) throw new ShareError("Taking share from another category only works between percentages.");
        const sib = takeFromSibling(parts, node, op.takeFrom, share.percent - old);
        touched.push({ node: sib, was: before.of(sib) });
      }
    }
  } else if (op.kind === "add") {
    const dupe = parts.lines.find((l) => key(l.category) === key(op.category));
    if (dupe) {
      const under = parts.groups.find((g) => g.key === dupe.groupKey)?.name;
      throw new ShareError(`"${dupe.category}" is already in your plan${under ? ` under "${under}"` : ""}. Change its share instead.`);
    }
    const parent = find(parts, op.group, "group");
    const share = shareFrom(op);
    const line: TreeLineInput = {
      category: op.category.trim(),
      groupKey: (parent as Extract<Node, { type: "group" }>).g.key,
      percent: share.percent,
      limit: share.amount ?? 0,
      tier: "FLEXIBLE",
    };
    parts.lines.push(line);
    const node: Node = { type: "line", l: line };
    if (op.takeFrom) {
      if (share.percent === null) throw new ShareError("Taking share from another category only works for a percentage.");
      const sib = takeFromSibling(parts, node, op.takeFrom, share.percent);
      touched.push({ node: sib, was: before.of(sib) });
    }
    touched.unshift({ node, was: null });
  } else if (op.kind === "rename") {
    const node = find(parts, op.name, "group");
    const next = op.newName.trim();
    if (!next || next.length > 60) throw new ShareError("The new name must be 1 to 60 characters.");
    touch(node);
    const oldName = nameOf(node);
    (node as Extract<Node, { type: "group" }>).g.name = next;
    renamedFrom = oldName;
  } else if (op.kind === "addGroup") {
    const name = op.name.trim();
    if (!name || name.length > 60) throw new ShareError("The new category's name must be 1 to 60 characters.");
    if (!(Number.isFinite(op.percent) && op.percent > 0 && op.percent <= 100)) throw new ShareError("A new category needs a percent between 0 and 100.");
    if (!op.category.trim()) throw new ShareError("A new category needs a first tracked category to hold, so it isn't empty.");
    const dupe = parts.lines.find((l) => key(l.category) === key(op.category));
    if (dupe) throw new ShareError(`"${dupe.category}" is already in your plan. Change its share instead.`);
    let parentKey: string | null = null;
    if (op.parent) {
      const parent = find(parts, op.parent, "group") as Extract<Node, { type: "group" }>;
      if (parent.g.parentKey) throw new ShareError(`"${parent.g.name}" is a subcategory. A new category can only go inside a main category (or be a main category itself).`);
      parentKey = parent.g.key;
    }
    const group: TreeGroupInput = { key: `new-${parts.groups.length}`, parentKey, name, percent: op.percent, payFirst: false };
    parts.groups.push(group);
    parts.lines.push({ category: op.category.trim(), groupKey: group.key, percent: 100, limit: 0, tier: "FLEXIBLE" });
    const node: Node = { type: "group", g: group };
    if (op.takeFrom) {
      const sib = takeFromSibling(parts, node, op.takeFrom, op.percent);
      touched.push({ node: sib, was: before.of(sib) });
    }
    touched.unshift({ node, was: null });
    added = { node: { type: "line", l: parts.lines[parts.lines.length - 1] } as Node };
  } else {
    const node = find(parts, op.category);
    if (node.type !== "line") throw new ShareError(`"${op.category}" isn't a tracked category — only tracked categories can be removed.`);
    touched.push({ node, was: before.of(node) });
    parts.lines = parts.lines.filter((l) => l !== node.l);
  }

  const after = snapshot(parts);
  const problem = after.r.errors[0] ?? after.r.incomplete[0];
  if (problem) throw new ShareError(problem);

  const changes = touched.map(({ node, was }): ShareChange => ({
    name: nameOf(node),
    level: levelOf(node),
    ...(renamedFrom && node === touched[0].node ? { renamedFrom } : {}),
    before: was,
    after: op.kind === "remove" && node === touched[0].node ? null : after.of(node),
  }));
  if (added) changes.push({ name: nameOf(added.node), level: "line", before: null, after: after.of(added.node) });
  return { ...parts, lines: after.r.lines, changes };
}

// ─── The live plan ─────────────────────────────────────────────────────────────────────

/** Apply one edit to the live plan, in place. Throws ShareError when it can't be done. */
export async function changeBudgetShare(db: PrismaClient, organisationId: string, op: ShareOp) {
  const plan = await db.budgetPlan.findFirst({
    where: { organisationId, status: "ACTIVE" },
    include: { lines: true, groups: true },
    orderBy: { createdAt: "desc" },
  });
  if (!plan) throw new ShareError("You don't have a live budget plan yet. Start one on the Budget page first.");
  if (!plan.groups.length) {
    throw new ShareError("Your plan isn't split into main categories, so it has no shares to change. Use set_budget to change a category's limit.");
  }

  const income = Number(plan.expectedIncome);
  const groups: TreeGroupInput[] = [...plan.groups]
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((g) => ({ key: g.id, parentKey: g.parentId, name: g.name, percent: Number(g.percent), payFirst: g.payFirst }));
  const lines: TreeLineInput[] = [...plan.lines]
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((l) => ({ category: l.category, groupKey: l.groupId, percent: l.percent == null ? null : Number(l.percent), limit: Number(l.limitAmount), tier: l.tier }));

  const result = applyShareOp({ income, groups, lines }, op);

  await db.$transaction(async (tx: Prisma.TransactionClient) => {
    const ids = new Map<string, string>(); // new groups get their real id here
    let groupOrder = plan.groups.length;
    // Main categories first, so a subcategory can point at its parent.
    for (const g of [...result.groups].sort((a, b) => Number(!!a.parentKey) - Number(!!b.parentKey))) {
      const was = groups.find((x) => x.key === g.key);
      if (!was) {
        const row = await tx.budgetPlanGroup.create({
          data: { planId: plan.id, parentId: g.parentKey ? (ids.get(g.parentKey) ?? g.parentKey) : null, name: g.name, percent: g.percent, payFirst: g.payFirst, sortOrder: groupOrder++ },
        });
        ids.set(g.key, row.id);
      } else if (was.percent !== g.percent || was.name !== g.name) {
        await tx.budgetPlanGroup.update({ where: { id: g.key }, data: { percent: g.percent, name: g.name } });
      }
    }
    const kept = new Set(result.lines.map((l) => key(l.category)));
    for (const l of plan.lines) {
      if (!kept.has(key(l.category))) await tx.budgetPlanLine.delete({ where: { id: l.id } });
    }
    let order = plan.lines.length;
    for (const l of result.lines) {
      const old = plan.lines.find((x) => key(x.category) === key(l.category));
      if (old) {
        // Group amounts move with income and percentages, so every percent line is refreshed.
        await tx.budgetPlanLine.update({ where: { id: old.id }, data: { limitAmount: l.limit, percent: l.percent } });
      } else {
        await tx.budgetPlanLine.create({
          data: { planId: plan.id, category: l.category, limitAmount: l.limit, percent: l.percent, groupId: l.groupKey ? (ids.get(l.groupKey) ?? l.groupKey) : null, tier: l.tier, sortOrder: order++ },
        });
      }
    }
  });
  return result.changes;
}

// ─── From a chat call ──────────────────────────────────────────────────────────────────

export const SHARE_TOOLS = ["set_budget_share", "add_budget_line", "remove_budget_line", "rename_budget_group", "add_budget_group"] as const;

const text = (v: unknown) => String(v ?? "").trim();
function optNumber(v: unknown, label: string): number | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  const n = Number(String(v).replace(/[%,\s]/g, ""));
  if (!Number.isFinite(n)) throw new ShareError(`${label} must be a number.`);
  return n;
}

/** The edit a chat call asks for, or a ShareError saying what is missing. */
export function shareOpFromCall(tool: string, args: Record<string, unknown>): ShareOp {
  const takeFrom = text(args.takeFrom) || undefined;
  if (tool === "set_budget_share") {
    if (!text(args.name)) throw new ShareError("name is required: the main category, subcategory or tracked category to change.");
    return { kind: "set", name: text(args.name), percent: optNumber(args.percent, "percent"), amount: optNumber(args.amount, "amount"), takeFrom };
  }
  if (tool === "add_budget_line") {
    if (!text(args.category) || !text(args.group)) throw new ShareError("category and group are required: what to track, and the main category or subcategory to put it in.");
    return { kind: "add", category: text(args.category), group: text(args.group), percent: optNumber(args.percent, "percent"), amount: optNumber(args.amount, "amount"), takeFrom };
  }
  if (tool === "rename_budget_group") {
    if (!text(args.name) || !text(args.newName)) throw new ShareError("name and newName are required: the main category or subcategory, and what to call it.");
    return { kind: "rename", name: text(args.name), newName: text(args.newName) };
  }
  if (tool === "add_budget_group") {
    const percent = optNumber(args.percent, "percent");
    if (!text(args.name) || !text(args.category) || percent === undefined) {
      throw new ShareError("name, category and percent are required: the new category's name, the first spending category it tracks, and its share.");
    }
    return { kind: "addGroup", name: text(args.name), parent: text(args.parent) || undefined, category: text(args.category), percent, takeFrom };
  }
  if (tool === "remove_budget_line") {
    if (!text(args.category)) throw new ShareError("category is required: the tracked category to remove.");
    return { kind: "remove", category: text(args.category) };
  }
  throw new ShareError(`Unknown budget tool "${tool}".`);
}

const num = (n: number) => String(round2(n));
/** "Food & Dining 22% → 25% (15400 → 17500)" for the confirmation line. */
export function describeChange(c: ShareChange): string {
  const share = (x: { percent: number | null; amount: number }) => (x.percent == null ? num(x.amount) : `${num(x.percent)}%`);
  if (c.renamedFrom) return `${c.renamedFrom} renamed to ${c.name}`;
  if (!c.before && c.after) return `${c.name} added at ${share(c.after)} (${num(c.after.amount)})`;
  if (c.before && !c.after) return `${c.name} removed (was ${num(c.before.amount)})`;
  if (c.before && c.after) return `${c.name} ${share(c.before)} → ${share(c.after)} (${num(c.before.amount)} → ${num(c.after.amount)})`;
  return c.name;
}
