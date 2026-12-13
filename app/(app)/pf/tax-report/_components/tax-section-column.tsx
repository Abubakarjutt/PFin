import { TaxSectionRow } from "./tax-section-row"

interface Section {
  id: string
  label: string
  reference: string
  type: "income" | "deduction"
  total: number
  transactionCount: number
}

interface Props {
  type: "income" | "deduction"
  sections: Section[]
  currency: string
  onSectionClick: (sectionId: string) => void
}

export function TaxSectionColumn({ type, sections, currency, onSectionClick }: Props) {
  const filtered = sections.filter(s => s.type === type)
  const heading  = type === "income" ? "Income" : "Deductions"

  return (
    <div className="min-w-0">
      <h2 className="mb-3 font-serif text-lg font-medium">{heading}</h2>
      <div className="flex flex-col gap-2">
        {filtered.map(section => (
          <TaxSectionRow
            key={section.id}
            section={section}
            currency={currency}
            onClick={() => onSectionClick(section.id)}
          />
        ))}
      </div>
    </div>
  )
}
