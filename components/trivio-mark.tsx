/** The app's mark: three ledger rules and a clock. Colour comes from the text colour. */
export function TrivioMark({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" strokeLinecap="round" aria-hidden className={className}>
      <path d="M2 2h12v3H2zM2 7h8v2H2zM2 11h5v2H2z" />
      <circle cx="11" cy="12" r="2.5" />
      <path d="M11 10.75V12l.75.5" />
    </svg>
  );
}
