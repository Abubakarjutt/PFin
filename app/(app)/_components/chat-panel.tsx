"use client";

import Link from "next/link";
import { useState, useRef, useEffect, useLayoutEffect, useCallback, useMemo } from "react";
import { trpc } from "@/lib/trpc/client";
import { useToast } from "@/lib/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { VoiceInputButton } from "./voice-input-button";
import { ImportDialog } from "../pf/transactions/_components/import-dialog";
import {
  MessageSquare,
  X,
  Send,
  Paperclip,
  Loader2,
  Plus,
  Trash2,
  Bot,
  User,
  ChevronLeft,
  FileText,
  Receipt,
  ArrowUpDown,
  ExternalLink,
  AlertCircle,
  CheckCircle2,
  XCircle,
  UserPlus,
  BookOpen,
  TrendingUp,
  Landmark,
  Table2,
  Clock,
  Users,
  Search,
  Maximize2,
  Minimize2,
} from "lucide-react";

interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  toolCalls?: unknown[];
  toolResults?: ToolResult[];
  pendingActions?: PendingAction[];
  surfaces?: ChatSurfaceRecord[];
  createdAt: Date;
}

// A data-changing action the assistant proposed — saved only on Approve.
interface PendingAction {
  id: string;
  tool: string;
  preview: { title: string; fields: { label: string; value: string }[]; warning?: string };
  status: "PENDING" | "EXECUTING" | "APPROVED" | "REJECTED" | "FAILED";
  summary?: string | null;
  error?: string | null;
  result?: unknown;
  editable?: EditableField[];
}

type Decide = (
  actionId: string,
  decision: "approve" | "reject",
  edits?: Record<string, string>
) => Promise<void>;

interface ToolResult {
  tool: string;
  success: boolean;
  data?: Record<string, unknown>;
  error?: string;
}

import { formatCurrency } from "@/lib/utils";
import { makeSurface, type ChatSurfaceRecord, type EditableField } from "@/lib/a2ui/catalog";
import { ChatSurface } from "./a2ui/chat-surface";
import { PanelBusy } from "./a2ui/catalog";
import { PlanPanel } from "./a2ui/plan-panel";
import { ListPanel } from "./a2ui/list-panel";
import { plainText } from "@/lib/chat-text";

const fmtDate = (s: unknown) =>
  s
    ? new Date(s as string).toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
      })
    : "—";

const STATUS_COLORS: Record<string, string> = {
  DRAFT: "bg-gray-100 text-gray-600",
  SENT: "bg-blue-100 text-blue-700",
  PARTIAL: "bg-amber-100 text-amber-700",
  PAID: "bg-green-100 text-green-700",
  VOID: "bg-red-100 text-red-600",
  OVERDUE: "bg-red-100 text-red-600",
};

const ACCT_TYPE_COLORS: Record<string, string> = {
  ASSET: "bg-blue-100 text-blue-700",
  LIABILITY: "bg-red-100 text-red-700",
  EQUITY: "bg-purple-100 text-purple-700",
  INCOME: "bg-green-100 text-green-700",
  EXPENSE: "bg-orange-100 text-orange-700",
};

const CONTACT_TYPE_COLORS: Record<string, string> = {
  CUSTOMER: "bg-blue-100 text-blue-700",
  SUPPLIER: "bg-amber-100 text-amber-700",
  BOTH: "bg-violet-100 text-violet-700",
};

// Matches the server's nonce-suffixed protocol line, e.g. "TOOL_CALL_a1b2c3d4e5f6a7b8:
// {...}" (see parseToolCalls in server/services/chat.service.ts) — the nonce is a
// random per-request hex string, so it can't be matched as a literal prefix.
const TOOL_CALL_LINE = /^TOOL_CALL_[0-9a-f]+:/;

function stripToolCalls(text: string): string {
  return text
    .split("\n")
    .filter((l) => !TOOL_CALL_LINE.test(l.trimStart()))
    .join("\n")
    .trim();
}

function StatusBadge({ status }: { status: string }) {
  return (
    <span
      className={`inline-flex items-center rounded-full px-1.5 py-0 text-xs font-medium capitalize ${STATUS_COLORS[status] ?? "bg-gray-100 text-gray-600"}`}
    >
      {status.toLowerCase()}
    </span>
  );
}

