import { useEffect, useRef, useState, type FormEvent } from "react";
import { MessageCircle, PanelRightOpen, Send } from "lucide-react";
import { LIMITS, type ChatMessage } from "@stj/shared";
import { useRoomStore } from "@/store/roomStore";
import { formatTime } from "@/lib/format";

const MAX_VISIBLE = 40;

function initialFor(name: string): string {
  return (name.trim()[0] ?? "·").toUpperCase();
}

/** Parlor log: room chat plus dealer and system announcements. */
export default function ParlorLog() {
  const view = useRoomStore((s) => s.view);
  const connected = useRoomStore((s) => s.connected);
  const sendChat = useRoomStore((s) => s.sendChat);
  const collapsed = useRoomStore((s) => s.chatCollapsed);
  const setCollapsed = useRoomStore((s) => s.setChatCollapsed);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const messages: ChatMessage[] = view ? view.chat.slice(-MAX_VISIBLE) : [];
  const lastCount = view?.chat.length ?? 0;

  useEffect(() => {
    if (collapsed) return;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lastCount, collapsed]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text || sending || !view) return;
    setSending(true);
    const ok = await sendChat(text);
    setSending(false);
    if (ok) setDraft("");
  };

  return (
    <div className="parlor-log" data-testid="chat-messages-container">
      <div className="parlor-log__heading">
        <span>
          <MessageCircle size={15} /> Parlor log
        </span>
        <button
          type="button"
          className="parlor-log__toggle"
          aria-label={collapsed ? "Expand parlor log" : "Collapse parlor log"}
          aria-expanded={!collapsed}
          data-testid="chat-panel-toggle-button"
          onClick={() => setCollapsed(!collapsed)}
        >
          <PanelRightOpen size={15} />
        </button>
      </div>

      {!collapsed && (
        <div className="parlor-log__scroll" ref={scrollRef} data-testid="parlor-log-messages">
          {!view || messages.length === 0 ? (
            <div className="parlor-log__message parlor-log__message--dealer" data-testid="dealer-message">
              <span className="parlor-log__avatar">D</span>
              <p>
                <strong>House dealer</strong>
                <span>
                  {view
                    ? "The table is quiet. The first deal will be announced here."
                    : "The parlor is quiet. Open or join a table to begin."}
                </span>
              </p>
              <small>--:--</small>
            </div>
          ) : (
            messages.map((m) => {
              if (m.kind === "dealer") {
                return (
                  <div
                    className="parlor-log__message parlor-log__message--dealer"
                    data-testid="dealer-message"
                    key={m.id}
                  >
                    <span className="parlor-log__avatar">D</span>
                    <p>
                      <strong>House dealer</strong>
                      <span>{m.text}</span>
                    </p>
                    <small>{formatTime(m.timestamp)}</small>
                  </div>
                );
              }
              if (m.kind === "system") {
                return (
                  <div
                    className="parlor-log__message parlor-log__message--system"
                    data-testid="system-message"
                    key={m.id}
                  >
                    <span className="parlor-log__avatar">·</span>
                    <p>
                      <strong>Table</strong>
                      <span>{m.text}</span>
                    </p>
                    <small>{formatTime(m.timestamp)}</small>
                  </div>
                );
              }
              return (
                <div className="parlor-log__message" data-testid="chat-message" key={m.id}>
                  <span className="parlor-log__avatar">{initialFor(m.name)}</span>
                  <p>
                    <strong>
                      {m.name}
                      {view && m.playerId === view.room.yourId ? " (you)" : ""}
                    </strong>
                    <span>{m.text}</span>
                  </p>
                  <small>{formatTime(m.timestamp)}</small>
                </div>
              );
            })
          )}
        </div>
      )}

      {!collapsed && view && (
        <form className="parlor-form" onSubmit={submit}>
          <input
            type="text"
            data-testid="chat-input"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            maxLength={LIMITS.maxChatLength}
            placeholder={connected ? "Message the table…" : "Reconnecting…"}
            disabled={!connected || sending}
            aria-label="Chat message"
          />
          <button
            type="submit"
            data-testid="chat-send-btn"
            disabled={!connected || sending || !draft.trim()}
            aria-label="Send message"
          >
            <Send size={13} /> Send
          </button>
        </form>
      )}
    </div>
  );
}
