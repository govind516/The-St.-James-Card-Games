import { Suspense, lazy, useLayoutEffect } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import SoundBridge from "@/audio/SoundBridge";

const Home = lazy(() => import("@/pages/Home"));
const Poker = lazy(() => import("@/pages/Poker"));
const Uno = lazy(() => import("@/pages/Uno"));
const Rummy = lazy(() => import("@/pages/Rummy"));
const TeenPatti = lazy(() => import("@/pages/TeenPatti"));
const Callbreak = lazy(() => import("@/pages/Callbreak"));
const Legal = lazy(() => import("@/pages/Legal"));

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
      <Suspense fallback={<div className="route-loading" role="status">Opening the card room…</div>}>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/poker" element={<Poker />} />
          <Route path="/uno" element={<Uno />} />
          <Route path="/rummy" element={<Rummy />} />
          <Route path="/teen-patti" element={<TeenPatti />} />
          <Route path="/callbreak" element={<Callbreak />} />
          <Route path="/terms" element={<Legal />} />
          <Route path="/privacy" element={<Legal />} />
          <Route path="/contact" element={<Legal />} />
          <Route path="/responsible-play" element={<Legal />} />
          <Route path="/house-rules" element={<Legal />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
      <SoundBridge />
    </>
  );
}
