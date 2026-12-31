import { Suspense, lazy, useEffect, useLayoutEffect } from "react";
import { Route, Routes, useLocation } from "react-router-dom";
import SoundBridge from "@/audio/SoundBridge";

const Home = lazy(() => import("@/pages/Home"));
const Poker = lazy(() => import("@/pages/Poker"));
const Uno = lazy(() => import("@/pages/Uno"));
const Rummy = lazy(() => import("@/pages/Rummy"));
const TeenPatti = lazy(() => import("@/pages/TeenPatti"));
const Callbreak = lazy(() => import("@/pages/Callbreak"));
const Legal = lazy(() => import("@/pages/Legal"));
const HouseRules = lazy(() => import("@/pages/HouseRules"));
const Admin = lazy(() => import("@/pages/Admin"));
const NotFound = lazy(() => import("@/pages/NotFound"));

const ROUTE_META: Record<string, { title: string; description: string }> = {
  "/": { title: "The St. James · Card Room & Society", description: "Private play-money card tables for Poker, UNO, Rummy, Teen Patti and Callbreak." },
  "/poker": { title: "Poker · The St. James", description: "Open a private Texas Hold'em table, invite your players and play for chips." },
  "/uno": { title: "UNO · The St. James", description: "Play a private multiplayer UNO game with house rules and friends." },
  "/rummy": { title: "Rummy · The St. James", description: "Choose Basic or Indian Jokerless Rummy and open a private table." },
  "/teen-patti": { title: "Teen Patti · The St. James", description: "Open a private Teen Patti table with friends and play for chips." },
  "/callbreak": { title: "Callbreak · The St. James", description: "Bid and play a private four-seat Callbreak match." },
  "/admin": { title: "Steward's Room · The St. James", description: "Private house ledger for the stewards of The St. James Card Room." },
  "/terms": { title: "Terms · The St. James", description: "Draft terms for The St. James Card Room." },
  "/privacy": { title: "Privacy · The St. James", description: "Privacy draft for The St. James Card Room." },
  "/contact": { title: "Contact · The St. James", description: "Contact information for The St. James Card Room." },
  "/responsible-play": { title: "Responsible Play · The St. James", description: "Play-money and responsible-play information for The St. James." },
  "/house-rules": { title: "House Rules · The St. James", description: "Game rules and house variants used at The St. James tables." },
};

function RouteMetadata() {
  const { pathname } = useLocation();
  useEffect(() => {
    const meta = ROUTE_META[pathname] ?? { title: "Page not found · The St. James", description: "This page could not be found. Return to The St. James Card Room." };
    document.title = meta.title;
    let description = document.querySelector<HTMLMetaElement>('meta[name="description"]');
    if (!description) {
      description = document.createElement("meta");
      description.name = "description";
      document.head.append(description);
    }
    description.content = meta.description;
  }, [pathname]);
  return null;
}

/** Keep route changes at the beginning of a page, unless the URL names an anchor. */
function RouteScrollManager() {
  const location = useLocation();

  useLayoutEffect(() => {
    if (!location.hash) {
      window.scrollTo(0, 0);
      return;
    }

    const id = decodeURIComponent(location.hash.slice(1));
    const root = document.getElementById("root") ?? document.body;
    let frame = 0;
    let timeout = 0;
    const scrollToAnchor = () => {
      const target = document.getElementById(id);
      if (!target) return;
      window.scrollTo({ top: target.getBoundingClientRect().top + window.scrollY, behavior: "auto" });
      observer.disconnect();
      window.clearTimeout(timeout);
    };
    const observer = new MutationObserver(scrollToAnchor);

    window.scrollTo(0, 0);
    observer.observe(root, { childList: true, subtree: true });
    frame = window.requestAnimationFrame(scrollToAnchor);
    timeout = window.setTimeout(() => observer.disconnect(), 2000);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timeout);
      observer.disconnect();
    };
  }, [location.key, location.hash]);

  return null;
}

export default function App() {
  return (
    <>
      <RouteScrollManager />
      <RouteMetadata />
      <Suspense fallback={<div className="route-loading" role="status">Opening the card room…</div>}>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/poker" element={<Poker />} />
          <Route path="/uno" element={<Uno />} />
          <Route path="/rummy" element={<Rummy />} />
          <Route path="/teen-patti" element={<TeenPatti />} />
          <Route path="/callbreak" element={<Callbreak />} />
          <Route path="/admin" element={<Admin />} />
          <Route path="/terms" element={<Legal />} />
          <Route path="/privacy" element={<Legal />} />
          <Route path="/contact" element={<Legal />} />
          <Route path="/responsible-play" element={<Legal />} />
          <Route path="/house-rules" element={<HouseRules />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </Suspense>
      <SoundBridge />
    </>
  );
}
