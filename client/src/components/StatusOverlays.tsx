import { useEffect, useState } from "react";
import { WifiOff, X } from "lucide-react";
import { useRoomStore } from "@/store/roomStore";

/** Connection banner + transient error/info toast. */
export default function StatusOverlays() {
  const connected = useRoomStore((s) => s.connected);
  const session = useRoomStore((s) => s.session);
  const resuming = useRoomStore((s) => s.resuming);
  const toast = useRoomStore((s) => s.toast);
  const setToast = useRoomStore((s) => s.setToast);
  // Briefly avoid flashing the banner before the first socket attempt resolves.
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(true), 900);
    return () => clearTimeout(timer);
  }, []);

  const showBanner = !!session && (!connected || resuming) && settled;

  return (
    <>
      {showBanner && (
        <div className="connection-banner" data-testid="connection-banner" role="status">
          <WifiOff size={14} />
          <span>{resuming ? "Rejoining your seat…" : "Connection lost — reconnecting…"}</span>
        </div>
      )}
      {toast && (
        <div
          className={`club-toast club-toast--${toast.kind}`}
          data-testid="error-toast"
          role={toast.kind === "error" ? "alert" : "status"}
        >
          <div className="club-toast__copy">
            {toast.code && <span className="club-toast__code">{toast.code.replace(/_/g, " ")}</span>}
            <span>{toast.message}</span>
          </div>
          <button
            type="button"
            className="club-toast__close"
            aria-label="Dismiss notification"
            onClick={() => setToast(null)}
          >
            <X size={14} />
          </button>
        </div>
      )}
    </>
  );
}
