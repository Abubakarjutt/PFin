import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@/server/root";

type Out = inferRouterOutputs<AppRouter>["budgetPlans"];
export type PlanData = Out["current"];
export type Plan = NonNullable<PlanData["active"]>;
export type Draft = NonNullable<PlanData["draft"]>;
export type Tracking = NonNullable<PlanData["tracking"]>;
export type Tree = NonNullable<PlanData["tree"]>;
export type TreeNode = Tree["buckets"][number];
export type Signals = NonNullable<PlanData["signals"]>;
export type ReviewData = Out["review"];
export type Tier = Plan["lines"][number]["tier"];

export const TIER_LABEL: Record<Tier, string> = {
  ESSENTIAL: "Essential",
  FLEXIBLE: "Flexible",
  DISCRETIONARY: "Discretionary",
};

export const COLORS = { green: "#1A6644", amber: "#C9A86A", red: "#C05151" };

/** Fills and bars use COLORS as is; TEXT in amber or red needs these darker twins to pass 4.5:1. */
const TEXT_TONE: Record<string, string> = { [COLORS.amber]: "#7A5C14", [COLORS.red]: "#A63F3F" };
export const textTone = (c: string): string => TEXT_TONE[c] ?? c;

export const CARD_SHADOW =
  "0 0 0 1px rgba(15,17,23,0.04), 0 1px 2px rgba(15,17,23,0.04), 0 8px 24px -8px rgba(15,17,23,0.08)";
