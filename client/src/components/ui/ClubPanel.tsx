import type { ReactNode } from "react";
import { Crown } from "lucide-react";

interface ClubPanelProps {
  id?: string;
  testId?: string;
  /** Parchment charter panel (Poker's original charter card) or dark felt panel. */
  variant?: "parchment" | "dark";
  className?: string;
  children: ReactNode;
  "aria-labelledby"?: string;
}

/**
 * Shared panel frame. `parchment` maps onto the original recovered
 * `.charter-card` paper stock; `dark` is the quiet mahogany surface used for
 * live table sections.
 */
export function ClubPanel({
  id,
  testId,
  variant = "parchment",
  className,
  children,
  ...rest
}: ClubPanelProps) {
  const classes = [
    variant === "parchment" ? "charter-card ui-panel ui-panel--parchment" : "ui-panel ui-panel--dark",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <section id={id} className={classes} data-testid={testId} {...rest}>
      {children}
    </section>
  );
}

interface ClubPanelHeaderProps {
  eyebrow: ReactNode;
  title: ReactNode;
  seal?: boolean;
  eyebrowTestId?: string;
  headingTestId?: string;
  sealTestId?: string;
  headingId?: string;
  className?: string;
}

export function ClubPanelHeader({
  eyebrow,
  title,
  seal = true,
  eyebrowTestId,
  headingTestId,
  sealTestId,
  headingId,
  className,
}: ClubPanelHeaderProps) {
  return (
    <div className={`charter-card__header ui-panel__header${className ? ` ${className}` : ""}`}>
      <div className="ui-panel__heading-copy">
        <div className="eyebrow" data-testid={eyebrowTestId}>
          <span className="eyebrow__line" /> {eyebrow}
        </div>
        <span className="ui-panel__purpose">Room settings</span>
        <h2 id={headingId} data-testid={headingTestId}>
          {title}
        </h2>
      </div>
      {seal ? (
        <div className="charter-seal" data-testid={sealTestId} aria-hidden="true">
          <Crown size={18} />
          <span>STJ</span>
        </div>
      ) : null}
    </div>
  );
}

export function PanelIntro({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <p className="charter-card__intro ui-panel__intro" data-testid={testId}>
      {children}
    </p>
  );
}

/** Thin ornamental divider used by dark panels. */
export function PanelRule() {
  return <div className="ui-panel__rule" aria-hidden="true" />;
}