function ToolResultCard({ result, fmt }: { result: ToolResult; fmt: (v: unknown) => string }) {
  if (!result.success) {
    return (
      <div className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
        <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span>
          <span className="font-semibold capitalize">{result.tool.replace(/_/g, " ")}</span>
          {" — "}
          {result.error}
        </span>
      </div>
    );
  }

  const d = result.data as Record<string, unknown> | undefined;

  // ── Shared sub-components ─────────────────────────────────────────────────

  // A key/value row: label fades left, value bold right — no colons
  const Row = ({ label, value }: { label: string; value: React.ReactNode }) => (
    <div className="flex items-baseline justify-between gap-3">
      <span className="shrink-0 text-current opacity-60">{label}</span>
      <span className="text-right font-medium tabular-nums">{value}</span>
    </div>
  );

  // ── Invoice creation ─────────────────────────────────────────────────────

  if (result.tool === "create_invoice") {
    return (
      <Link
        href={`/invoices/${d?.id}`}
        className="group block overflow-hidden rounded-xl border border-blue-200 bg-blue-50 text-xs transition-colors hover:bg-blue-100"
      >
        <div className="flex items-center justify-between border-b border-blue-200 bg-blue-100/60 px-3.5 py-2.5">
          <div className="flex items-center gap-1.5 font-semibold text-blue-800">
            <FileText className="h-3.5 w-3.5" />
            Invoice created
          </div>
          <ExternalLink className="h-3 w-3 text-blue-400 opacity-0 transition-opacity group-hover:opacity-100" />
        </div>
        <div className="space-y-1.5 px-3.5 py-3 text-blue-800">
          <div className="text-sm font-semibold text-blue-900">{d?.number as string}</div>
          <Row label="Customer" value={d?.customer as string} />
          <Row label="Issued" value={fmtDate(d?.date)} />
          <Row label="Due" value={fmtDate(d?.dueDate)} />
        </div>
        <div className="flex items-center justify-between border-t border-blue-200 px-3.5 py-2">
          <StatusBadge status={d?.status as string} />
          <span className="font-bold text-blue-900 tabular-nums">{fmt(d?.total)}</span>
        </div>
      </Link>
    );
  }

  // ── Bill creation ─────────────────────────────────────────────────────────

  if (result.tool === "create_bill") {
    return (
      <Link
        href={`/bills/${d?.id}`}
        className="group block overflow-hidden rounded-xl border border-amber-200 bg-amber-50 text-xs transition-colors hover:bg-amber-100"
      >
        <div className="flex items-center justify-between border-b border-amber-200 bg-amber-100/60 px-3.5 py-2.5">
          <div className="flex items-center gap-1.5 font-semibold text-amber-800">
            <Receipt className="h-3.5 w-3.5" />
            Bill created
          </div>
          <ExternalLink className="h-3 w-3 text-amber-400 opacity-0 transition-opacity group-hover:opacity-100" />
        </div>
        <div className="space-y-1.5 px-3.5 py-3 text-amber-800">
          <div className="text-sm font-semibold text-amber-900">{d?.number as string}</div>
          <Row label="Supplier" value={d?.supplier as string} />
          <Row label="Issued" value={fmtDate(d?.date)} />
          <Row label="Due" value={fmtDate(d?.dueDate)} />
        </div>
        <div className="flex items-center justify-between border-t border-amber-200 px-3.5 py-2">
          <StatusBadge status={d?.status as string} />
          <span className="font-bold text-amber-900 tabular-nums">{fmt(d?.total)}</span>
        </div>
      </Link>
    );
  }

  // ── Journal entry creation ────────────────────────────────────────────────

  if (result.tool === "create_journal_entry") {
    const lines = d?.lines as
      | { account: string; debit: number | null; credit: number | null }[]
      | undefined;
    return (
      <div className="overflow-hidden rounded-xl border border-violet-200 bg-violet-50 text-xs">
        <div className="flex items-center gap-1.5 border-b border-violet-200 bg-violet-100/60 px-3.5 py-2.5 font-semibold text-violet-800">
          <ArrowUpDown className="h-3.5 w-3.5" />
          Journal entry recorded
        </div>
        {typeof d?.description === "string" && (
          <p className="px-3.5 pt-2.5 pb-1 text-violet-700/80">{d.description}</p>
        )}
        {lines && lines.length > 0 && (
          <div className="space-y-1.5 px-3.5 pt-1 pb-2.5">
            {lines.map((l, i) => (
              <div key={i} className="grid grid-cols-[1fr_72px] items-center gap-2 text-violet-800">
                <span className="truncate text-violet-700/80">{l.account}</span>
                <span className="text-right text-xs font-medium tabular-nums">
                  {l.debit ? `DR ${fmt(l.debit)}` : `CR ${fmt(l.credit)}`}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  // ── Payment recorded ──────────────────────────────────────────────────────

  if (result.tool === "record_invoice_payment" || result.tool === "record_bill_payment") {
    const isInvoice = result.tool === "record_invoice_payment";
    const href = isInvoice ? `/invoices` : `/bills`;
    const isPaid = d?.newStatus === "PAID";

    return (
      <Link
        href={href}
        className="group block overflow-hidden rounded-xl border border-green-200 bg-green-50 text-xs transition-colors hover:bg-green-100"
      >
        <div className="flex items-center justify-between border-b border-green-200 bg-green-100/60 px-3.5 py-2.5">
          <div className="flex items-center gap-1.5 font-semibold text-green-800">
            <CheckCircle2 className="h-3.5 w-3.5" />
            Payment recorded
          </div>
          <ExternalLink className="h-3 w-3 text-green-400 opacity-0 transition-opacity group-hover:opacity-100" />
        </div>
        <div className="space-y-1.5 px-3.5 py-3 text-green-800">
          <div className="text-sm font-semibold text-green-900">{fmt(d?.amountPaid)}</div>
          <Row label={isInvoice ? "Invoice" : "Bill"} value={d?.number as string} />
          <Row label="Account" value={d?.cashAccount as string} />
        </div>
        <div className="flex items-center justify-between border-t border-green-200 px-3.5 py-2">
          <StatusBadge status={d?.newStatus as string} />
          {!isPaid && <span className="text-green-700/70 tabular-nums">Partial payment</span>}
        </div>
      </Link>
    );
  }

  // ── Void ─────────────────────────────────────────────────────────────────

  if (
    result.tool === "void_invoice" ||
    result.tool === "void_bill" ||
    result.tool === "void_transaction"
  ) {
    const label =
      result.tool === "void_invoice"
        ? "Invoice"
        : result.tool === "void_bill"
          ? "Bill"
          : "Transaction";
    const ref =
      result.tool === "void_transaction" ? (d?.description as string) : (d?.number as string);
    return (
      <div className="overflow-hidden rounded-xl border border-orange-200 bg-orange-50 text-xs">
        <div className="flex items-center gap-1.5 border-b border-orange-200 bg-orange-100/60 px-3.5 py-2.5 font-semibold text-orange-800">
          <XCircle className="h-3.5 w-3.5" />
          {label} voided
        </div>
        <div className="space-y-1 px-3.5 py-3 text-orange-800">
          <p className="font-medium">{ref}</p>
          <p className="text-xs text-orange-700/60">
            A reversal journal entry has been created.
          </p>
        </div>
      </div>
    );
  }

  // ── Status-only actions (send / approve) ──────────────────────────────────

  if (result.tool === "send_invoice") {
    return (
      <Link
        href="/invoices"
        className="group flex items-center gap-2.5 rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-2.5 text-xs transition-colors hover:bg-blue-100"
      >
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-blue-500" />
        <span className="flex-1 text-blue-800">
          Invoice <span className="font-semibold">{d?.number as string}</span> sent
        </span>
        <StatusBadge status="SENT" />
        <ExternalLink className="h-3 w-3 text-blue-400 opacity-0 transition-opacity group-hover:opacity-100" />
      </Link>
    );
  }

  if (result.tool === "approve_bill") {
    return (
      <Link
        href="/bills"
        className="group flex items-center gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs transition-colors hover:bg-amber-100"
      >
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-amber-500" />
        <span className="flex-1 text-amber-800">
          Bill <span className="font-semibold">{d?.number as string}</span> approved
        </span>
        <StatusBadge status="SENT" />
        <ExternalLink className="h-3 w-3 text-amber-400 opacity-0 transition-opacity group-hover:opacity-100" />
      </Link>
    );
  }

  // ── Contact create / update ───────────────────────────────────────────────

  if (result.tool === "create_contact" || result.tool === "update_contact") {
    const action = result.tool === "create_contact" ? "Contact created" : "Contact updated";
    const typeColor = CONTACT_TYPE_COLORS[d?.type as string] ?? "bg-slate-100 text-slate-600";
    return (
      <Link
        href="/contacts"
        className="group flex items-center gap-2.5 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs transition-colors hover:bg-slate-100"
      >
        <UserPlus className="h-3.5 w-3.5 shrink-0 text-slate-400" />
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold text-slate-900">{d?.name as string}</p>
          <p className="text-slate-500">{action}</p>
        </div>
        <span
          className={`inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-xs font-medium capitalize ${typeColor}`}
        >
          {(d?.type as string)?.toLowerCase()}
        </span>
        <ExternalLink className="h-3 w-3 shrink-0 text-slate-400 opacity-0 transition-opacity group-hover:opacity-100" />
      </Link>
    );
  }

  // ── Account creation ──────────────────────────────────────────────────────

  if (result.tool === "create_account") {
    const typeColor = ACCT_TYPE_COLORS[d?.type as string] ?? "bg-slate-100 text-slate-700";
    return (
      <Link
        href="/accounts"
        className="group flex items-center gap-2.5 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs transition-colors hover:bg-slate-100"
      >
        <BookOpen className="h-3.5 w-3.5 shrink-0 text-slate-400" />
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold text-slate-900">
            <span className="mr-1.5 font-mono">{d?.code as string}</span>
            {d?.name as string}
          </p>
          <p className="text-slate-500">Account created</p>
        </div>
        <span
          className={`inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-xs font-medium capitalize ${typeColor}`}
        >
          {(d?.type as string)?.toLowerCase()}
        </span>
        <ExternalLink className="h-3 w-3 shrink-0 text-slate-400 opacity-0 transition-opacity group-hover:opacity-100" />
      </Link>
    );
  }

  // ── List cards ────────────────────────────────────────────────────────────

  if (result.tool === "list_invoices") {
    const items = result.data as unknown as {
      id: string;
      number: string;
      customer: string;
      dueDate: string;
      total: number;
      outstanding: number;
      status: string;
    }[];
    return (
      <div className="overflow-hidden rounded-xl border border-blue-200 bg-card text-xs">
        <div className="flex items-center justify-between border-b border-blue-200 bg-blue-50 px-3.5 py-2.5">
          <div className="flex items-center gap-1.5 font-semibold text-blue-800">
            <FileText className="h-3.5 w-3.5" />
            Invoices
            <span className="text-xs font-normal text-blue-500">({items.length})</span>
          </div>
          <Link href="/invoices" className="text-blue-400 transition-colors hover:text-blue-600">
            <ExternalLink className="h-3 w-3" />
          </Link>
        </div>
        <div className="max-h-56 divide-y divide-slate-100 overflow-y-auto">
          {items.map((inv) => (
            <Link
              key={inv.id}
              href={`/invoices/${inv.id}`}
              className="flex items-center gap-3 px-3.5 py-2.5 transition-colors hover:bg-blue-50"
            >
              <div className="min-w-0 flex-1">
                <div className="mb-0.5 flex items-center gap-1.5">
                  <span className="font-semibold text-slate-800">{inv.number}</span>
                  <StatusBadge status={inv.status} />
                </div>
                <p className="truncate text-slate-500">
                  {inv.customer} · Due {fmtDate(inv.dueDate)}
                </p>
              </div>
              <span className="shrink-0 font-semibold text-slate-800 tabular-nums">
                {fmt(inv.outstanding)}
              </span>
            </Link>
          ))}
          {items.length === 0 && (
            <p className="py-6 text-center text-slate-400">No invoices found</p>
          )}
        </div>
      </div>
    );
  }

  if (result.tool === "list_bills") {
    const items = result.data as unknown as {
      id: string;
      number: string | null;
      supplier: string;
      dueDate: string;
      total: number;
      outstanding: number;
      status: string;
    }[];
    return (
      <div className="overflow-hidden rounded-xl border border-amber-200 bg-card text-xs">
        <div className="flex items-center justify-between border-b border-amber-200 bg-amber-50 px-3.5 py-2.5">
          <div className="flex items-center gap-1.5 font-semibold text-amber-800">
            <Receipt className="h-3.5 w-3.5" />
            Bills
            <span className="text-xs font-normal text-amber-500">({items.length})</span>
          </div>
          <Link href="/bills" className="text-amber-400 transition-colors hover:text-amber-600">
            <ExternalLink className="h-3 w-3" />
          </Link>
        </div>
        <div className="max-h-56 divide-y divide-slate-100 overflow-y-auto">
          {items.map((b) => (
            <Link
              key={b.id}
              href={`/bills/${b.id}`}
              className="flex items-center gap-3 px-3.5 py-2.5 transition-colors hover:bg-amber-50"
            >
              <div className="min-w-0 flex-1">
                <div className="mb-0.5 flex items-center gap-1.5">
                  <span className="font-semibold text-slate-800">{b.number ?? "—"}</span>
                  <StatusBadge status={b.status} />
                </div>
                <p className="truncate text-slate-500">
                  {b.supplier} · Due {fmtDate(b.dueDate)}
                </p>
              </div>
              <span className="shrink-0 font-semibold text-slate-800 tabular-nums">
                {fmt(b.outstanding)}
              </span>
            </Link>
          ))}
          {items.length === 0 && <p className="py-6 text-center text-slate-400">No bills found</p>}
        </div>
      </div>
    );
  }

  // ── Invoice / Bill detail ─────────────────────────────────────────────────

  if (result.tool === "get_invoice" || result.tool === "get_bill") {
    const isInvoice = result.tool === "get_invoice";
    const Icon = isInvoice ? FileText : Receipt;
    const href = isInvoice ? `/invoices/${d?.id}` : `/bills/${d?.id}`;
    const party = isInvoice ? (d?.customer as string) : (d?.supplier as string);
    const partyLabel = isInvoice ? "Customer" : "Supplier";
    const total = d?.total as number;
    const outstanding = d?.outstanding as number;
    const lines = d?.lines as
      | { description: string; quantity: number; unitPrice: number; amount: number }[]
      | undefined;
    const isPartial = outstanding > 0 && outstanding < total;

    return (
      <Link
        href={href}
        className="group block overflow-hidden rounded-xl border border-slate-200 bg-card text-xs transition-colors hover:bg-slate-50"
      >
        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-3.5 py-2.5">
          <div className="flex items-center gap-1.5 font-semibold text-slate-700">
            <Icon className="h-3.5 w-3.5" />
            {isInvoice ? "Invoice" : "Bill"} {(d?.number as string) ?? "—"}
          </div>
          <div className="flex items-center gap-2">
            <StatusBadge status={d?.status as string} />
            <ExternalLink className="h-3 w-3 text-slate-400 opacity-0 transition-opacity group-hover:opacity-100" />
          </div>
        </div>
        <div className="space-y-1.5 px-3.5 py-3 text-slate-700">
          <Row label={partyLabel} value={<span className="text-slate-900">{party}</span>} />
          <Row label="Issued" value={fmtDate(d?.date)} />
          <Row label="Due" value={fmtDate(d?.dueDate)} />
        </div>
        {lines && lines.length > 0 && (
          <div className="max-h-36 divide-y divide-slate-100 overflow-y-auto border-t border-slate-100">
            {lines.map((l, i) => (
              <div
                key={i}
                className="grid grid-cols-[1fr_auto_auto] gap-x-3 px-3.5 py-1.5 text-slate-600"
              >
                <span className="truncate">{l.description}</span>
                <span className="text-xs text-slate-400 tabular-nums">
                  {l.quantity}×{fmt(l.unitPrice)}
                </span>
                <span className="text-right font-medium text-slate-700 tabular-nums">
                  {fmt(l.amount)}
                </span>
              </div>
            ))}
          </div>
        )}
        <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-3.5 py-2.5">
          <span className="text-slate-500">Total</span>
          <div className="text-right">
            <span className="font-bold text-slate-900 tabular-nums">{fmt(total)}</span>
            {isPartial && (
              <p className="text-xs text-amber-600 tabular-nums">
                {fmt(outstanding)} outstanding
              </p>
            )}
          </div>
        </div>
      </Link>
    );
  }

  // ── Contacts list ─────────────────────────────────────────────────────────

  if (result.tool === "list_contacts") {
    const items = result.data as unknown as {
      id: string;
      name: string;
      type: string;
      email: string | null;
    }[];
    return (
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-card text-xs">
        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-3.5 py-2.5">
          <div className="flex items-center gap-1.5 font-semibold text-slate-700">
            <Users className="h-3.5 w-3.5" />
            Contacts
            <span className="text-xs font-normal text-slate-400">({items.length})</span>
          </div>
          <Link href="/contacts" className="text-slate-400 transition-colors hover:text-slate-600">
            <ExternalLink className="h-3 w-3" />
          </Link>
        </div>
        <div className="max-h-56 divide-y divide-slate-100 overflow-y-auto">
          {items.map((c) => (
            <div key={c.id} className="flex items-center gap-3 px-3.5 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium text-slate-800">{c.name}</p>
                {c.email && <p className="truncate text-slate-400">{c.email}</p>}
              </div>
              <span
                className={`inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-xs font-medium capitalize ${CONTACT_TYPE_COLORS[c.type] ?? "bg-slate-100 text-slate-600"}`}
              >
                {c.type.toLowerCase()}
              </span>
            </div>
          ))}
          {items.length === 0 && (
            <p className="py-6 text-center text-slate-400">No contacts found</p>
          )}
        </div>
      </div>
    );
  }

  // ── Accounts list ─────────────────────────────────────────────────────────

  if (result.tool === "list_accounts") {
    const items = result.data as unknown as { code: string; name: string; type: string }[];
    return (
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-card text-xs">
        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-3.5 py-2.5">
          <div className="flex items-center gap-1.5 font-semibold text-slate-700">
            <BookOpen className="h-3.5 w-3.5" />
            Chart of Accounts
            <span className="text-xs font-normal text-slate-400">({items.length})</span>
          </div>
          <Link href="/accounts" className="text-slate-400 transition-colors hover:text-slate-600">
            <ExternalLink className="h-3 w-3" />
          </Link>
        </div>
        <div className="max-h-56 divide-y divide-slate-100 overflow-y-auto">
          {items.map((a) => (
            <div
              key={a.code}
              className="grid grid-cols-[40px_1fr_auto] items-center gap-3 px-3.5 py-2"
            >
              <span className="font-mono text-xs text-slate-400">{a.code}</span>
              <span className="truncate font-medium text-slate-800">{a.name}</span>
              <span
                className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium capitalize ${ACCT_TYPE_COLORS[a.type] ?? "bg-slate-100 text-slate-600"}`}
              >
                {a.type.toLowerCase()}
              </span>
            </div>
          ))}
          {items.length === 0 && (
            <p className="py-6 text-center text-slate-400">No accounts found</p>
          )}
        </div>
      </div>
    );
  }

  // ── Account balance ───────────────────────────────────────────────────────

  if (result.tool === "get_account_balance") {
    const balance = d?.balance as number;
    const isNeg = balance < 0;
    return (
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-card text-xs">
        <div className="flex items-center gap-1.5 border-b border-slate-200 bg-slate-50 px-3.5 py-2.5 font-semibold text-slate-700">
          <BookOpen className="h-3.5 w-3.5" />
          Account Balance
        </div>
        <div className="flex items-center justify-between gap-4 px-3.5 py-3">
          <div className="min-w-0">
            <p className="truncate font-semibold text-slate-900">
              <span className="mr-1.5 font-mono text-slate-400">{d?.code as string}</span>
              {d?.name as string}
            </p>
            <span
              className={`mt-1 inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium capitalize ${ACCT_TYPE_COLORS[d?.type as string] ?? "bg-slate-100 text-slate-600"}`}
            >
              {(d?.type as string)?.toLowerCase()}
            </span>
          </div>
          <span
            className={`shrink-0 text-lg font-bold tabular-nums ${isNeg ? "text-red-600" : "text-slate-900"}`}
          >
            {isNeg && "−"}
            {fmt(Math.abs(balance))}
          </span>
        </div>
      </div>
    );
  }

  // ── Transactions search ───────────────────────────────────────────────────

  if (result.tool === "search_transactions") {
    const items = result.data as unknown as {
      id: string;
      date: string;
      description: string;
      lines: { account: string; debit: number | null; credit: number | null }[];
    }[];
    return (
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-card text-xs">
        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-3.5 py-2.5">
          <div className="flex items-center gap-1.5 font-semibold text-slate-700">
            <Search className="h-3.5 w-3.5" />
            Transactions
            <span className="text-xs font-normal text-slate-400">({items.length})</span>
          </div>
          <Link
            href="/transactions"
            className="text-slate-400 transition-colors hover:text-slate-600"
          >
            <ExternalLink className="h-3 w-3" />
          </Link>
        </div>
        <div className="max-h-64 divide-y divide-slate-100 overflow-y-auto">
          {items.map((e) => (
            <div key={e.id} className="space-y-1.5 px-3.5 py-2.5">
              <div className="flex items-center justify-between gap-3">
                <span className="truncate font-medium text-slate-800">{e.description}</span>
                <span className="shrink-0 text-slate-400">{fmtDate(e.date)}</span>
              </div>
              {e.lines.slice(0, 2).map((l, i) => (
                <div key={i} className="grid grid-cols-[1fr_72px] gap-2 text-slate-500">
                  <span className="truncate">{l.account}</span>
                  <span className="text-right text-xs tabular-nums">
                    {l.debit ? `DR ${fmt(l.debit)}` : `CR ${fmt(l.credit)}`}
                  </span>
                </div>
              ))}
              {e.lines.length > 2 && (
                <p className="text-xs text-slate-400">+{e.lines.length - 2} more lines</p>
              )}
            </div>
          ))}
          {items.length === 0 && (
            <p className="py-6 text-center text-slate-400">No transactions found</p>
          )}
        </div>
      </div>
    );
  }

  // ── Profit & Loss ─────────────────────────────────────────────────────────

  if (result.tool === "get_profit_and_loss") {
    const income = d?.income as Record<string, number>;
    const expenses = d?.expenses as Record<string, number>;
    const period = d?.period as { startDate: string; endDate: string };
    const net = d?.netProfit as number;
    const isLoss = net < 0;
    return (
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-card text-xs">
        <div className="border-b border-slate-200 bg-slate-50 px-3.5 py-2.5">
          <div className="flex items-center gap-1.5 font-semibold text-slate-700">
            <TrendingUp className="h-3.5 w-3.5" />
            Profit & Loss
          </div>
          <p className="mt-0.5 text-slate-400">
            {fmtDate(period?.startDate)} – {fmtDate(period?.endDate)}
          </p>
        </div>
        <div className="max-h-64 overflow-y-auto">
          {/* Income */}
          <div className="space-y-1.5 px-3.5 py-2.5">
            <p className="text-xs font-semibold tracking-widest text-emerald-600 uppercase">
              Income
            </p>
            {Object.entries(income ?? {}).map(([name, val]) => (
              <div key={name} className="grid grid-cols-[1fr_auto] gap-3 text-slate-700">
                <span className="truncate text-slate-500">{name}</span>
                <span className="tabular-nums">{fmt(val)}</span>
              </div>
            ))}
            <div className="grid grid-cols-[1fr_auto] gap-3 border-t border-slate-100 pt-1.5 font-semibold text-emerald-700">
              <span>Total Income</span>
              <span className="tabular-nums">{fmt(d?.totalIncome)}</span>
            </div>
          </div>
          {/* Expenses */}
          <div className="space-y-1.5 border-t border-slate-100 px-3.5 py-2.5">
            <p className="text-xs font-semibold tracking-widest text-red-500 uppercase">
              Expenses
            </p>
            {Object.entries(expenses ?? {}).map(([name, val]) => (
              <div key={name} className="grid grid-cols-[1fr_auto] gap-3 text-slate-700">
                <span className="truncate text-slate-500">{name}</span>
                <span className="tabular-nums">{fmt(val)}</span>
              </div>
            ))}
            <div className="grid grid-cols-[1fr_auto] gap-3 border-t border-slate-100 pt-1.5 font-semibold text-red-600">
              <span>Total Expenses</span>
              <span className="tabular-nums">{fmt(d?.totalExpenses)}</span>
            </div>
          </div>
        </div>
        <div
          className={`grid grid-cols-[1fr_auto] gap-3 border-t-2 px-3.5 py-3 text-sm font-bold ${isLoss ? "border-red-300 bg-red-50 text-red-700" : "border-emerald-300 bg-emerald-50 text-emerald-800"}`}
        >
          <span>{isLoss ? "Net Loss" : "Net Profit"}</span>
          <span className="tabular-nums">{fmt(Math.abs(net))}</span>
        </div>
      </div>
    );
  }

  // ── Balance Sheet ─────────────────────────────────────────────────────────

  if (result.tool === "get_balance_sheet") {
    const sections = [
      {
        label: "Assets",
        data: d?.assets as Record<string, number>,
        total: d?.totalAssets as number,
        accent: "text-blue-600",
        border: "border-blue-200",
        bg: "bg-blue-50",
      },
      {
        label: "Liabilities",
        data: d?.liabilities as Record<string, number>,
        total: d?.totalLiabilities as number,
        accent: "text-red-600",
        border: "border-red-200",
        bg: "bg-red-50",
      },
      {
        label: "Equity",
        data: d?.equity as Record<string, number>,
        total: d?.totalEquity as number,
        accent: "text-purple-600",
        border: "border-purple-200",
        bg: "bg-purple-50",
      },
    ];
    return (
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-card text-xs">
        <div className="border-b border-slate-200 bg-slate-50 px-3.5 py-2.5">
          <div className="flex items-center gap-1.5 font-semibold text-slate-700">
            <Landmark className="h-3.5 w-3.5" />
            Balance Sheet
          </div>
          <p className="mt-0.5 text-slate-400">As of {fmtDate(d?.asOfDate)}</p>
        </div>
        <div className="max-h-64 divide-y divide-slate-100 overflow-y-auto">
          {sections.map(({ label, data, total, accent, border, bg }) => (
            <div key={label} className="space-y-1.5 px-3.5 py-2.5">
              <p className={`text-xs font-bold tracking-widest uppercase ${accent}`}>{label}</p>
              {Object.entries(data ?? {}).map(([name, val]) => (
                <div key={name} className="grid grid-cols-[1fr_auto] gap-3 text-slate-600">
                  <span className="truncate text-slate-500">{name}</span>
                  <span className="tabular-nums">{fmt(val)}</span>
                </div>
              ))}
              <div
                className={`grid grid-cols-[1fr_auto] gap-3 font-semibold ${accent} rounded-lg ${bg} border ${border} mt-1 px-2 py-1`}
              >
                <span>Total {label}</span>
                <span className="tabular-nums">{fmt(total)}</span>
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  // ── Trial Balance ─────────────────────────────────────────────────────────

  if (result.tool === "get_trial_balance") {
    const accounts = d?.accounts as Record<string, { debit: number; credit: number }>;
    const period = d?.period as { startDate: string; endDate: string };
    return (
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-card text-xs">
        <div className="border-b border-slate-200 bg-slate-50 px-3.5 py-2.5">
          <div className="flex items-center gap-1.5 font-semibold text-slate-700">
            <Table2 className="h-3.5 w-3.5" />
            Trial Balance
          </div>
          <p className="mt-0.5 text-slate-400">
            {fmtDate(period?.startDate)} – {fmtDate(period?.endDate)}
          </p>
        </div>
        <div className="max-h-64 overflow-y-auto">
          <div className="grid grid-cols-[1fr_76px_76px] border-b border-slate-200 bg-slate-50 px-3.5 py-1.5 text-xs font-semibold tracking-widest text-slate-400 uppercase">
            <span>Account</span>
            <span className="text-right">Debit</span>
            <span className="text-right">Credit</span>
          </div>
          {Object.entries(accounts ?? {}).map(([name, bal]) => (
            <div
              key={name}
              className="grid grid-cols-[1fr_76px_76px] border-b border-slate-100 px-3.5 py-1.5 text-slate-700 hover:bg-slate-50"
            >
              <span className="truncate text-slate-600">{name}</span>
              <span className="text-right text-slate-800 tabular-nums">
                {bal.debit > 0 ? fmt(bal.debit) : ""}
              </span>
              <span className="text-right text-slate-800 tabular-nums">
                {bal.credit > 0 ? fmt(bal.credit) : ""}
              </span>
            </div>
          ))}
          <div className="grid grid-cols-[1fr_76px_76px] border-t-2 border-slate-300 bg-slate-50 px-3.5 py-2 font-bold text-slate-900">
            <span>Total</span>
            <span className="text-right tabular-nums">{fmt(d?.totalDebit)}</span>
            <span className="text-right tabular-nums">{fmt(d?.totalCredit)}</span>
          </div>
        </div>
      </div>
    );
  }

  // ── AR / AP Aging ─────────────────────────────────────────────────────────

  if (result.tool === "get_ar_aging" || result.tool === "get_ap_aging") {
    const isAR = result.tool === "get_ar_aging";
    const aging = d?.aging as Record<string, number>;
    const details = d?.details as {
      customer?: string;
      supplier?: string;
      amount: number;
      daysOverdue: number;
    }[];
    const total = d?.total as number;
    const c = isAR
      ? {
          text: "text-blue-800",
          muted: "text-blue-500",
          track: "bg-blue-100",
          bar: "bg-blue-400",
          row: "hover:bg-blue-50",
          border: "border-blue-200",
          header: "bg-blue-50",
        }
      : {
          text: "text-amber-800",
          muted: "text-amber-500",
          track: "bg-amber-100",
          bar: "bg-amber-400",
          row: "hover:bg-amber-50",
          border: "border-amber-200",
          header: "bg-amber-50",
        };
    const buckets: [string, string][] = [
      ["current", "Current"],
      ["1-30", "1–30 d"],
      ["31-60", "31–60 d"],
      ["61-90", "61–90 d"],
      ["90+", "90+ d"],
    ];

    return (
      <div className={`rounded-xl border ${c.border} overflow-hidden bg-card text-xs`}>
        <div
          className={`flex items-center justify-between px-3.5 py-2.5 ${c.header} border-b ${c.border}`}
        >
          <div className={`flex items-center gap-1.5 font-semibold ${c.text}`}>
            <Clock className="h-3.5 w-3.5" />
            {isAR ? "AR Aging" : "AP Aging"}
          </div>
          <span className={`font-bold tabular-nums ${c.text}`}>{fmt(total)}</span>
        </div>
        <div className="space-y-2 px-3.5 py-3">
          {buckets.map(([key, label]) => {
            const val = aging?.[key] ?? 0;
            const pct = total > 0 ? Math.round((val / total) * 100) : 0;
            return (
              <div key={key} className="grid grid-cols-[52px_1fr_68px] items-center gap-2">
                <span className={`${c.muted} text-xs`}>{label}</span>
                <div className={`h-1.5 rounded-full ${c.track} overflow-hidden`}>
                  <div
                    className={`h-full rounded-full ${c.bar} transition-[color,background-color,border-color,box-shadow,transform,opacity,width]`}
                    style={{ width: `${pct}%` }}
                  />
                </div>
                <span className={`text-right font-medium tabular-nums ${c.text}`}>{fmt(val)}</span>
              </div>
            );
          })}
        </div>
        {details && details.length > 0 && (
          <div
            className={`border-t ${c.border} max-h-36 divide-y divide-slate-100 overflow-y-auto`}
          >
            {details.map((item, i) => (
              <div
                key={i}
                className={`flex items-center justify-between gap-3 px-3.5 py-2 ${c.row} transition-colors`}
              >
                <span className={`truncate ${c.text}`}>{item.customer ?? item.supplier}</span>
                <div className="flex shrink-0 items-center gap-1.5">
                  <span className={`font-semibold tabular-nums ${c.text}`}>{fmt(item.amount)}</span>
                  {item.daysOverdue > 0 && (
                    <span className={`text-xs ${c.muted}`}>{item.daysOverdue}d</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  return null;
}

// Tools whose results render as a rich card; the rest show as a summary line.
const CARD_TOOLS = new Set([
  "create_invoice",
  "create_bill",
  "create_journal_entry",
  "record_invoice_payment",
  "record_bill_payment",
  "void_invoice",
  "void_bill",
  "void_transaction",
  "send_invoice",
  "approve_bill",
  "create_contact",
  "update_contact",
  "create_account",
  "list_invoices",
  "list_bills",
  "get_invoice",
  "get_bill",
  "list_contacts",
  "list_accounts",
  "get_account_balance",
  "search_transactions",
  "get_profit_and_loss",
  "get_balance_sheet",
  "get_trial_balance",
  "get_ar_aging",
  "get_ap_aging",
]);

const PANEL_TOOLS = new Set(["show_view", "list_budgets", "get_spending_report", "list_recurring"]);

/** A pending card whose figures can be corrected, drawn as an A2UI panel. */
function EditableApproval({
  action,
  onDecide,
  disabled,
  drafts,
}: {
  /** Latest unsent corrections by action id, shared with "Approve all". */
  drafts: React.RefObject<Record<string, Record<string, string>>>;
  action: PendingAction;
  onDecide: Decide;
  disabled: boolean;
}) {
  const record = useMemo(() => {
    const fields = action.editable ?? [];
    const labels = new Set(fields.map((f) => f.label));
    // set_budgets lists every line as one text block; its fields replace it.
    const details = action.preview.fields.filter((f) => !labels.has(f.label) && f.label !== "Budgets" && f.label !== "Limit Amount" && f.label !== "Category");
    return makeSurface("ProposalForm", {
      actionId: action.id,
      title: action.preview.title,
      warning: action.preview.warning,
      fields,
      details,
    });
  }, [action]);
  return (
    <PanelBusy.Provider value={disabled}>
    <ChatSurface
      record={record}
      dated={false}
      onAction={({ name, context }) => {
        if (context.actionId !== action.id) return;
        if (name === "reject_action") return void onDecide(action.id, "reject");
        if (name !== "approve_action" && name !== "edit_action") return;
        const edits = JSON.parse(String(context.edits ?? "{}")) as Record<string, string>;
        drafts.current[action.id] = edits;
        if (name === "approve_action") void onDecide(action.id, "approve", edits);
      }}
    />
    </PanelBusy.Provider>
  );
}

function ApprovalCard({
  action,
  onDecide,
  disabled,
  fmt,
}: {
  action: PendingAction;
  onDecide: Decide;
  disabled: boolean;
  fmt: (v: unknown) => string;
}) {
  const result = action.result as ToolResult | undefined;
  if (action.status === "APPROVED" && result && CARD_TOOLS.has(result.tool)) {
    return <ToolResultCard result={result} fmt={fmt} />;
  }

  const tone =
    action.status === "APPROVED"
      ? "border-green-200 bg-green-50"
      : action.status === "FAILED"
        ? "border-red-200 bg-red-50"
        : action.status === "REJECTED"
          ? "border-slate-200 bg-slate-50 opacity-70"
          : "border-amber-200 bg-amber-50";

  return (
    <div
      className={`w-full rounded-xl border px-3.5 py-2.5 text-xs ${tone}`}
      data-testid="chat-approval-card"
      data-status={action.status}
    >
      <p className="mb-1.5 font-semibold">{action.preview.title}</p>
      {action.preview.fields.length > 0 && (
        <dl className="mb-2 space-y-0.5">
          {action.preview.fields.map((f) => (
            <div key={f.label} className="flex items-baseline justify-between gap-3">
              <dt className="shrink-0 opacity-60">{f.label}</dt>
              <dd className="text-right font-medium whitespace-pre-wrap tabular-nums">{f.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {action.preview.warning && (
        <p
          className="mb-2 rounded-md bg-amber-100 px-2 py-1.5 font-medium text-amber-900"
          role="note"
          data-testid="chat-approval-warning"
        >
          {action.preview.warning}
        </p>
      )}
      {action.status === "PENDING" && (
        <div className="flex gap-2">
          <Button
            size="sm"
            className="h-7 flex-1 text-xs"
            disabled={disabled}
            onClick={() => void onDecide(action.id, "approve")}
          >
            <CheckCircle2 className="mr-1 h-3.5 w-3.5" /> Approve
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="h-7 flex-1 text-xs"
            disabled={disabled}
            onClick={() => void onDecide(action.id, "reject")}
          >
            <XCircle className="mr-1 h-3.5 w-3.5" /> Reject
          </Button>
        </div>
      )}
      {action.status === "EXECUTING" && (
        <p className="flex items-center gap-1.5 text-slate-600">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Saving…
        </p>
      )}
      {action.status === "APPROVED" && (
        <p className="flex items-center gap-1.5 text-green-700">
          <CheckCircle2 className="h-3.5 w-3.5" />
          {action.summary || "Approved and saved"}
        </p>
      )}
      {action.status === "REJECTED" && (
        <p className="flex items-center gap-1.5 text-slate-600">
          <XCircle className="h-3.5 w-3.5" /> Rejected — nothing was saved
        </p>
      )}
      {action.status === "FAILED" && (
        <p className="flex items-center gap-1.5 text-red-700">
          <AlertCircle className="h-3.5 w-3.5" /> Not saved — {action.error}
        </p>
      )}
    </div>
  );
}

function MessageBubble({
  message,
  fmt,
  onDecide,
  onShowView,
  busy,
}: {
  message: Message;
  onShowView: (view: string, label: string) => void;
  fmt: (v: unknown) => string;
  onDecide: Decide;
  busy: boolean;
}) {
  const drafts = useRef<Record<string, Record<string, string>>>({});
  const isUser = message.role === "user";
  const surfaces = message.surfaces ?? [];
  const toolResults = (message.toolResults ?? []).filter(
    // A panel already shows these, so their plain cards would repeat it.
    (r) => (CARD_TOOLS.has(r.tool) || !r.success) && !(surfaces.length && PANEL_TOOLS.has(r.tool) && r.success)
  );

  return (
    <div className={`flex gap-2.5 ${isUser ? "flex-row-reverse" : ""}`}>
      <div
        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${isUser ? "bg-primary text-primary-foreground" : "bg-muted"}`}
      >
        {isUser ? <User className="h-3.5 w-3.5" /> : <Bot className="h-3.5 w-3.5" />}
      </div>
      <div
        className={`flex flex-col gap-2 ${surfaces.length || message.pendingActions?.some((a) => a.editable?.length) ? "min-w-0 flex-1" : "max-w-[85%]"} ${isUser ? "items-end" : "items-start"}`}
      >
        {message.content &&
          (stripToolCalls(message.content) ||
            (toolResults.length === 0 && !message.pendingActions?.length)) && (
            <div
              className={`rounded-2xl px-3.5 py-2 text-sm leading-relaxed ${isUser ? "bg-primary text-primary-foreground rounded-tr-sm" : "bg-muted rounded-tl-sm"}`}
            >
              <p className="whitespace-pre-wrap">
                {isUser ? message.content : plainText(stripToolCalls(message.content))}
              </p>
            </div>
          )}
        {toolResults.map((r, i) => (
          <ToolResultCard key={i} result={r} fmt={fmt} />
        ))}
        <PanelBusy.Provider value={busy}>
          {surfaces.map((record) =>
            record.component === "PlanBuilder" ? (
              <PlanPanel key={record.surfaceId} record={record} onShowPlan={() => onShowView("plan", "Plan my month")} />
            ) : record.component === "FixCategories" || record.component === "BillsDue" ? (
              <ListPanel key={record.surfaceId} record={record} />
            ) : (
              <ChatSurface key={record.surfaceId} record={record} />
            )
          )}
        </PanelBusy.Provider>
        {(message.pendingActions ?? []).map((a) => (
          a.status === "PENDING" && a.editable?.length ? (
            <EditableApproval key={a.id} action={a} onDecide={onDecide} disabled={busy} drafts={drafts} />
          ) : (
            <ApprovalCard key={a.id} action={a} onDecide={onDecide} disabled={busy} fmt={fmt} />
          )
        ))}
        {(message.pendingActions ?? []).filter((a) => a.status === "PENDING").length > 1 && (
          <Button
            size="sm"
            variant="secondary"
            className="h-7 text-xs"
            disabled={busy}
            onClick={async () => {
              for (const a of message.pendingActions ?? []) {
                if (a.status === "PENDING") await onDecide(a.id, "approve", drafts.current[a.id]);
              }
            }}
          >
            <CheckCircle2 className="mr-1 h-3.5 w-3.5" /> Approve all
          </Button>
        )}
      </div>
    </div>
  );
}

export function ChatPanel() {
  const [isOpen, setIsOpen] = useState(false);

  useEffect(() => {
    const handler = () => setIsOpen(true);
    window.addEventListener("open-chat", handler);
    return () => window.removeEventListener("open-chat", handler);
  }, []);
  const [showHistory, setShowHistory] = useState(false);
  const [wide, setWide] = useState(false);
  const [input, setInput] = useState("");
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [isThinking, setIsThinking] = useState(false);
  const [streamingContent, setStreamingContent] = useState("");
  const [loadConvId, setLoadConvId] = useState<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // The box grows with what's typed or dictated (up to ~6 lines, then scrolls),
  // so a long dictated sentence wraps instead of running off to the side.
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [input]);
  const abortRef = useRef<AbortController | null>(null);
  // What was in the box when voice text started arriving — live text is
  // shown after it and replaced on each update.
  const voiceBaseRef = useRef<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const { toast } = useToast();

  const utils = trpc.useUtils();
  const { data: orgData } = trpc.org.get.useQuery(undefined, { enabled: isOpen });
  // Asked on every page (the chat is closed): this starts the voice engine's
  // one-time warm-up in the background, so the first recording isn't slow.
  trpc.voice.status.useQuery(undefined, { retry: false });
  const fmt = (v: unknown) => formatCurrency(Number(v ?? 0), orgData?.currency ?? "USD");

  const { data: conversations, refetch: refetchConversations } =
    trpc.chat.listConversations.useQuery(undefined, { enabled: isOpen, retry: false });

  const { data: conversationData } = trpc.chat.getConversation.useQuery(
    { id: loadConvId! },
    { enabled: !!loadConvId, retry: false }
  );

  useEffect(() => {
    if (conversationData?.messages && loadConvId) {
      setMessages(
        conversationData.messages.map((m) => ({
          id: m.id,
          role: m.role as "user" | "assistant",
          content: m.content,
          toolCalls: m.toolCalls as unknown[] | undefined,
          toolResults: m.toolResults as unknown as ToolResult[] | undefined,
          pendingActions: m.pendingActions as unknown as PendingAction[] | undefined,
          surfaces: m.surfaces as unknown as ChatSurfaceRecord[] | undefined,
          createdAt: m.createdAt,
        }))
      );
      setConversationId(loadConvId);
      setLoadConvId(null);
    }
  }, [conversationData, loadConvId]);

  const handleStreamMessage = useCallback(
    // userMessage null = continue the turn after the user answered the
    // assistant's proposed actions (no new user bubble).
    // `view` asks for a panel directly (a suggestion chip), with no model call.
    async (userMessage: string | null, view?: string) => {
      setIsStreaming(true);
      setIsThinking(true);
      setStreamingContent("");

      const controller = new AbortController();
      abortRef.current = controller;

      try {
        const res = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            view
              ? { view, conversationId: conversationId ?? undefined }
              : userMessage === null
              ? { resume: true, conversationId }
              : { message: userMessage, conversationId: conversationId ?? undefined }
          ),
          signal: controller.signal,
          credentials: "include",
        });

        if (!res.ok || !res.body) {
          throw new Error(`Server returned ${res.status}`);
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let finalContent = "";
        let finalToolCalls: unknown[] = [];
        let finalToolResults: ToolResult[] = [];
        let finalPending: PendingAction[] = [];
        let finalSurfaces: ChatSurfaceRecord[] = [];
        let streamConvId = conversationId;

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const events = buffer.split("\n\n");
          buffer = events.pop() ?? "";

          for (const event of events) {
            if (!event.trim()) continue;
            const lines = event.split("\n");
            let eventType = "";
            let eventData = "";

            for (const line of lines) {
              if (line.startsWith("event: ")) eventType = line.slice(7).trim();
              else if (line.startsWith("data: ")) eventData = line.slice(6);
            }

            if (!eventType || !eventData) continue;

            let data: Record<string, unknown>;
            try {
              data = JSON.parse(eventData);
            } catch {
              continue;
            }

            switch (eventType) {
              case "start":
                streamConvId = data.conversationId as string;
                setConversationId(data.conversationId as string);
                break;
              case "thinking":
                setIsThinking(true);
                break;
              case "token":
                setIsThinking(false);
                finalContent += data.content as string;
                setStreamingContent(plainText(stripToolCalls(finalContent)));
                break;
              case "tool_result":
                finalToolResults = [...finalToolResults, data as unknown as ToolResult];
                break;
              case "done":
                finalContent = (data.content as string) || finalContent;
                finalToolCalls = (data.toolCalls as unknown[]) || [];
                finalToolResults = (data.toolResults as ToolResult[]) || finalToolResults;
                finalPending = (data.pendingActions as PendingAction[]) || [];
                finalSurfaces = (data.surfaces as ChatSurfaceRecord[]) || [];
                break;
              case "error":
                throw new Error(data.message as string);
            }
          }
        }

        setMessages((prev) => [
          ...prev,
          {
            id: `assistant-${Date.now()}`,
            role: "assistant",
            content: finalContent,
            toolCalls: finalToolCalls,
            toolResults: finalToolResults,
            pendingActions: finalPending,
            surfaces: finalSurfaces,
            createdAt: new Date(),
          },
        ]);

        if (streamConvId && streamConvId !== conversationId) {
          setConversationId(streamConvId);
        }
        refetchConversations();
      } catch (err) {
        if ((err as Error).name !== "AbortError") {
          toast({
            variant: "destructive",
            title: (err as Error).message || "Failed to get response",
          });
        }
      } finally {
        setIsStreaming(false);
        setIsThinking(false);
        setStreamingContent("");
        abortRef.current = null;
      }
    },
    [conversationId, toast, refetchConversations]
  );

  const setActionState = (updated: PendingAction) =>
    setMessages((prev) =>
      prev.map((m) =>
        m.pendingActions?.some((a) => a.id === updated.id)
          ? {
              ...m,
              pendingActions: m.pendingActions.map((a) => (a.id === updated.id ? updated : a)),
            }
          : m
      )
    );

  const decideAction = useCallback<Decide>(
    async (actionId, decision, edits) => {
      const current = messages
        .flatMap((m) => m.pendingActions ?? [])
        .find((a) => a.id === actionId);
      const corrected = Object.keys(edits ?? {}).length > 0;
      // A corrected card stays on screen until the server accepts it, so a refusal
      // doesn't wipe what was typed. Double submits are stopped server-side.
      if (current && decision === "approve" && !corrected) setActionState({ ...current, status: "EXECUTING" });
      try {
        const res = await fetch("/api/chat/actions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: actionId, decision, edits }),
          credentials: "include",
        });
        // 422 carries the reason a corrected value was refused.
        if (!res.ok) {
          throw new Error(res.status === 422 ? await res.text() : `Server returned ${res.status}`);
        }
        const { action, resume } = (await res.json()) as {
          action: PendingAction;
          resume: boolean;
        };
        setActionState(action);
        // Refresh whatever page is open so the new transaction/invoice/etc.
        // shows up right away.
        if (action.status === "APPROVED") void utils.invalidate();
        // Multi-step requests carry on (e.g. add stages to the new pipeline).
        if (resume) void handleStreamMessage(null);
      } catch (err) {
        if (current && !corrected) setActionState(current);
        toast({
          variant: "destructive",
          title: (err as Error).message || "Couldn't update the action",
        });
      }
    },
    [messages, utils, handleStreamMessage, toast]
  );

  const deleteConversation = trpc.chat.deleteConversation.useMutation({
    onSuccess: () => {
      refetchConversations();
      if (conversationId) {
        setConversationId(null);
        setMessages([]);
      }
    },
  });

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const handleSend = useCallback(() => {
    const trimmed = input.trim();
    if (!trimmed || isStreaming) return;

    setMessages((prev) => [
      ...prev,
      {
        id: `temp-${Date.now()}`,
        role: "user",
        content: trimmed,
        createdAt: new Date(),
      },
    ]);
    setInput("");

    handleStreamMessage(trimmed);
  }, [input, isStreaming, handleStreamMessage]);

  const showView = useCallback(
    (view: string, label: string) => {
      if (isStreaming) return;
      setMessages((prev) => [...prev, { id: `temp-${Date.now()}`, role: "user", content: label, createdAt: new Date() }]);
      void handleStreamMessage(label, view);
    },
    [isStreaming, handleStreamMessage]
  );

  // Send a message the app wrote on the user's behalf (after an upload).
  const sendAuto = useCallback(
    (text: string) => {
      if (isStreaming) return;
      setMessages((prev) => [
        ...prev,
        { id: `temp-${Date.now()}`, role: "user", content: text, createdAt: new Date() },
      ]);
      handleStreamMessage(text);
    },
    [isStreaming, handleStreamMessage]
  );

  const handleNewChat = () => {
    setConversationId(null);
    setMessages([]);
    setShowHistory(false);
    inputRef.current?.focus();
  };

  const loadConversation = (id: string) => {
    setLoadConvId(id);
    setShowHistory(false);
  };

  if (!isOpen) {
    return (
      <button
        onClick={() => setIsOpen(true)}
        aria-label="Open AI assistant"
        className="bg-primary text-primary-foreground hover:bg-primary/90 fixed right-6 bottom-6 z-50 flex h-12 w-12 items-center justify-center rounded-full shadow-lg transition-[color,background-color,border-color,box-shadow,transform,opacity,width] hover:scale-105 active:scale-95"
      >
        <MessageSquare className="h-5 w-5" />
      </button>
    );
  }

  return (
    <div className={`bg-background fixed right-4 bottom-4 z-50 flex h-[min(600px,calc(100vh-2rem))] ${wide ? "w-[min(640px,calc(100vw-2rem))]" : "w-[min(400px,calc(100vw-2rem))]"} flex-col sm:right-6 sm:bottom-6 rounded-2xl border shadow-2xl`}>
      {/* Header */}
      <div className="flex items-center gap-2 border-b px-4 py-3">
        {showHistory ? (
          <Button aria-label="Back to chat"
            variant="ghost"
            size="icon"
            className="hit-area h-7 w-7"
            onClick={() => setShowHistory(false)}
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
        ) : null}
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <Bot className="text-primary h-4 w-4 shrink-0" />
          <h3 className="truncate text-sm font-semibold">
            {showHistory ? "Chat History" : "Finance Assistant"}
          </h3>
        </div>
        <div className="flex items-center gap-1">
          {!showHistory && (
            <>
              <Button aria-label="Chat history"
                variant="ghost"
                size="icon"
                className="hit-area h-7 w-7"
                onClick={() => setShowHistory(true)}
                title="History"
              >
                <MessageSquare className="h-3.5 w-3.5" />
              </Button>
              <Button aria-label="New chat"
                variant="ghost"
                size="icon"
                className="hit-area h-7 w-7"
                onClick={handleNewChat}
                title="New chat"
              >
                <Plus className="h-3.5 w-3.5" />
              </Button>
            </>
          )}
          <Button
            aria-label={wide ? "Narrow chat" : "Widen chat"}
            title={wide ? "Narrow" : "Widen"}
            variant="ghost"
            size="icon"
            className="hit-area hidden h-7 w-7 sm:inline-flex"
            onClick={() => setWide((w) => !w)}
          >
            {wide ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
          </Button>
          <Button aria-label="Close chat" variant="ghost" size="icon" className="hit-area h-7 w-7" onClick={() => setIsOpen(false)}>
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      {/* History view */}
      {showHistory ? (
        <div className="flex-1 overflow-y-auto p-2">
          {!conversations?.length ? (
            <p className="text-muted-foreground py-8 text-center text-sm">No conversations yet</p>
          ) : (
            <div className="space-y-1">
              {conversations.map((conv) => (
                <div
                  key={conv.id}
                  className={`hover:bg-muted flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 transition-colors ${conv.id === conversationId ? "bg-muted" : ""}`}
                  onClick={() => loadConversation(conv.id)}
                >
                  <MessageSquare className="text-muted-foreground h-3.5 w-3.5 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm">{conv.title || "Untitled"}</p>
                    <p className="text-muted-foreground text-xs">{conv._count.messages} messages</p>
                  </div>
                  <Button aria-label="Delete conversation"
                    variant="ghost"
                    size="icon"
                    className="h-6 w-6 shrink-0 opacity-0 group-hover:opacity-100"
                    onClick={(e) => {
                      e.stopPropagation();
                      deleteConversation.mutate({ id: conv.id });
                    }}
                  >
                    <Trash2 className="h-3 w-3" />
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <>
          {/* Messages */}
          <div role="log" aria-live="polite" aria-label="Conversation" className="flex-1 space-y-4 overflow-y-auto p-4">
            {messages.length === 0 && (
              <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
                <div className="bg-primary/10 flex h-12 w-12 items-center justify-center rounded-full">
                  <Bot className="text-primary h-6 w-6" />
                </div>
                <div>
                  <p className="text-sm font-medium">How can I help?</p>
                  <p className="text-muted-foreground mt-1 max-w-[250px] text-xs">
                    Record expenses, set budgets, check goals and get advice on your spending — all
                    through chat.
                  </p>
                </div>
                <div className="mt-2 flex flex-wrap justify-center gap-2">
                  {[
                    { view: "budget", label: "How am I doing?" },
                    { view: "spending", label: "Where did my money go?" },
                    { view: "plan", label: "Plan my month" },
                    { view: "uncategorised", label: "Fix uncategorised" },
                    { view: "bills", label: "Bills due" },
                  ].map((chip) => (
                    <button
                      key={chip.view}
                      className="bg-primary/10 text-primary hover:bg-primary/15 rounded-full px-3 py-1.5 text-xs font-medium transition-colors"
                      onClick={() => showView(chip.view, chip.label)}
                    >
                      {chip.label}
                    </button>
                  ))}
                </div>
                <div className="grid w-full grid-cols-2 gap-2">
                  {[
                    "I spent 40 on lunch today",
                    "Set my groceries budget to 400",
                    "Show my goals",
                    "Add 50 to my savings goal",
                  ].map((suggestion) => (
                    <button
                      key={suggestion}
                      className="hover:bg-muted rounded-lg border px-3 py-2 text-left text-xs transition-colors"
                      onClick={() => {
                        setInput(suggestion);
                        inputRef.current?.focus();
                      }}
                    >
                      {suggestion}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {messages.map((msg) => (
              <MessageBubble
                key={msg.id}
                message={msg}
                fmt={fmt}
                onDecide={decideAction}
                onShowView={showView}
                busy={isStreaming}
              />
            ))}
            {isStreaming && (
              <div className="flex gap-2.5">
                <div className="bg-muted flex h-7 w-7 shrink-0 items-center justify-center rounded-full">
                  <Bot className="h-3.5 w-3.5" />
                </div>
                <div className="flex max-w-[85%] flex-col items-start gap-2">
                  <div className="bg-muted rounded-2xl rounded-tl-sm px-3.5 py-2 text-sm leading-relaxed">
                    {streamingContent ? (
                      <p className="whitespace-pre-wrap">
                        {streamingContent}
                        <span className="bg-foreground/70 ml-0.5 inline-block h-4 w-1.5 animate-pulse align-middle" />
                      </p>
                    ) : (
                      <div className="flex items-center gap-2 py-0.5">
                        <span className="bg-foreground/50 h-1.5 w-1.5 animate-pulse motion-reduce:animate-none rounded-full [animation-delay:0ms]" />
                        <span className="bg-foreground/50 h-1.5 w-1.5 animate-pulse motion-reduce:animate-none rounded-full [animation-delay:150ms]" />
                        <span className="bg-foreground/50 h-1.5 w-1.5 animate-pulse motion-reduce:animate-none rounded-full [animation-delay:300ms]" />
                        {isThinking && (
                          <span className="text-muted-foreground ml-1 text-xs">Thinking...</span>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}
            <div ref={messagesEndRef} />
          </div>

          {/* Input */}
          <div className="border-t p-3">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleSend();
              }}
              className="flex items-end gap-2"
            >
              <textarea
                ref={inputRef}
                rows={1}
                placeholder="Ask me anything..."
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  // Enter sends; Shift+Enter is a new line. Not while an IME is composing.
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    handleSend();
                  }
                }}
                disabled={isStreaming}
                aria-label="Message"
                className="border-input placeholder:text-muted-foreground focus-visible:ring-primary/30 focus-visible:border-primary/60 disabled:bg-muted/50 max-h-40 min-h-9 flex-1 resize-none overflow-y-auto rounded-xl border bg-card px-3 py-2 text-sm leading-5 shadow-[0_1px_2px_0_rgb(0,0,0,0.05),0_0_0_1px_rgb(0,0,0,0.02)] transition-colors focus-visible:ring-2 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50"
              />
              
              <Button
                type="button"
                variant="ghost"
                size="icon"
                disabled={isStreaming}
                onClick={() => setImportOpen(true)}
                aria-label="Upload a statement, receipt or CSV"
                title="Upload a statement, receipt or CSV"
                className="shrink-0"
              >
                <Paperclip className="h-4 w-4" />
              </Button>
              <VoiceInputButton
                active={isOpen}
                disabled={isStreaming}
                onTranscript={(text, done) => {
                  if (voiceBaseRef.current === null)
                    voiceBaseRef.current = inputRef.current?.value ?? "";
                  const base = voiceBaseRef.current;
                  setInput(base.trim() && text ? `${base.trimEnd()} ${text}` : base || text);
                  if (done) {
                    voiceBaseRef.current = null;
                    inputRef.current?.focus();
                  }
                }}
              />
              <Button
                type="submit"
                size="icon"
                aria-label="Send message"
                disabled={!input.trim() || isStreaming}
                className="shrink-0"
              >
                {isStreaming ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Send className="h-4 w-4" />
                )}
              </Button>
            </form>
          </div>
        </>
      )}
      <ImportDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        currency={orgData?.currency ?? "USD"}
        onComplete={(info) => {
          void utils.invalidate();
          setImportOpen(false);
          if (info)
            sendAuto(
              `I just uploaded ${info.filename ?? "a file"} and ${info.count} transaction${info.count === 1 ? " was" : "s were"} imported. Give me a short summary of what came in.`
            );
        }}
      />
    </div>
  );
}
