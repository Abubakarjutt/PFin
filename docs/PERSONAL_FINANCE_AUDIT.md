# Personal Finance (EasyFinance) Module — Audit

**Scope:** Personal Finance feature set — PF dashboard, transactions, tax report,
budgets, goals, recurring items, watchlists, pay-cycle, and the statement/SMS
import + categorization pipeline that feeds them.
**Goal:** find broken flows, data-integrity inconsistencies, and opportunities to
make the experience more automated and smooth.
**Method:** source read of routers, services, import routes, chat tools, schema,
tests. Line anchors are as of this audit; verify before acting.
**No code changes were made** — this is an audit.

---

## Summary

| # | Severity | Finding |
|---|----------|---------|
| 1 | **High** | CSV import skips the sample-data purge that PDF/image/confirm all do → real rows saved next to demo rows |
| 2 | **High** | Unbounded dedup scan on every import (O(n·m) Levenshtein, no window); SMS uses a 90-day window — inconsistent |
| 3 | **High** | Goal progress has 3 divergent update paths; chat `update_goal_progress` can clobber transaction-tracked progress |
| 4 | **High** | Custom budget categories silently show 0: they feed the chat path, not the import categorizer |
| 5 | **Med** | `goals.delete` hard-deletes but doesn't reverse/refund; asymmetric with `deletePfTransactions` |
| 6 | **Med** | Tax report mixes local-time boundaries with PF's UTC-midnight convention → off-by-one for non-UTC users |
| 7 | **Med (core ask)** | No proactive alerting anywhere — budget/watchlist breach, recurring due, goal milestone, pending SMS never notify |
| 8 | **Med (core ask)** | Pay-cycle close is manual-only; budgets reset only on a manual close |
| 9 | **Low/Med** | Chat `add_pf_transaction` never sets `needsCategory` → "Other" chat rows never enter the review queue |
| 10 | **Low** | `recurringItems.markPaid` posts a txn at the settled due date with no closed-month guard (chat path has one) |
| 11 | **Low** | SMS auto-capture is macOS-only; web users have no equivalent |
| 12 | **Low** | Test gaps: budgets, goals, recurring, watchlist, taxReport, and the goal-reversal logic are untested |

---

## A. Broken flows / bugs

### A1. CSV import skips sample-data purge  [HIGH]
- **Where:** `app/api/pf/import/route.ts`
  - `handleCsvImport` (~L107–165): inserts `safe` rows and returns — **no `hasSampleData` check**.
  - `runStreamingImport` (~L260–272): **does** clear `isSampleData` rows + `hasSampleData=false` before saving.
  - `app/api/pf/import/[batchId]/confirm/route.ts` (~L27–45): **does** clear sample data.
- **Impact:** A user on the demo dataset who imports a **CSV** ends up with demo rows *and* real rows mixed, and `hasSampleData` stays true, so a later PDF/image import will *then* wipe the just-imported real CSV rows too. Inconsistent outcomes by file type.
- **Fix:** Extract the sample-data purge into a shared helper (e.g. `clearSampleData(db, orgId)`) and call it at the top of `handleCsvImport` (and ideally inside the batch-create so all three paths share it). Or gate on `hasSampleData` once, up front, in `POST`.

### A2. Unbounded dedup scan on every import  [HIGH]
- **Where:** `app/api/pf/import/route.ts` — both `handleCsvImport` (~L146) and `runStreamingImport` (~L246) run:
  ```ts
  db.statementTransaction.findMany({ where: { organisationId, importBatch: { status: "DONE" } } })
  ```
  with **no `date` window and no `take`**, then Levenshtein-diff every incoming row against every existing row → O(n·m), growing without bound.
  - Contrast: SMS path **does** window it — `server/services/sms/sms-import.service.ts:43` `DEDUP_WINDOW_DAYS = 90`, used at L135.
- **Impact:** As a user's history grows, each import gets slower and slower; a few thousand historical rows make import noticeably laggy. Not a correctness bug today, but a scaling landmine + inconsistency with the SMS path.
- **Fix:** Add a `date` window to the dedup `findMany` (same 90-day window as SMS, or a configurable `DEDUP_WINDOW_DAYS` constant shared across both import + SMS), and/or add an index on `(organisationId, date)`. Consider dedup within a date-bucket before the pairwise Levenshtein.

### A3. Three divergent goal-progress update paths  [HIGH]
- **Where:**
  - `server/routers/goals.ts` `contribute` (~L60): atomic **increment**, links **no** transaction.
  - `server/services/pf-transaction.service.ts` `createManualPfTransaction({goalId})`: links the txn **and** increments `addToGoal`; `deletePfTransactions` (~L88–115) **reverses** it on delete.
  - `server/services/chat.service.ts` `toolUpdateGoalProgress` (~L2482) and `goals.update` (~L40): **absolute SET** of `currentAmount`, ignoring any linked transactions.
