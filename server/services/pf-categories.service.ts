import type { PrismaClient } from "@prisma/client";
import { CATEGORY_NAMES } from "@/lib/categories";

/**
 * Personal Finance categories are the built-in list plus the user's own: every
 * category they budget for ("Petrol", "Stocks/Savings Fund") is a category a
 * transaction can be filed under, so the budget counts it.
 */

const norm = (s: string) => s.trim().toLowerCase();

/** The org's own categories (active budgets' and plan lines' categories not in the built-in list), A→Z. */
export async function ownPfCategories(
  db: Pick<PrismaClient, "budget"> & Partial<Pick<PrismaClient, "budgetPlanLine">>,
  organisationId: string
): Promise<string[]> {
  const [budgets, planLines] = await Promise.all([
    db.budget.findMany({ where: { organisationId, isArchived: false }, select: { category: true } }),
    // Lines of the live plan and of a draft count too: planning "Pets" makes it a category.
    db.budgetPlanLine?.findMany({
      where: { plan: { organisationId, status: { in: ["ACTIVE", "DRAFT"] } } },
      select: { category: true },
    }) ?? [],
  ]);
  const rows = [...budgets, ...planLines];
  const builtIn = new Set(CATEGORY_NAMES.map(norm));
  const seen = new Set<string>();
  const own: string[] = [];
  for (const { category } of rows) {
    const name = category.trim();
    const key = norm(name);
    if (!name || builtIn.has(key) || seen.has(key)) continue;
    seen.add(key);
    own.push(name);
  }
  return own.sort((a, b) => a.localeCompare(b));
}

/**
 * Snap a category the model (or a paraphrasing user) wrote to a real one:
 * exact match first (the user's own categories, then built-in), then a
 * partial match the same way, else "Other" so the row still saves.
 */
export function resolvePfCategory(raw: unknown, own: string[] = []): string {
  const wanted = norm(String(raw ?? ""));
  if (!wanted) return "Other";
  const exact = (list: readonly string[]) => list.find((c) => norm(c) === wanted);
  const partial = (list: readonly string[]) =>
    wanted.length >= 3 ? list.find((c) => norm(c).includes(wanted)) : undefined;
  // "Petrol" isn't a built-in name but it is one of the everyday words that mean one (Fuel & Gas).
  return exact(own) ?? exact(CATEGORY_NAMES) ?? partial(own) ?? partial(CATEGORY_NAMES) ?? guessPfCategory(raw) ?? "Other";
}

/**
 * The category to file a transaction under, however the caller (a person, or a model through any route) named
 * it: a category that exists first; if it doesn't resolve, one of the user's own categories whose name is in the
 * merchant or description ("Milk Bill" paid to "Milk Bill"), then the everyday-words guess; else "Other".
 */
export function snapPfCategory(raw: unknown, own: string[], ...texts: unknown[]): string {
  const c = resolvePfCategory(raw, own);
  if (c !== "Other") return c;
  const text = norm(texts.map((t) => String(t ?? "")).join(" "));
  const mine = text ? own.find((o) => norm(o).length >= 3 && text.includes(norm(o))) : undefined;
  return mine ?? guessPfCategory(...texts) ?? "Other";
}

/** Everyday words (and merchants) people use that point at one built-in category. */
const KEYWORD_CATEGORIES: [RegExp, string][] = [
  [/\b(coffee|cafe|café|starbucks|lunch|dinner|breakfast|brunch|restaurant|pizza|burger|kfc|mcdonald|takeaway|snack|tea)\b/i, "Restaurants & Cafes"],
  [/\b(grocer|supermarket|vegetable|fruit|milk|bread|market|whole foods|walmart|costco)\b/i, "Groceries"],
  [/\b(petrol|gas station|fuel|diesel|gasoline)\b/i, "Fuel & Gas"],
  [/\b(uber|lyft|careem|taxi|cab|ride)\b/i, "Ride-sharing & Taxis"],
  [/\b(netflix|spotify|youtube|disney|cinema|movie|streaming)\b/i, "Movies & Streaming"],
  [/\b(pharmacy|medicine|drugstore)\b/i, "Pharmacy & Drugstore"],
  [/\b(doctor|hospital|clinic|dentist)\b/i, "Doctor & Medical"],
  [/\b(rent|mortgage)\b/i, "Rent & Mortgage"],
  [/\b(electricity|power bill|utility|utilities)\b/i, "Electricity & Gas"],
  [/\b(internet|wifi|broadband|phone bill)\b/i, "Internet & Phone"],
  [/\b(gym|fitness)\b/i, "Gym & Fitness"],
  [/\b(salary|paycheck|payroll)\b/i, "Salary & Employment"],
];

/** A category guessed from the words in a merchant/description, or null. */
export function guessPfCategory(...texts: unknown[]): string | null {
  const text = texts.map((t) => String(t ?? "")).join(" ");
  return KEYWORD_CATEGORIES.find(([re]) => re.test(text))?.[1] ?? null;
}

/**
 * A budget's category: the user's own or a built-in name when it matches, a
 * built-in whose name starts with the word ("Restaurants" → "Restaurants &
 * Cafes", so the budget counts that spending), else exactly what was asked for
 * (a brand-new custom category).
 */
export function resolveBudgetCategory(raw: unknown, own: string[] = []): string {
  const name = String(raw ?? "").trim();
  const wanted = norm(name);
  if (!wanted) return name;
  const exact = [...own, ...CATEGORY_NAMES].find((c) => norm(c) === wanted);
  if (exact) return exact;
  const starts = CATEGORY_NAMES.find((c) => norm(c).startsWith(wanted + " ") || norm(c).startsWith(wanted));
  return wanted.length >= 4 && starts ? starts : name;
}
