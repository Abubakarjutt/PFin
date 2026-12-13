import { TrivioMark } from "@/components/trivio-mark";

const FEATURES = [
  "Import bank statements & SMS alerts",
  "Auto-categorise your spending",
  "Budgets, goals & recurring bills",
  "Income-tax report by jurisdiction",
];

/** One month, one notch a day, longer at each week: the Overview's pay rule, at rest. */
function MonthRule() {
  return (
    <div aria-hidden className="mb-9 flex h-4 max-w-xs items-end justify-between">
      {Array.from({ length: 31 }, (_, day) => (
        <span key={day} className={`w-px bg-[#93C4AE] ${day % 7 === 0 ? "h-4 opacity-70" : "h-2 opacity-35"}`} />
      ))}
    </div>
  );
}

/** The frame every signed-out screen shares: the ledger on the left, the form on paper. */
export function AuthShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen">
      <aside
        className="relative hidden flex-col justify-between overflow-hidden p-12 text-[#F4F3EF] lg:flex lg:w-[44%] xl:p-16"
        style={{
          // Faint ruled lines over the deep forest.
          background:
            "repeating-linear-gradient(to bottom, transparent 0 30px, rgba(147,196,174,0.05) 30px 31px), linear-gradient(170deg, #081B12 0%, #0C2A1B 55%, #0E2D1D 100%)",
        }}
      >
        <div className="flex items-center gap-2.5">
          <TrivioMark className="h-6 w-6 text-[#93C4AE]" />
          <span className="font-serif text-lg">Trivio</span>
        </div>

        <div>
          <p className="mb-6 font-serif text-[clamp(2.5rem,4vw,3.75rem)] leading-[1.05] tracking-tight">
            <em>Know where</em>
            <br />
            <span className="text-[#93C4AE]">it all goes.</span>
          </p>
          <MonthRule />
          <ul className="space-y-3 text-sm text-[#F4F3EF]/75">
            {FEATURES.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        </div>

        <p className="text-xs text-[#F4F3EF]/55">Your data stays on your own machine.</p>
      </aside>

      <div className="bg-background flex min-w-0 flex-1 flex-col">
        <div className="app-mobile-header text-primary flex items-center gap-2 px-6 py-5 sm:px-10 lg:invisible">
          <TrivioMark className="h-5 w-5" />
          <span className="font-serif text-base">Trivio</span>
        </div>
        <main id="main-content" className="flex flex-1 items-center justify-center px-6 py-8 sm:px-10">
          <div className="w-full max-w-[420px]">{children}</div>
        </main>
      </div>
    </div>
  );
}

export function AuthHeading({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="mb-8">
      <h1 className="font-serif text-[2rem] leading-tight font-medium tracking-tight">{title}</h1>
      {children && <p className="text-muted-foreground mt-2 text-sm">{children}</p>}
    </div>
  );
}

export const AUTH_LABEL = "text-muted-foreground block text-xs font-semibold tracking-wider uppercase";
export const AUTH_SECONDARY =
  "bg-card hover:border-primary hover:text-primary border-border flex h-11 w-full items-center justify-center rounded-xl border text-sm font-semibold transition-colors";
