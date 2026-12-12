/**
 * The pay month drawn as a ruler: one notch per day from payday to the next, today marked,
 * with spending underneath on the same width. Spending that reaches past today is ahead of pace.
 * Made for the deep-forest panel.
 */
const shortDay = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric" });

export function PayRule({
  dayNumber,
  expectedDays,
  used,
  asOf,
}: {
  dayNumber: number;
  expectedDays: number;
  /** Share of the plan spent so far, 1 = all of it. */
  used: number;
  /** The day the numbers were read (YYYY-MM-DD); today when left out. */
  asOf?: string;
}) {
  const days = Math.max(expectedDays, dayNumber, 1);
  const start = asOf ? new Date(`${asOf}T12:00:00`) : new Date();
  start.setDate(start.getDate() - (dayNumber - 1));
  const next = new Date(start);
  next.setDate(next.getDate() + expectedDays);

  const todayAt = days > 1 ? ((dayNumber - 1) / (days - 1)) * 100 : 0;
  const total = Math.max(used, 1);
  const within = (Math.min(used, 1) / total) * 100;
  const beyond = used > 1 ? ((used - 1) / total) * 100 : 0;

  return (
    <div
      role="img"
      aria-label={`Day ${dayNumber} of ${expectedDays}. ${Math.round(used * 100)}% of the plan spent.`}
    >
      <div className="relative h-4 text-xs font-medium" style={{ color: "#C9A86A" }}>
        {/* centred on today's notch, pinned inside the panel at either end */}
        <span
          className="absolute top-0"
          style={{ left: `${todayAt}%`, transform: `translateX(-${todayAt}%)` }}
        >
          Today
        </span>
      </div>
      <div className="flex h-7 items-end justify-between">
        {Array.from({ length: days }, (_, i) => {
          const day = i + 1;
          const today = day === dayNumber;
          return (
            <span
              key={day}
              className="w-0.5 rounded-[2px]"
              style={{
                height: today ? "100%" : day === 1 || day % 7 === 1 ? "55%" : "32%",
                background: today
                  ? "#C9A86A"
                  : day < dayNumber
                    ? "rgba(244,243,239,0.8)"
                    : "rgba(244,243,239,0.24)",
              }}
            />
          );
        })}
      </div>
      <div
        className="mt-1.5 flex h-2 overflow-hidden rounded-full"
        style={{ background: "rgba(244,243,239,0.14)" }}
      >
        <div style={{ width: `${within}%`, background: "#93C4AE" }} />
        {beyond > 0 && <div style={{ width: `${beyond}%`, background: "#C05151" }} />}
      </div>
      <div
        className="mt-2 flex justify-between gap-3 text-xs"
        style={{ color: "rgba(244,243,239,0.72)" }}
      >
        <span>Paid {shortDay(start)}</span>
        <span>
          {dayNumber > expectedDays ? "Payday is due" : `Next pay around ${shortDay(next)}`}
        </span>
      </div>
    </div>
  );
}
