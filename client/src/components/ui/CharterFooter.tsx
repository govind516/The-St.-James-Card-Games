import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, Check, Copy, LogOut, Play } from "lucide-react";
import ClubButton from "./ClubButton";

interface CharterFooterProps {
  roomCode: string | null;
  codeTestId: string;
  copyTestId: string;
  copied: boolean;
  onCopy: () => void;
  copyLabel?: string;
  startTestId: string;
  startLabel: string;
  startIcon?: ReactNode;
  startDisabled: boolean;
  onStart: () => void;
  leaveTestId?: string;
  onLeave?: () => void;
  leaveLabel?: string;
}

/**
 * Shared charter footer: invitation cipher block + copy / primary / leave
 * controls. Used by the Poker and UNO waiting rooms alike.
 */
export default function CharterFooter({
  roomCode,
  codeTestId,
  copyTestId,
  copied,
  onCopy,
  copyLabel = "Copy invite code",
  startTestId,
  startLabel,
  startIcon,
  startDisabled,
  onStart,
  leaveTestId,
  onLeave,
  leaveLabel = "Leave",
}: CharterFooterProps) {
  return (
    <div className="charter-card__footer ui-charter-footer">
      <div className="charter-code" data-testid={codeTestId}>
        <span className="charter-code__label">Invite code</span>
        <strong>{roomCode ?? "STJ-···"}</strong>
        <small>{roomCode ? "Share this invite code with your table" : "Assigned when you open the room"}</small>
      </div>
      <div className="charter-actions ui-charter-actions">
        <ClubButton
          variant="ghost"
          className="charter-copy"
          data-testid={copyTestId}
          onClick={onCopy}
          disabled={!roomCode}
          icon={copied ? <Check size={15} /> : <Copy size={15} />}
        >
          {copied ? "Copied" : copyLabel}
        </ClubButton>
        <ClubButton
          variant="primary"
          className="charter-submit"
          data-testid={startTestId}
          disabled={startDisabled}
          onClick={onStart}
          trailingIcon={startIcon ?? <ArrowRight size={16} />}
        >
          {startLabel}
        </ClubButton>
        {onLeave ? (
          <ClubButton
            variant="ghost"
            className="charter-leave"
            data-testid={leaveTestId}
            onClick={onLeave}
            icon={<LogOut size={14} />}
          >
            {leaveLabel}
          </ClubButton>
        ) : null}
      </div>
    </div>
  );
}

/** Landing/waiting action button used by the old-money hero blocks. */
export function ClubActionLink({
  href,
  to,
  variant,
  kicker,
  title,
  testId,
  icon,
}: {
  href?: string;
  to?: string;
  variant: "primary" | "secondary";
  kicker: string;
  title: string;
  testId: string;
  icon: ReactNode;
}) {
  const className = `club-action club-action--${variant}`;
  const content = (
    <>
      <span>
        <span className="club-action__kicker">{kicker}</span>
        <strong>{title}</strong>
      </span>
      {icon}
    </>
  );
  if (to) {
    return (
      <Link className={className} to={to} data-testid={testId}>
        {content}
      </Link>
    );
  }
  return (
    <a className={className} href={href} data-testid={testId}>
      {content}
    </a>
  );
}

export { Play };
