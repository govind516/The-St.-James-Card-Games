import { Link, useNavigate } from "react-router-dom";
import { ArrowLeft, CircleHelp, Home, Spade } from "lucide-react";
import SoundControl from "@/components/ui/SoundControl";

function Crest() {
  return (
    <div className="crest-mark" aria-hidden="true">
      <div className="crest-mark__inner">
        <Spade size={22} strokeWidth={1.4} />
        <span>1894</span>
      </div>
    </div>
  );
}

/**
 * The one persistent club header used by the Hub and every game screen:
 * branding on the left; sound, Back and Home on the right — identical
 * everywhere.
 */
export function SiteHeader() {
  const navigate = useNavigate();

  const goBack = () => {
    const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
    if (idx > 0) navigate(-1);
    else navigate("/");
  };

  return (
    <>
    <header className="club-header" data-testid="club-header">
      <Link className="brand-lockup" to="/" data-testid="brand-home-link">
        <Crest />
        <span className="brand-lockup__copy">
          <span className="brand-lockup__name" data-testid="brand-name">
            The St. James
          </span>
          <span className="brand-lockup__sub" data-testid="brand-subtitle">
            Card Room &amp; Society
          </span>
        </span>
      </Link>
      <nav className="club-nav" aria-label="Club navigation" data-testid="club-navigation">
        <SoundControl />
        <span className="club-nav__divider" aria-hidden="true" />
        <button
          type="button"
          className="header-nav-btn"
          data-testid="nav-back-btn"
          aria-label="Go back"
          onClick={goBack}
        >
          <ArrowLeft size={15} />
          <span>Back</span>
        </button>
        <Link className="header-nav-btn header-nav-btn--home" to="/" aria-label="Home" data-testid="nav-home-btn">
          <Home size={15} />
          <span>Home</span>
        </Link>
      </nav>
    </header>
    <p className="play-money-notice" data-testid="play-money-notice">Play money only: no purchase, no cash value, not redeemable</p>
    </>
  );
}

/** Shared club footer used by the Hub and every game page. */
export function SiteFooter() {
  return (
    <footer className="club-footer" data-testid="club-footer">
      <span>Honos · Fides · Peritia</span>
      <span>Honor · Trust · Skill</span>
      <span>Established 1894 · London</span>
      <nav className="club-footer__policies" aria-label="Policies">
        <Link to="/terms">Terms</Link>
        <Link to="/privacy">Privacy</Link>
        <Link to="/contact">Contact</Link>
        <Link to="/responsible-play">Responsible Play</Link>
        <Link to="/house-rules"><CircleHelp size={14} /> House Rules</Link>
      </nav>
    </footer>
  );
}
