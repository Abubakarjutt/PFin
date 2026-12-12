// Trivio's A2UI catalog: the only components a chat panel may use, and the shape of the
// data each one takes. The app builds every message itself from the user's own figures;
// the model never writes UI. Shared by the server (which validates) and the renderer.
import { z } from "zod";

export const A2UI_VERSION = "1.0";
export const CATALOG_ID = "trivio:chat/v1";

const amount = z.number().finite();
const status = z.enum(["ON_TRACK", "WATCH", "OVER"]);

const editableField = z.object({
  key: z.string(),
  label: z.string(),
  type: z.enum(["text", "number", "date", "category"]),
  value: z.string(),
});
export type EditableField = z.infer<typeof editableField>;

export const componentData = {
  BudgetOverview: z.object({
    /** The day the figures were read, YYYY-MM-DD. */
    asOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    currency: z.string(),
    safePerDay: amount.nullable(),
    status,
    dayNumber: z.number().int(),
    expectedDays: z.number().int(),
    daysLeft: z.number().int(),
    spent: amount,
    planned: amount,
    lines: z.array(z.object({ category: z.string(), spent: amount, limit: amount, status })),
  }),
  SpendingBreakdown: z.object({
    currency: z.string(),
    period: z.string(),
    spent: amount,
    income: amount,
    items: z.array(z.object({ name: z.string(), total: amount, sharePct: z.number(), count: z.number().int() })),
    otherItems: z.number().int(),
  }),
  /** A proposed change the user can correct before approving it. */
  ProposalForm: z.object({
    actionId: z.string(),
    title: z.string(),
    warning: z.string().optional(),
    fields: z.array(editableField),
    /** Shown but not editable. */
    details: z.array(z.object({ label: z.string(), value: z.string() })),
  }),
  /** The month's plan, editable. Saved only by the user's buttons. */
  PlanBuilder: z.object({
    basis: z.string(),
    kind: z.enum(["draft", "active", "new"]),
    currency: z.string(),
    income: amount,
    savings: amount,
    lines: z.array(
      z.object({
        category: z.string(),
        limit: amount,
        tier: z.enum(["ESSENTIAL", "FLEXIBLE", "DISCRETIONARY"]),
        rationale: z.string().nullable(),
        maxPerWeek: z.number().int().nullable(),
      })
    ),
  }),
  /** Transactions waiting for a category. */
  FixCategories: z.object({
    currency: z.string(),
    /** All that are waiting; the list shows the newest few. */
    total: z.number().int(),
    rows: z.array(
      z.object({
        id: z.string(),
        title: z.string(),
        date: z.string(),
        amount,
        income: z.boolean(),
        /** Who "always use this category" would apply to, when that can be remembered. */
        rememberLabel: z.string().nullable(),
      })
    ),
  }),
  /** Recurring payments due within 30 days. */
  BillsDue: z.object({
    currency: z.string(),
    rows: z.array(z.object({ id: z.string(), name: z.string(), amount, dueDate: z.string(), overdue: z.boolean() })),
  }),
  Notice: z.object({
    title: z.string(),
    body: z.string(),
    /** An in-app page only. */
    href: z.string().regex(/^\/[a-z/-]*$/).optional(),
    linkLabel: z.string().optional(),
  }),
} as const;

export type ComponentName = keyof typeof componentData;
export type ComponentData<N extends ComponentName> = z.infer<(typeof componentData)[N]>;

/** One panel as saved with a chat reply. */
export interface ChatSurfaceRecord {
  surfaceId: string;
  /** When the figures were read; old panels are snapshots. */
  createdAt: string;
  component: ComponentName;
  messages: Record<string, unknown>[];
}

/** The A2UI messages for a one-component panel. Throws if the data doesn't fit the catalog. */
export function makeSurface<N extends ComponentName>(component: N, data: ComponentData<N>): ChatSurfaceRecord {
  const value = componentData[component].parse(data);
  const surfaceId = `${component}-${globalThis.crypto.randomUUID()}`;
  const v = { version: A2UI_VERSION };
  return {
    surfaceId,
    createdAt: new Date().toISOString(),
    component,
    messages: [
      { ...v, createSurface: { surfaceId, catalogId: CATALOG_ID } },
      { ...v, updateComponents: { surfaceId, components: [{ id: "root", component, data: { "@path": "/data" } }] } },
      { ...v, updateDataModel: { surfaceId, path: "/data", value } },
    ],
  };
}
