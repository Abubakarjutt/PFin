# ADR 0001: Adopt A2UI for the AI chat feature

- **Status**: Proposed
- **Date**: 2026-11-29
- **Deciders**: Engineering
- **Supersedes**: —
- **References**: `docs/A2UI.md` (full v1.0 protocol reference), `docs/ARCHITECTURE.md`, `docs/agents/domain.md`

## Context

The AI chat assistant (`app/(app)/_components/chat-panel.tsx`, `app/api/chat/`,
`server/services/chat-*.ts`) answers in **prose plus static approve/reject
cards**. It can *describe* a next step ("Go to Invoices → click New Invoice")
or *propose* a data change on a fixed card, but it cannot *render* an
interactive, data-bound UI inside the conversation. Today the assistant's
"interface" is limited to:

- a text bubble (`message.content`, Markdown),
- `ToolResultCard` (raw read results), and
- `ApprovalCard` — a fixed `{title, fields[], warning, Approve/Reject}` shape
  built server-side in `server/services/chat-approval.ts`.

That ceiling is exactly the gap A2UI fills. **A2UI** (Google's Agent-to-User
Interface protocol, v1.0) lets an agent emit a **stream of declarative JSON
"wire messages"** (`createSurface`, `updateComponents`, `updateDataModel`) that
a client **renderer** draws with **native widgets** inside a **surface**. A
**catalog** of components/functions is the guardrail: the model may only send
component types and properties the renderer already knows — never raw HTML, CSS,
or executable code. See `docs/A2UI.md` for the full protocol.

The project already has ~80% of the *foundation* A2UI assumes:

| A2UI concept | AutoAccounts today |
|---|---|
| Catalog (guardrail) | `chat-actions.ts` turns every tRPC `orgProcedure` into an "app action" + signature — an *operations* catalog, not a *UI* catalog |
| Event → new agent turn, confirm-before-write | `chat-approval.ts`: every data change becomes an Approve/Reject card; nothing is auto-saved |
| Function (runs logic, no new turn) | `runAppAction` → tRPC procedure (org-scoped, double-entry enforced) |
| Transport | `app/api/chat/route.ts` already streams `text/event-stream` (`token`/`done`/`error`); A2UI rides the same transport |
| Client renderer | `chat-panel.tsx` renders each assistant message; a renderer mounts alongside `ApprovalCard` |
| Validation | `zod` + `zod-to-json-schema` already in `package.json`; catalog checks can reuse them |
| Extraction result shape | `extraction.service.ts` `ExtractionResult` + per-field `confidence` — an ideal first surface |

## Decision

**Adopt A2UI as the interactive-UI layer for the AI chat, behind a feature flag,
starting with the extraction review surface.** The agent will be able to render
native, data-bound, interactive surfaces inside a chat reply; all data-changing
interactions remain confirm-gated through the existing approval flow.

**Non-goals for this ADR:**

- Not replacing the static Next.js app pages — surfaces live *inside* chat replies.
- Not letting the model author arbitrary UI — only catalog-registered components.
- Not changing any accounting invariant (below).

## Rationale

- **Fits the invariants.** Surfaces are declarative JSON rendered by our own
  components; the catalog is a strict allowlist, so the model cannot inject
  executable code — consistent with "AI output is never auto-saved." Data
  changes still flow through `runAppAction` → tRPC → `accounting.service`
  (double-entry), so the "debits must equal credits" invariant is untouched.
- **Biggest UX win is already the right first move.** The `/extract` flow
  (upload → AI reads → *review* → confirm) is the canonical "show editable,
  confidence-scored fields, then one confirm action" pattern — a textbook A2UI
  surface that is *already* confirm-gated by `chat-approval.ts`.
- **Fixes the small-model problem we already hit.** `chat-native-tools.ts` notes
  small local models mangle the text `TOOL_CALL` protocol. A2UI's **Express**
  inference format (compact DSL the model writes, compiled/validated on the
  server) reduces prompt + code tokens ~3x and cuts syntax/reference errors —
  ideal for the local Ollama/Gemma path, with **Direct JSON** for the Gemini
  cloud path.
- **Low incremental surface area.** The action/approval/transport plumbing stays;
  A2UI only changes *what the model is allowed to show*.

## Design sketch

### Server (agent side)
1. Add a **UI catalog** (`catalog.json`) alongside the action catalog: components
   (`Card`, `Text`, `TextField`, `NumberInput`, `DatePicker`, `Row`, `Button`,
   `Grid`, `Table`) + functions (`formatCurrency`, validation checks). Build
   component schemas with `zod` + `zod-to-json-schema` (already a dep).
