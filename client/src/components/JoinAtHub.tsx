import { Link } from "react-router-dom";
import { ArrowRight, KeyRound } from "lucide-react";

/**
 * The Hub is the single canonical invite-code entry point. Game landing
 * pages point here instead of rendering a second independent form.
 */
export default function JoinAtHub({ compact = false }: { compact?: boolean }) {
  if (compact) {
    return (
      <Link to="/#hub-join" className="join-hub-link join-hub-link--compact" data-testid="join-at-hub-link">
        <KeyRound size={14} />
        <span>
          Have an invitation? <strong>Enter your invite code at the Hub</strong>
        </span>
        <ArrowRight size={14} />
      </Link>
    );
  }
  return (
    <div className="join-hub-link" data-testid="join-at-hub-link">
      <KeyRound size={16} />
      <span>
        Have an invitation? <Link to="/#hub-join">Enter your invite code at the Hub</Link>.
      </span>
      <ArrowRight size={14} />
    </div>
  );
}
