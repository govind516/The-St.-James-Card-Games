import type { ButtonHTMLAttributes, ReactNode } from "react";

export type ClubButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "quiet" | "gold";
export type ClubButtonSize = "sm" | "md" | "lg";

export interface ClubButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ClubButtonVariant;
  size?: ClubButtonSize;
  icon?: ReactNode;
  trailingIcon?: ReactNode;
  block?: boolean;
}

/**
 * Shared club button. Every game (Poker, UNO, Hub) composes this same
 * primitive so primary/secondary/danger affordances cannot drift apart.
 */
export default function ClubButton({
  variant = "ghost",
  size = "md",
  icon,
  trailingIcon,
  block = false,
  className,
  children,
  type = "button",
  ...rest
}: ClubButtonProps) {
  const classes = [
    "ui-btn",
    `ui-btn--${variant}`,
    `ui-btn--${size}`,
    block ? "ui-btn--block" : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <button className={classes} type={type} {...rest}>
      {icon ? <span className="ui-btn__icon">{icon}</span> : null}
      {children !== undefined && children !== null ? (
        <span className="ui-btn__label">{children}</span>
      ) : null}
      {trailingIcon ? <span className="ui-btn__icon">{trailingIcon}</span> : null}
    </button>
  );
}
