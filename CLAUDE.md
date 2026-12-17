# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Trivio PF is the personal-finance-only edition of Trivio (forked from the full app, which lives separately and is only a comparison reference). It ships as a **macOS/Windows desktop app**: Electron shell + embedded PostgreSQL + a Next.js 15 server child process. It is not a hosted web app. The installed app is `/Applications/Trivio PF.app`.

Modules: transactions + statement/SMS import, budget plans, goals, recurring items, watchlists, pay-month cycles, insights, tax report, and an AI chat that can act on the user's data. Invoices, ledger, CRM and outreach were removed. Some deps and `.env.example` keys (BullMQ, Stripe, S3, Resend) are leftovers from the full app.

## Commands

```bash
npm run dev                  # Next dev server (needs DATABASE_URL; `docker compose up -d` for Postgres)
npx prisma migrate dev       # schema changes
npm run lint && npm run typecheck
npm run test                 # unit (vitest, tests/unit)
npx vitest run tests/unit/budget-plan.test.ts            # one unit file
npx vitest run -t "carryOver"                            # one test by name
npm run test:qa              # QA suite: boots its own embedded Postgres, ~10s
npx vitest run -c vitest.qa.config.ts tests/qa/budget-plans   # one QA file
npm run test:desktop         # Electron shell scenario test
npm run dev:desktop          # run the Electron shell against dev
npm run build:desktop        # full signed mac build (~10 min) -> release/mac-arm64/Trivio PF.app
```

`npm run typecheck` reports pre-existing errors in `tests/unit/embedded-db.test.ts` (`NODE_ENV`/ProcessEnv typing); ignore them. `next build` runs lint and type checks that `next dev` does not, so run it before release.

Building modifies `desktop/build/icon.ico` and `desktop/package-lock.json`; `git checkout` them before committing.

## Architecture

**API layer.** Everything goes through tRPC (`server/root.ts` registers routers from `server/routers/`; `orgProcedure` in `server/trpc.ts` injects `organisationId`). Business logic lives in `server/services/*.service.ts`, not in routers. Pages are in `app/(app)/` (the PF pages are under `app/(app)/pf/`, plus `budgets`, `goals`, `recurring`, `settings`).

**QA coverage gate.** `tests/qa/global-setup.ts` fails the run if any tRPC procedure is not exercised by a QA test; exceptions go in `tests/qa/untestable.ts` (keep it empty). Add a QA test for every new procedure. QA tests use `tests/qa/harness.ts` (`newUser`, `u.api.<router>.<proc>`) against a real Postgres; only the LLM and OS-level things (SMS db, whisper) are mocked.

**Pay-month cycles.** "Month" means the user's pay month (`PfCycle`), not the calendar month; see `server/services/pf-cycle.service.ts` (`listPeriods`, `localToday`, `dateOf`, `addDays`). Transactions are stored at UTC midnight of the user's *local* date, so a range end is `dateOf(localToday()) + 1 day - 1ms`. Months are closed manually.

**Budget plans** (`BudgetPlan`/`BudgetPlanLine`/`BudgetReview`, DRAFT -> ACTIVE -> ARCHIVED). `budget-plan.service.ts` holds the pure logic (normalising a model proposal, `trackPlan`, `carryOver`, `parseStatedFigures`); `budget-ai.service.ts` builds prompts and calls the model; `budgetPlans` router wires it. The user's stated income/savings are parsed server-side and override the model. The older per-category `Budget` table is legacy (auto-imported once as the first plan); `budget-plan-chat.ts` makes chat read/edit the active plan, falling back to legacy budgets only when none exists. History is computed from transactions, not stored.

**LLM access.** `server/services/llm.ts` (`generateJson` with zod-checked output) and `ai-status.ts` (provider resolution: local Ollama by default, `gemma4:e4b` at 127.0.0.1:11434; Gemini/Anthropic optional via env). The desktop shell (`desktop/main.ts`, `desktop/embedded/ollama.ts`) wires `AI_PROVIDER`/`OLLAMA_*` env into the server child and can start Ollama. Voice input is local whisper.cpp (`server/services/voice.service.ts`, `app/api/voice/transcribe`).

**AI chat** (`app/api/chat/route.ts`, `server/services/chat*.ts`). Native tool calling through one `action` tool. Changes never apply directly: the model proposes, the user sees an Approve/Reject card (`ChatPendingAction`, `chat-approval.ts`, `chat-actions.ts` bridges to app actions). `claimsUnbackedAction` catches replies that claim something was done when nothing was proposed. Each turn's system prompt carries a current-month snapshot (`buildFinanceSnapshot`) so answers quote real numbers. New read-only chat tools go in `TOOL_LIST` + the `executeToolCall` switch in `chat.service.ts` and need an entry in `chat-summary.ts`.

**Desktop shell** (`desktop/`). `main.ts` starts the embedded Postgres (`desktop/embedded/embedded-db.ts`), runs `prisma migrate deploy`, then spawns the Next server via `ELECTRON_RUN_AS_NODE` using the `Trivio PF Helper.app` binary so it stays out of the Dock (the helper name is derived from the app name; a mismatch shows a second Dock icon). Bundled binaries (Postgres, whisper) are fetched by `fetch:pg` / `fetch:whisper` during `build:desktop`.

## Invariants

- **Migrations must be additive and idempotent** (`ADD COLUMN IF NOT EXISTS`, etc.). The installed user database came from the old full-app history and `migrate deploy` runs on every launch. The `prisma/migrations` baseline is not upgrade-compatible with full-Trivio databases.
- Money is `NUMERIC(19,4)`; never floats.
- Every row has `organisationId`; scope every query to the caller's organisation.
- AI extraction (statement/SMS import) never auto-saves: rows land in a pending batch and the user confirms.
- Chat actions always go through an approval card; do not add a path that mutates data without one.

## Workflow in this repo

**Standing instruction from the user (do not ask first):** every change is committed, pushed and installed in the Mac app as soon as it passes its checks. Quitting `Trivio PF`, moving the old app to `~/.Trash` and replacing it is pre-approved, so don't stop to ask. Only stop if a step fails or the change is destructive to the user's data.

After every change: run tests, commit (end the message with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`), push to `origin main` (github.com/Abubakarjutt/PFin), run `npm run build:desktop`, then quit and replace `/Applications/Trivio PF.app`, relaunch and verify. Builds take ~10 minutes; run them in the background.

For browser checks use gstack's `$B` headless browser (`/browse` skill). Its `@e` refs expire after one action, so prefer CSS selectors or `$B js`. Never use `mcp__claude-in-chrome__*` tools.