- **Impact:** If a goal is funded via linked transactions, then `update_goal_progress`/`update` overwrites `currentAmount` with a value that ignores those txns — progress is silently clobbered. Later `deletePfTransactions` then decrements from the clobbered value, so the "reversal" no longer matches reality. There's no reconciliation between the absolute-set path and the transaction-tracked path.
- **Fix:** Make `currentAmount` a derived/derived-or-cached value with one source of truth. Simplest: forbid absolute SET when the goal has linked txns (or reconcile: `new = sum(linked amounts) + manual delta`). Better long-term: store contributions as rows (a `GoalContribution` table) and compute `currentAmount` as a sum, so delete/reopen is always consistent.

### A4. Custom budget categories silently read 0  [HIGH]
- **Where:**
  - `server/services/pf-categories.service.ts` `ownPfCategories` (~L13) returns the user's *own* (non-built-in) budget categories.
  - Those feed **only** `resolvePfCategory` on the **chat** path (`chat.service.ts:1786`, `chat-approval.ts:78`).
  - The **import** categorizer is `statement-categorization.service.ts` `categorizeBatch` (~L92), whose output is constrained to the fixed `CATEGORY_NAMES` enum (`z.enum(CATEGORY_NAMES)`, L56).
  - Budgets count spend with **exact** match: `server/routers/budgets.ts:36` → `getSpentForCategory(..., "exact")` → `easyfinance.service.ts:47` `nameFilter` exact/insensitive.
- **Impact:** A user budgets "Petrol" (not a built-in — built-in is "Fuel & Gas"). Imported rows get categorized "Fuel & Gas" by the AI and can *never* equal "Petrol", so the budget shows **0 spent** even though the user is spending. The docstring in `pf-categories.service.ts` even claims own categories "so the budget counts it" — but that only holds for chat-entered rows, not imported ones.
- **Fix:** Feed `ownPfCategories` into the import categorizer's allowed category set (extend `CATEGORY_NAMES` per-org, or run `resolvePfCategory` over import results before saving). And/or relax budget matching to "exact-own-or-builtin" (a small alias map: user budget category → built-in it snaps to). At minimum, surface a "this budget has never matched a transaction" warning.

### A5. `goals.delete` is asymmetric with transaction delete  [MED]
- **Where:** `server/routers/goals.ts` `delete` (~L85) hard-deletes the goal. `StatementTransaction.goal` is `onDelete: SetNull` (`prisma/schema.prisma` ~L154).
- **Impact:** Deleting a goal with linked transactions sets their `goalId = null` but does **not** reverse the accrued `currentAmount` (the goal row is gone, so the amount just vanishes) — whereas deleting a *transaction* reverses its goal contribution. If the user re-creates a goal, old linked txns don't re-attach. Minor today (goal is gone), but a data-integrity inconsistency.
- **Fix:** Either block delete of a goal with linked txns (offer "archive + detach"), or on delete also null the link *and* log it; document the asymmetry. Prefer archive over hard-delete for goals with contributions.

### A6. Tax report mixes local-time and UTC boundaries  [MED]
- **Where:**
  - `lib/tax/sections.ts` `fiscalYearStart`/`fiscalYearEnd` use local constructors: `new Date(year-1, 6, 1)` (~L24), `new Date(year,11,31,23,59,59)` (~L110), `new Date(year,3,6)` (~L195).
  - `server/routers/taxReport.ts` `toLocalDateStr` uses local getters (`getFullYear/getMonth/getDate`, ~L110).
  - PF's own convention is **UTC-midnight** bounds (`pf-cycle.service.ts`, and `statementTransactions.ts` `monthRange` comment).
- **Impact:** For a non-UTC user (e.g. Asia/Karachi UTC+5), a boundary-day transaction at 23:00 local can fall outside the fiscal-year window used by the report but inside it for a UTC user — off-by-one at the edges. Inconsistent with the rest of PF.
- **Fix:** Build fiscal boundaries in UTC (`Date.UTC(...)`) consistently, or make tax-report boundaries use the same UTC-midnight helpers as `pf-cycle`. Align `toLocalDateStr` with the storage convention.

---

## B. Inconsistencies / data integrity

