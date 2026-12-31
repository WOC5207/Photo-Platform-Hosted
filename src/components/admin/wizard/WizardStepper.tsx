"use client";

export default function WizardStepper({
  steps,
  currentIndex,
  onStepClick,
  stepAriaLabel
}: {
  steps: { key: string; label: string }[];
  currentIndex: number;
  /** Only steps already visited (index < currentIndex) are clickable. */
  onStepClick: (index: number) => void;
  stepAriaLabel: (index: number, label: string) => string;
}) {
  return (
    <ol className="grid grid-cols-2 gap-1.5 border-b border-border pb-3 @xl/wizard:grid-cols-4 @xl/wizard:gap-2 @xl/wizard:pb-4">
      {steps.map((step, index) => {
        const isCurrent = index === currentIndex;
        const isPast = index < currentIndex;
        return (
          <li key={step.key} className="min-w-0">
            <button
              type="button"
              aria-current={isCurrent ? "step" : undefined}
              aria-label={stepAriaLabel(index, step.label)}
              disabled={!isPast}
              onClick={() => onStepClick(index)}
              className={`inline-flex h-full min-h-11 w-full min-w-0 items-center gap-1.5 rounded-lg border px-2 py-1 text-left text-xs font-semibold transition-colors @xl/wizard:gap-2 @xl/wizard:px-3 @xl/wizard:text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 ${
                isCurrent
                  ? "border-accent bg-accent-surface text-fg"
                  : isPast
                    ? "border-border-strong bg-raised text-fg-muted hover:border-accent/30 hover:text-fg"
                    : "border-border text-fg-muted"
              } disabled:cursor-default`}
            >
              <span
                aria-hidden="true"
                className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-xs ${
                  isCurrent ? "bg-accent text-accent-fg" : "bg-control"
                }`}
              >
                {isPast ? "✓" : index + 1}
              </span>
              <span className="min-w-0 [overflow-wrap:anywhere]">{step.label}</span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}
