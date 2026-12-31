import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { MessageCircle, PanelRightOpen, X } from "lucide-react";
import { useRoomStore } from "@/store/roomStore";
import ParlorLog from "@/components/ParlorLog";

/**
 * Collapsible side drawer holding the parlor log + table chat. Closed by
 * default during active play so it never competes with the table for space.
 */
export function SideDrawer({ title = "The parlor" }: { title?: string } = {}) {
  const open = useRoomStore((s) => s.drawerOpen);
  const setOpen = useRoomStore((s) => s.setDrawerOpen);
  const setChatCollapsed = useRoomStore((s) => s.setChatCollapsed);
  const reduceMotion = useReducedMotion();
  const closeRef = useRef<HTMLButtonElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (open) setChatCollapsed(false);
  }, [open, setChatCollapsed]);

  useEffect(() => {
    if (!open) return;
    openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();
    return () => {
      if (openerRef.current?.isConnected) openerRef.current.focus();
      openerRef.current = null;
    };
  }, [open, setOpen]);

  const handleDialogKeyDown = (e: ReactKeyboardEvent<HTMLElement>) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      setOpen(false);
      return;
    }
    if (e.key !== "Tab") return;
    const dialog = e.currentTarget;
    const focusable = Array.from(
      dialog.querySelectorAll<HTMLElement>(
        'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
      ),
    ).filter((el) => !el.hidden && el.getAttribute("aria-hidden") !== "true");
    if (focusable.length === 0) {
      e.preventDefault();
      dialog.focus();
      return;
    }
    const first = focusable[0]!;
    const last = focusable[focusable.length - 1]!;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  return (
    <AnimatePresence>
      {open ? (
        <div className="drawer-layer" data-testid="parlor-log-drawer">
          <motion.button
            type="button"
            className="drawer-backdrop"
            aria-label="Close parlor log"
            data-testid="drawer-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reduceMotion ? 0 : 0.18 }}
            onClick={() => setOpen(false)}
          />
          <motion.aside
            className="side-drawer"
            role="dialog"
            aria-modal="true"
            aria-label="Parlor log and table chat"
            tabIndex={-1}
            onKeyDown={handleDialogKeyDown}
            initial={reduceMotion ? false : { x: 380, opacity: 0.6 }}
            animate={{ x: 0, opacity: 1 }}
            exit={reduceMotion ? { opacity: 0 } : { x: 380, opacity: 0.6 }}
            transition={reduceMotion ? { duration: 0 } : { type: "spring", stiffness: 380, damping: 36, mass: 0.7 }}
          >
            <div className="side-drawer__head">
              <span className="side-drawer__title">
                <MessageCircle size={14} /> {title}
              </span>
              <button
                type="button"
                className="side-drawer__close"
                data-testid="drawer-close-btn"
                aria-label="Close parlor log"
                ref={closeRef}
                onClick={() => setOpen(false)}
              >
                <X size={16} />
              </button>
            </div>
            <div className="side-drawer__body">
              <ParlorLog />
            </div>
          </motion.aside>
        </div>
      ) : null}
    </AnimatePresence>
  );
}

/** Small edge tab to summon the drawer from live screens. */
export function DrawerTab({ label = "Parlor log", message = false }: { label?: string; message?: boolean } = {}) {
  const setOpen = useRoomStore((s) => s.setDrawerOpen);
  const chatCount = useRoomStore((s) => s.view?.chat.length ?? 0);
  return (
    <button
      type="button"
      className="drawer-tab drawer-tab--inline"
      data-testid="chat-panel-toggle-btn"
      aria-label="Open parlor log and chat"
      onClick={() => setOpen(true)}
    >
      {message ? <MessageCircle size={15} /> : <PanelRightOpen size={15} />}
      <span>{label}</span>
      {chatCount > 0 ? <small>{Math.min(chatCount, 99)}</small> : null}
    </button>
  );
}
