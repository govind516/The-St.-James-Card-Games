import { Link } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import { SiteFooter, SiteHeader } from "@/components/SiteChrome";

export default function NotFound() {
  return (
    <main className="club-shell not-found-page" data-testid="not-found-page">
      <SiteHeader />
      <section className="not-found-content" aria-labelledby="not-found-title">
        <p className="eyebrow">The St. James · 404</p>
        <h1 id="not-found-title">This table is <em>empty.</em></h1>
        <p>The address may have changed, or this page may no longer be here.</p>
        <Link className="club-button" to="/"><ArrowLeft aria-hidden="true" /> Return to the card room</Link>
      </section>
      <SiteFooter />
    </main>
  );
}
