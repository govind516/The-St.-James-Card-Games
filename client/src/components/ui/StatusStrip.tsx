import type { ReactNode } from "react";
import { Clock3 } from "lucide-react";

export interface StatusStripItem {
  label?: string;
  value: ReactNode;
  testId?: string;
  /** Additional class, e.g. `status-strip__item--strong`. */
  className?: string;
}

interface StatusStripProps {
  testId?: string;
  turnTestId?: string;
  live?: boolean;
  turnLabel: string;
  actorLabel?: string | null;
  timerLabel?: string;
  timerTestId?: string;
  timerLive?: boolean;
  items: StatusStripItem[];
  actions?: ReactNode;
  className?: string;
}

/**
 * Slim, persistent status strip pinned immediately above the live table:
 * whose turn it is, the absolute server clock, pot/round state and utilities.
 */
export default function StatusStrip({
  testId,
  turnTestId,
  live = false,
  turnLabel,
  actorLabel,
  timerLabel,
  timerTestId,
  timerLive = false,
  items,
  actions,
  className,
}: StatusStripProps) {
  return (
    <div
      className={`status-strip${live ? " status-strip--live" : ""}${className ? ` ${className}` : ""}`}
      data-testid={testId}
    >
      <div className="status-strip__main">
        <span className={`status-strip__dot${live ? " status-strip__dot--live" : ""}`} aria-hidden="true" />
        <strong data-testid={turnTestId} role="status" aria-live="polite">{turnLabel}</strong>
        {actorLabel ? <span className="status-strip__actor">{actorLabel}</span> : null}
      </div>
      <div className="status-strip__meta">
        {timerLabel !== undefined ? (
          <span
            className={`status-strip__timer${timerLive ? " status-strip__timer--live" : ""}`}
            data-testid={timerTestId}
          >
            <Clock3 size={13} /> {timerLabel}
          </span>
        ) : null}
        {items.map((item, idx) => (
          <span
            key={`${item.testId ?? item.label ?? idx}`}
            className={`status-strip__item${item.className ? ` ${item.className}` : ""}`}
            data-testid={item.testId}
          >
            {item.label ? <em>{item.label}</em> : null}
            {item.value}
          </span>
        ))}
        {actions ? <span className="status-strip__actions">{actions}</span> : null}
      </div>
    </div>
  );
}