### B1. Chat-added transactions never enter the "needs category" review queue  [LOW/MED]
- **Where:** `chat.service.ts` `add_pf_transaction` (~L1805) calls `createManualPfTransaction` with a `category` resolved by `resolvePfCategory` (which can return "Other") but **never sets `needsCategory`**. The import path *does* flag rows via `categorizeWithRules` (`category-rules.service.ts`, `AMBIGUOUS_CATEGORIES = {Transfers, Other}`, ~L50) and `toStatementRow` defaulting `needsCategory: true`.
- **Impact:** A chat-entered "Other" transaction is saved and never surfaced in the transactions page "Needs category" filter/banner (`needsCategoryCount`, `statementTransactions.ts:93`). Review is inconsistent by entry path.
- **Fix:** In `createManualPfTransaction`, set `needsCategory` when the resolved category is in `AMBIGUOUS_CATEGORIES` (or a counterparty token is present), mirroring the import path.

### B2. Recurring "mark paid" has no closed-month guard  [LOW]
- **Where:** `server/routers/recurringItems.ts` `markPaid` (~L94–120) posts a `StatementTransaction` at `item.nextDueDate` (the just-settled due date) with **no `closedMonthFor` check**. The chat path *does* check (`chat.service.ts:1814`, `chat-approval.ts:263` via `closedMonthFor`/`closedMonthWarning`).
- **Impact:** Marking a late/recurring item as paid silently posts the txn into a **closed** month (which already "reset" its monthly budget), so the current budget won't reflect it, and the user isn't warned. The date itself is correct (it's the settled due date); the missing piece is the closed-month warning the chat path already gives.
- **Fix:** Reuse `closedMonthFor` + `closedMonthWarning` in `markPaid` (and the recurring UI) so a closed-month post is surfaced, or post to the current open period when the item is overdue.

### B3. No proactive alerting / scheduling infrastructure  [MED — core ask]
- **Where:** The only worker is `server/workers/extraction.worker.ts` (AI extraction). There is **no** `Reminder`/`Notification`/`ScheduledJob` model in `prisma/schema.prisma`, and `email.service.ts`/`sendInvoiceEmail` is used **only** by `server/routers/invoices.ts`. `calcBudgetUtilization`, `calcWatchlistStatus`/`isBreached`, and `calcDueStatus`/`isDue` are computed **on read** in `budgets.list`, `watchlists.list`, `recurringItems.list` and nowhere else.
- **Impact:** Budget breach, watchlist breach, recurring item due, goal milestone, and pending-SMS count are **never** pushed to the user. The user must open each screen to discover a breach. This is the single biggest gap for the "more automated & smooth" mandate.
- **Fix:** Add a lightweight scheduler (a BullMQ repeatable job, or a daily cron) that scans per-org for: budget ≥90%/breached, watchlist breached, recurring `isDue`, goal ≥100% (milestone/complete), pending-SMS > 0 — and emits a notification (email via `email.service`, in-app badge, and/or a `Reminder` table for the UI). At minimum, add an in-app "needs attention" summary on the PF dashboard.

### B4. Pay-cycle close is manual-only  [MED — core ask]
- **Where:** `server/routers/pfCycles.ts` `close`/`reopen`/`setStart`; monthly budgets reset via `budgetPeriodStart` (`server/routers/budgets.ts` `monthStart`). Nothing auto-closes.
- **Impact:** If the user forgets to close a month, monthly budgets keep accumulating and the dashboard's "this month" is stale. No suggestion/prompt that a new pay month has started.
- **Fix:** On the scheduler (B3), detect that the user's configured pay day has passed and the open cycle is still open → prompt (in-app banner + optional email) to close the month; or offer "auto-close on pay day" setting.

### B5. SMS auto-capture is macOS-only  [LOW]
- **Where:** `server/services/sms/sms-poller.service.ts` reads the macOS Messages DB; gated on `process.platform === "darwin"`.
- **Impact:** Desktop (Electron/macOS) users get hands-off transaction capture; web and non-mac users have **no** equivalent auto-capture, so the "smooth/automated" story is desktop-only.
- **Fix:** Document the limitation on the web SMS page and offer a fallback (paste/clipboard import, or an email-to-import address) so web users aren't left with a dead end.

---

## C. Automation & smoothness opportunities (the core ask)

1. **Push, don't just pull.** Implement B3 (notifications) + B4 (auto-close prompt). These two move the module from "user must check every screen" to "the app tells you what needs attention." Highest-leverage for the ask.
2. **One source of truth for money counts.** B1/A3/B2 all stem from the same theme: the same fact (a category, a goal balance, a period boundary) is computed differently by different entry paths. Consolidate: (a) route all category resolution through `resolvePfCategory` including imports; (b) make goal `currentAmount` derivation-based; (c) make `closedMonthFor` a guard on *every* write that lands a dated txn (chat, markPaid, manual add, import).
3. **Consolidate the sample-data purge** (A1) and **the dedup window** (A2) into shared helpers so all three import paths behave identically.
4. **Surface "needs attention" on the PF dashboard.** The dashboard (`app/(app)/pf/dashboard/page.tsx`, 561 lines) shows income/expense/saved/daily-spend KPIs + category/group pie + trend + top merchants + highlights — but **none** of budgets, watchlists, goals, recurring, or pending-SMS. Add a compact "Needs your attention" strip (N budgets near limit, M recurring due, K SMS to review, P goals at 100%).
5. **Auto-suggest on close.** When a user closes a pay month, prompt "start a new month on <pay day>?" and carry over recurring items; when a budget breaches, offer to raise the limit or create a goal from the overspend.
6. **Dedup confidence UX.** For A2, show "X similar to existing — keep/replace" proactively instead of only when duplicates are detected, and reuse the 90-day window everywhere.

---

## D. Minor

- **`normalisedMonthly` rounding** (`easyfinance.service.ts`): monthly-ized recurring figures round to 2 dp per item then sum — fine, but a 1-day/1-hour off in a `nextDueDateAfter` month step could drift over a year; consider anchoring recurring due dates to the original `nextDueDate` month/day rather than repeated `+1 month`.
- **`markPaid` idempotency:** re-marking the same period twice posts two txns; guard on "already paid this period" if the UI allows it.
- **`goals.list` ordering** `[{ status: "asc" }, { createdAt: "desc" }]` puts `ACTIVE` before `CANCELLED`/`COMPLETED` alphabetically (A < C), which is coincidentally sensible but fragile — comment the intent or order explicitly.
- **Manual batch reuse:** `createManualPfTransaction` reuses one `MANUAL` batch per org (good), but `transactionCount` is incremented in the same txn as the insert — a race with a concurrent delete could desync the counter; acceptable given low concurrency.

---

## E. Test coverage gaps

Covered (`tests/unit`): `categorize/*` (category-rules, counterparty-token, org-secret, statement-rows, statement-transactions-router), `chat-pf-transaction`, `pdf-statement-provider`, `pf-categories`, `pf-cycle`, `pf-insights`, `sms-import/*` (poller, suggest, router, service, messages-db, helpers, notifications, check-no-messages-db).

**Not covered (priority order):**
1. `easyfinance.service.ts` — `getSpentForCategory` exact vs contains (the A4 silent-zero bug), `calcBudgetUtilization`, `calcWatchlistStatus`, `nextDueDateAfter` month-clamp, `calcRecurringSummary`.
2. `pf-transaction.service.ts` — `deletePfTransactions` goal reversal + reopen-under-target, `createManualPfTransaction` goal link.
3. `routers/goals.ts` — `contribute` atomic increment + completion flip; the A3 clobber scenario.
4. `routers/recurringItems.ts` — `markPaid` advance + optional txn (and the missing closed-month guard).
5. `routers/budgets.ts` / `watchlists.ts` — period start + exact/contains counting.
6. `taxReport.ts` — boundary day inclusion for non-UTC (the A6 off-by-one).
7. Import routes — sample-data purge parity (A1) and dedup window (A2).

These gaps are exactly where the findings live; the bug in A4 is untested and would have been caught by a `getSpentForCategory` "own category not in import set → 0" test.

---

## F. Prioritized recommendations

**P0 — fix before trusting the numbers**
- A4 (budget silent-zero) — a user's budget can read 0 while they're spending. Feed `ownPfCategories` into the import categorizer and/or add an alias map; add a "never matched" warning.
- A1 (CSV skips sample purge) — mixed demo/real data. Share the purge helper across all import paths.
- A3 (goal-progress clobber) — reconcile absolute-set vs transaction-tracked progress (or derivation-based `currentAmount`).

**P1 — correctness & consistency**
- A2 (unbounded dedup) — add the 90-day window + index; share the constant with SMS.
- A6 (tax-report timezone) — UTC-midnight boundaries, consistent with PF.
- B1 (chat rows not flagged) + B2 (markPaid closed-month guard) — route category/closed-month logic through the same guards on every write.
- A5 (goal delete asymmetry) — archive or explicitly null + document.

**P2 — automation & smoothness (the "make it smooth" mandate)**
- B3 (notifications/scheduler) + B4 (auto-close prompt) + C4 (dashboard "needs attention" strip).
- B5 (web SMS fallback) + C5 (auto-suggest on close).

**P3 — harden**
- E (test coverage), D (minor drift/rounding/idempotency).

---

## Open questions for the team
- Is `currentAmount` intended to be authoritative, or derived? (drives the A3 fix)
- Should a budget category that never matches a transaction warn, or auto-alias to the nearest built-in?
- Notification channel priority: in-app first, then email? (B3)
