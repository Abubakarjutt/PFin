import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import { redirect } from "next/navigation";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { PrivacyTab } from "./_components/privacy-tab";
import { JurisdictionPicker } from "./_components/jurisdiction-picker";
import { CurrencyPicker } from "./_components/currency-picker";
import { BackupCard } from "./_components/backup-card";
import { SmsImportCard } from "./_components/sms-import-card";
import { CategoryRulesCard } from "./_components/category-rules-card";
import { VoiceInputCard } from "./_components/voice-input-card";
import { PageHeader } from "../_components/page-header";
import { AiEngineCard } from "./_components/ai-engine-card";

const CARD = "bg-card shadow-card rounded-2xl";

function Section({ title, note, children }: { title: string; note: string; children: React.ReactNode }) {
  return (
    <section className="grid gap-3 lg:grid-cols-[15rem_minmax(0,42rem)] lg:gap-8">
      <div>
        <h2 className="font-serif text-lg font-medium">{title}</h2>
        <p className="text-muted-foreground mt-1 text-sm">{note}</p>
      </div>
      <div className="flex min-w-0 flex-col gap-4">{children}</div>
    </section>
  );
}

export default async function SettingsPage() {
  const session = await auth();
  if (!session?.user?.id) redirect("/login");

  const user = await db.user.findUnique({
    where: { id: session.user.id },
    include: { organisation: true },
  });

  if (!user?.organisationId) redirect("/onboarding");

  return (
    <div className="flex min-h-full flex-col">
      {/* Header */}
      <PageHeader title="Settings" description="Manage your account and organisation." />

      <main className="mx-auto w-full max-w-6xl flex-1 space-y-10 px-4 py-6 md:px-8 md:py-8">
        <Section title="Account" note="Who this ledger belongs to.">
          <div className={CARD}>
            <dl className="divide-y text-sm">
                <div className="flex flex-wrap items-baseline justify-between gap-2 px-6 py-4">
                  <dt className="text-muted-foreground">Name</dt>
                  <dd className="min-w-0 font-medium break-words">{user.name ?? "—"}</dd>
                </div>
                <div className="flex flex-wrap items-baseline justify-between gap-2 px-6 py-4">
                  <dt className="text-muted-foreground">Email</dt>
                  <dd className="min-w-0 font-medium break-words">{user.email}</dd>
                </div>
                <div className="flex flex-wrap items-baseline justify-between gap-2 px-6 py-4">
                  <dt className="text-muted-foreground">Profile</dt>
                  <dd className="min-w-0 font-medium break-words">{user.organisation?.name}</dd>
                </div>
            </dl>
          </div>
          <Link
            href="/settings/billing"
            className={`${CARD} hover:bg-accent/40 group flex items-center gap-3 px-6 py-4 text-sm transition-colors`}
          >
            <span className="flex-1 font-medium">Billing &amp; subscription</span>
            <span className="text-muted-foreground">Free</span>
            <ChevronRight className="text-muted-foreground group-hover:text-foreground h-4 w-4" />
          </Link>
        </Section>

        <Section title="Money" note="How amounts are shown and how transactions are sorted.">
          <div className={`${CARD} divide-y`}>
            <div className="space-y-2 p-6">
              <h3 className="text-sm font-semibold">Currency</h3>
              <CurrencyPicker />
            </div>
            <div className="space-y-2 p-6">
              <h3 className="text-sm font-semibold">Tax jurisdiction</h3>
              <p className="text-muted-foreground text-xs">
                Decides which tax sections the Tax Report sorts your transactions into.
              </p>
              <JurisdictionPicker />
            </div>
          </div>
          <CategoryRulesCard />
        </Section>

        <Section title="Assistant" note="The AI chat and how you talk to it.">
          {/* The engine card shows in the desktop app only. */}
          <AiEngineCard />
          <VoiceInputCard />
        </Section>

        <Section title="Your data" note="Back it up, bring it in, take it out or delete it.">
          <BackupCard />
          {/* macOS only; the card hides itself elsewhere. */}
          <SmsImportCard />
          <PrivacyTab />
        </Section>
      </main>
    </div>
  );
}
