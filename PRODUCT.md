# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
An individual managing their own money, on their own Mac or Windows computer. They check in daily or weekly, especially around payday, to see where money went, whether they are on budget, and what to change. They are not accountants.

## Product Purpose
Trivio PF is the personal-finance-only edition of Trivio. It lets one person record or import transactions (manual entry, CSV/PDF/image statements, SMS on macOS), plan a month with an AI-drafted budget they confirm, track it against real spending, set goals, manage recurring items and watchlists, and produce a tax report. Success is a person who knows where their money went and what is safe to spend, without handing their data to anyone.

## Positioning
Private and local: the data lives in an embedded database on the device, and the AI (budget planner, chat that can act on the data, voice input) runs on a local model by default. Nothing the AI proposes changes data until the user approves it.

## Operating Context
- Ships as an Electron desktop app (macOS/Windows) with embedded Postgres; not a hosted web app. The UI itself is a Next.js web app.
- "Month" means the user's pay month, closed manually, not the calendar month.
- Imports land in a pending batch and are confirmed explicitly.
- Local AI is Ollama (`gemma4:e4b`); small-model answers can be thin, so the product grounds them in real numbers.

## Capabilities and Constraints
- Modules: transactions + import, budget plans (draft, confirm, track, review, history, rollover), goals, recurring items, watchlists, insights, tax report, AI chat with Approve/Reject cards, voice input.
- Money is stored exactly (never floating point); all data is scoped to the user's organisation.
- AI extraction and chat actions never auto-apply.
- Invoices, ledger, CRM and outreach from the full Trivio app are out of scope.

## Brand Commitments
Name: Trivio PF. No other voice or identity commitments have been stated.

## Evidence on Hand
The app itself and its demo/sample data. No testimonials, customer counts or benchmarks exist; do not invent any.

## Product Principles
- Trust first: the user's financial data stays on their device, and the product says so plainly.
- The AI proposes, the user decides: every change is previewed and approved.
- Numbers over narrative: answers and screens quote the user's real figures.
- Follow the user's own rhythm: pay months, stated income and habits beat generic defaults.
- Calm over alarm: flag overspending clearly without shaming.