2. Use `@a2ui/agent` (TypeScript) **skill generator** to append a UI skill to the
   system prompt, and its **compiler/validator** to turn the model's UI output
   into wire messages validated against `RendererState`. Malformed output is
   returned to the model for self-correction.
3. Choose **inference format per backend**: `ExpressFormatFactory` for
   `AI_PROVIDER=ollama` (local), `DirectJsonFormatFactory` for `gemini` (cloud) —
   mirroring the existing `toolMode` split in `app/api/chat/route.ts`.

### Transport
- Reuse `text/event-stream` from `app/api/chat/route.ts`; add `surface` and
  `updateDataModel` event types.
- Route client→agent **event** `action` messages through
  `app/api/chat/actions/route.ts` (same endpoint that handles Approve/Reject),
  so an event can start a new agent turn.

### Client (renderer)
- Add `@a2ui/react` + `@a2ui/web_core`; mount the renderer in
  `chat-panel.tsx` alongside `ToolResultCard` / `ApprovalCard`.
- Implement catalog components with the existing **shadcn/ui** (Radix) widgets so
  surfaces look like the rest of the app and reuse the design system.

### Persistence
- A reply is currently `chatMessage{content, toolCalls, pendingActions}`. Add a
  `surface` payload and store final data-model state so reopened conversations
  re-render deterministically.

## Preserved invariants (must not regress)
- Every transaction is a balanced double-entry journal entry; `accounting.service`
  still throws on imbalance. A surface may *author* a journal entry (live totals,
  a "balanced?" guard that disables Post until debits == credits) but the
  server-side check still gates the write.
- Monetary values stored as `NUMERIC(19,4)`; surfaces display via `formatCurrency`,
  never as floats in state.
- Every DB row scoped to `organisationId` — unchanged; surfaces only carry UI.
- AI extraction still requires user confirmation — the extraction surface's
  "Save as Invoice/Bill" **event** routes through `chat-approval.ts`.
- Void, don't delete — unchanged.

## Pilot scope (first iteration)
**Extraction review surface**, behind a flag `A2UI_ENABLED`:
1. Minimal catalog: `Card`, `Text`, `TextField`, `NumberInput`, `DatePicker`,
   `Row`, `Button`.
2. Model renders `ExtractionResult` as an editable, confidence-scored form;
   "Save as Invoice/Bill" fires an **event** → `chat-approval.ts` →
   `createJournalEntry` / `postInvoiceToLedger`.
3. Server compiles/validates via `@a2ui/agent`; client renders via `@a2ui/react`.
4. Feature-flagged and opt-in; surfaces only for interactive/confirm moments,
   not every reply.

**Acceptance criteria:**
- Extraction reply renders a live, editable surface with confidence chips.
- "Save" still produces an Approve/Reject card; nothing writes without approval.
- A surface with unbalanced totals cannot post (server-side check holds).
- Local (Ollama) and cloud (Gemini) both render the same surface (per-backend
  inference format).
- Reopening the conversation re-renders the saved surface.
- `npm run test` / `test:e2e` green; no regression to the plain-text path.

## Risks & mitigations
| Risk | Mitigation |
|---|---|
| **Maturity** — v1.0, small ecosystem, sample "not for production" | Feature-flag; keep the plain-text + ApprovalCard path as the default and fallback; pin versions |
| **New attack surface** — model now emits UI | Catalog is a strict allowlist (no raw HTML/code); enforce `allowedCallers`/`requiresUserActivation` so a model-emitted event can only trigger *sensitive* actions via a **real user gesture** — this *reinforces* "no auto-save," it does not weaken it |
| **Token/latency on local model** | Use **A2UI Express** for Ollama; keep surfaces opt-in, not per-message |
| **Two UI languages** (static pages vs. model surfaces) | Build catalog components on the existing shadcn/ui design system |
| **Persistence complexity** | Store final surface + data-model snapshot with the message; version the catalog |

## Open questions
1. Catalog component scope for v1 — just the extraction form, or also reconciliation
   grid + journal-entry builder?
2. Should surfaces persist as an immutable snapshot or a live, re-renderable state?
3. Does the desktop (Electron) renderer need a separate `supportedCatalogIds`
   negotiation, or does it reuse the web renderer's catalog?
4. Versioning: how do we migrate saved surfaces when the catalog changes?

## References
- `docs/A2UI.md` — full v1.0 protocol reference (authoritative; append `.md` to
  any `a2ui.org` page for a fresh copy).
- `server/services/chat-approval.ts`, `chat-actions.ts`, `chat-native-tools.ts`,
  `chat.service.ts`, `extraction.service.ts`; `app/api/chat/route.ts`,
  `app/api/chat/actions/route.ts`; `app/(app)/_components/chat-panel.tsx`.
