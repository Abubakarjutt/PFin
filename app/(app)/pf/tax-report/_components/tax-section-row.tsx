import { ChevronRight } from "lucide-react"
import { formatCurrency } from "@/lib/utils"

interface Section {
  id: string
  label: string
  reference: string
  type: "income" | "deduction"
  total: number
  transactionCount: number
}

interface Props {
  section: Section
  currency: string
  onClick: () => void
}

export function TaxSectionRow({ section, currency, onClick }: Props) {
  const fmt = (n: number) => formatCurrency(n, currency)
  const hasData = section.transactionCount > 0

  return (
    <button
      onClick={onClick}
      className={`flex w-full items-center gap-3 rounded-xl px-4 py-3 text-left transition-colors ${
        hasData ? "bg-card shadow-card hover:bg-accent/40" : "border-border hover:bg-card border border-dashed"
      }`}
    >
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{section.label}</p>
        <p className="text-muted-foreground mt-0.5 text-xs">{section.reference}</p>
      </div>
      <div className="shrink-0 text-right">
        <p className="num text-sm font-medium">{hasData ? fmt(section.total) : "—"}</p>
        {hasData && (
          <p className="text-muted-foreground text-xs">
            {section.transactionCount} transaction{section.transactionCount !== 1 ? "s" : ""}
          </p>
        )}
      </div>
      <ChevronRight className="text-muted-foreground h-4 w-4 shrink-0" />
    </button>
  )
}
