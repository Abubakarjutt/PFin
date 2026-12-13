"use client";
import { useState } from "react";
import Link from "next/link";
import { trpc } from "@/lib/trpc/client";
import { PageHeader } from "@/app/(app)/_components/page-header";
import { FiscalYearPicker } from "./_components/fiscal-year-picker";
import { StatStrip } from "@/app/(app)/_components/stat-strip";
import { COLORS } from "@/app/(app)/budgets/_components/types";
import { JurisdictionPicker } from "@/app/(app)/settings/_components/jurisdiction-picker";
import { formatCurrency, formatDay } from "@/lib/utils";
import { TaxSectionColumn } from "./_components/tax-section-column";
import { TaxSectionDrawer } from "./_components/tax-section-drawer";
import { Loader2 } from "lucide-react";

export default function TaxReportPage() {
  const { data: org } = trpc.org.get.useQuery();
  const currency = org?.currency ?? "USD";
  const fmt = (n: number) => formatCurrency(n, currency);

  const { data: yearsData, isLoading: yearsLoading } = trpc.taxReport.availableYears.useQuery(
    undefined,
    { enabled: !!org?.taxJurisdiction }
  );

  const currentFiscalYear = new Date().getFullYear();
  const [selectedYear, setSelectedYear] = useState<number>(currentFiscalYear);

  const years = yearsData?.years ?? [];
  // With a jurisdiction configured we only offer years that actually have
  // statement transactions. Without one we fall back to
  // the current fiscal year so the sales tax view is still navigable.
  const activeYear = years.length > 0 && !years.includes(selectedYear) ? years[0] : selectedYear;

  const { data: report, isLoading: reportLoading } = trpc.taxReport.get.useQuery(
    { fiscalYear: activeYear },
    { enabled: !!org?.taxJurisdiction && years.length > 0 }
  );

  const [drawerSectionId, setDrawerSectionId] = useState<string | null>(null);
  const drawerSection = report?.sections.find((s) => s.id === drawerSectionId) ?? null;

  const hasJurisdiction = !!org?.taxJurisdiction;
  const showPicker = years.length > 0;
  const pickerYears = years.length > 0 ? years : [activeYear];

  const isLoading = yearsLoading || reportLoading;

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title="Tax Report"
        description={report?.jurisdictionName ?? "Income tax"}
        action={
          showPicker ? (
            <FiscalYearPicker
              years={pickerYears}
              value={activeYear}
              onChange={(y) => {
                setSelectedYear(y);
              }}
            />
          ) : undefined
        }
      />

      <div className="mx-auto w-full max-w-6xl flex-1 overflow-y-auto px-4 py-6 md:px-8">
        {isLoading && (
          <div className="flex items-center justify-center py-16">
            <Loader2 className="h-6 w-6 animate-spin" style={{ color: "hsl(var(--muted-foreground))" }} />
          </div>
        )}

        {!isLoading && (
          <>
            {/* Income tax (personal finance) — needs a configured jurisdiction */}
            {hasJurisdiction ? (
              years.length === 0 ? (
                <div className="flex items-center justify-center py-16">
                  <div className="max-w-xs text-center">
                    <p className="mb-1 text-sm font-medium" style={{ color: "hsl(var(--foreground))" }}>
                      No transactions yet
                    </p>
                    <p className="mb-4 text-xs" style={{ color: "hsl(var(--muted-foreground))" }}>
                      Import bank statements to generate your income tax report.
                    </p>
                    <Link
                      href="/pf/transactions"
                      className="inline-block rounded-lg px-4 py-2 text-xs font-semibold"
                      style={{ background: "hsl(var(--primary))", color: "#fff" }}
                    >
                      Import Transactions
                    </Link>
                  </div>
                </div>
              ) : report ? (
                <>
                  <p className="text-muted-foreground mb-5 max-w-[70ch] text-sm">
                    An estimate from the transactions in this app. Check each section with a tax
                    professional before you file.
                  </p>

                  <div className="mb-8">
                    <StatStrip
                      items={[
                        { label: "Total income", value: fmt(report.summary.totalIncome) },
                        { label: "Total deductions", value: fmt(report.summary.totalDeductions) },
                        {
                          label: report.summary.taxableIncome < 0 ? "Tax loss" : "Taxable income",
                          value: fmt(Math.abs(report.summary.taxableIncome)),
                          tone: report.summary.taxableIncome < 0 ? COLORS.red : undefined,
                        },
                      ]}
                    />
                  </div>

                  <div className="grid gap-6 md:grid-cols-2">
                    <TaxSectionColumn
                      type="income"
                      sections={report.sections}
                      currency={currency}
                      onSectionClick={setDrawerSectionId}
                    />
                    <TaxSectionColumn
                      type="deduction"
                      sections={report.sections}
                      currency={currency}
                      onSectionClick={setDrawerSectionId}
                    />
                  </div>

                  <p className="mt-6 text-xs" style={{ color: "hsl(var(--muted-foreground))" }}>
                    Period: {formatDay(report.periodStart)} to {formatDay(report.periodEnd)}
                  </p>
                </>
              ) : null
            ) : (
              <div className="bg-card shadow-card mx-auto mt-6 max-w-lg space-y-4 rounded-2xl p-6">
                <div>
                  <h2 className="font-serif text-lg font-medium">Where do you file tax?</h2>
                  <p className="text-muted-foreground mt-1 text-sm">
                    Pick a place and your transactions are sorted into its income and deduction
                    sections. You can change it later in Settings.
                  </p>
                </div>
                <JurisdictionPicker />
              </div>
            )}

          </>
        )}
      </div>

      <TaxSectionDrawer
        section={drawerSection}
        fiscalYear={activeYear}
        currency={currency}
        open={!!drawerSectionId}
        onClose={() => setDrawerSectionId(null)}
      />
    </div>
  );
}
