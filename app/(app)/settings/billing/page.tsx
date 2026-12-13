"use client";

import { Check } from "lucide-react";
import { trpc } from "@/lib/trpc/client";
import { PageHeader } from "@/app/(app)/_components/page-header";

const FEATURES = [
  "Unlimited AI statement extractions",
  "Unlimited transaction imports",
  "Budget & Goals tracking",
  "Full reports & CSV export",
];

export default function BillingPage() {
  const { data: org } = trpc.org.get.useQuery();

  return (
    <div className="flex min-h-full flex-col">
      <PageHeader title="Billing & subscription" description="Manage your plan" />

      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 md:px-8 md:py-8">
        {!org ? (
          <p className="text-muted-foreground text-sm">Loading…</p>
        ) : (
          <div className="bg-card shadow-card max-w-2xl divide-y rounded-2xl">
            <div className="p-6">
              <h2 className="font-serif text-2xl font-medium">Free and open source</h2>
              <p className="text-muted-foreground mt-1 text-sm">
                There is one plan, and you are on it. No account limits.
              </p>
            </div>
            <ul className="grid gap-x-6 gap-y-2 p-6 text-sm sm:grid-cols-2">
              {FEATURES.map((f) => (
                <li key={f} className="flex items-center gap-2">
                  <Check aria-hidden className="text-primary h-4 w-4 shrink-0" /> {f}
                </li>
              ))}
            </ul>
          </div>
        )}
      </main>
    </div>
  );
}
