# Trivio PF — Personal Finance

A standalone, personal-finance-only build of [Trivio](../Trivio). It keeps the Personal Finance
module and drops the business-accounting (invoices, bills, ledger, reconciliation), CRM,
outreach and AI-chat modules.

## What's in it

- **Overview** (`/pf/dashboard`) — spending insights, categories, trends, pay-month cycles
- **Transactions** (`/pf/transactions`) — manual entry, CSV/PDF/image statement import, SMS import (macOS), category rules
- **Budgets**, **Goals**, **Recurring**, **Watchlists**
- **Tax Report** (`/pf/tax-report`) — income-tax sections per jurisdiction
- Auth, onboarding, settings, GDPR export/delete, desktop (Electron + embedded Postgres) shell

## Dev

```bash
docker compose up -d      # Postgres (or use the desktop embedded DB)
cp .env.example .env
npm install
npx prisma migrate dev
npm run dev
npm run test              # unit
npm run test:qa           # QA suite (boots an embedded Postgres)
```

The Prisma schema was trimmed to the personal-finance models and the migration history was
reset to a single baseline (`prisma/migrations/00000000000000_init`). It is **not** upgrade-compatible
with databases created by the full Trivio app.
