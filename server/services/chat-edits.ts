// What a user may change on an approval card before approving it. Only these fields
// can ever be altered, whatever the client sends.
import type { EditableField } from "@/lib/a2ui/catalog";

type Args = Record<string, unknown>;

const budgetsOf = (args: Args) => (Array.isArray(args.budgets) ? (args.budgets as Args[]) : []);

export function editableFields(tool: string, args: Args): EditableField[] {
  if (tool === "add_pf_transaction") {
    return [
      { key: "merchantName", label: "Merchant", type: "text", value: String(args.merchantName ?? "") },
      { key: "amount", label: "Amount", type: "number", value: String(args.amount ?? "") },
      { key: "category", label: "Category", type: "category", value: String(args.category ?? "") },
      { key: "date", label: "Date", type: "date", value: String(args.date ?? "") },
    ];
  }
  if (tool === "set_budget") {
    return [
      { key: "category", label: "Category", type: "category", value: String(args.category ?? "") },
      { key: "limitAmount", label: "Monthly limit", type: "number", value: String(args.limitAmount ?? "") },
    ];
  }
  if (tool === "set_budget_share" || tool === "add_budget_line" || tool === "add_budget_group") {
    // Whichever of the two the model chose is what can be corrected.
    return args.amount !== undefined && args.amount !== null && args.amount !== ""
      ? [{ key: "amount", label: "Fixed amount", type: "number" as const, value: String(args.amount) }]
      : [{ key: "percent", label: "Share (%)", type: "number" as const, value: String(args.percent ?? "") }];
  }
  if (tool === "set_budgets") {
    return budgetsOf(args).map((b, i) => ({
      key: `limit:${i}`,
      label: String(b.category ?? `Budget ${i + 1}`),
      type: "number" as const,
      value: String(b.limitAmount ?? ""),
    }));
  }
  return [];
}

/** The args with the user's changes applied, or the reason a change can't be accepted. */
export function applyEdits(
  tool: string,
  args: Args,
  edits: Record<string, string>
): { args: Args } | { error: string } {
  const fields = new Map(editableFields(tool, args).map((f) => [f.key, f]));
  const next: Args = { ...args };
  if (tool === "set_budgets") next.budgets = budgetsOf(args).map((b) => ({ ...b }));

  for (const [key, raw] of Object.entries(edits)) {
    const field = fields.get(key);
    if (!field) return { error: `"${key}" can't be changed here.` };
    const text = String(raw).trim();
    let value: string | number = text;
    if (field.type === "number") {
      value = Number(text);
      if (!text || !Number.isFinite(value) || value <= 0 || value > 1e12) {
        return { error: `${field.label} must be an amount above zero.` };
      }
      value = Math.round(value * 100) / 100;
    } else if (field.type === "date") {
      const real = /^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(Date.parse(`${text}T00:00:00Z`));
      if (!real) return { error: "Pick a valid date." };
    } else if (!text || text.length > 120) {
      return { error: `${field.label} can't be empty or longer than 120 characters.` };
    }
    if (key.startsWith("limit:")) (next.budgets as Args[])[Number(key.slice(6))]!.limitAmount = value;
    else next[key] = value;
  }
  return { args: next };
}

/**
 * A stored card as the client sees it: a pending one lists what can be corrected,
 * and the raw args stay on the server. No imports from the action runner, so the
 * chat router can use this without an import loop.
 */
export function withEditable<T extends { tool: string; status: string; args?: unknown }>(row: T) {
  const { args, ...card } = row;
  const editable = row.status === "PENDING" && args ? editableFields(row.tool, args as Args) : [];
  return { ...card, ...(editable.length ? { editable } : {}) };
}
