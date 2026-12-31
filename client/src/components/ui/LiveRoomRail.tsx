import { useEffect, useRef, useState, type FormEvent } from "react";
import { Check, Copy, Send } from "lucide-react";
import { LIMITS } from "@stj/shared";
import { useRoomStore } from "@/store/roomStore";
import { formatTime } from "@/lib/format";

export interface RailFeedItem {
  id: string | number;
  playerId?: string | null;
  name: string;
  text: string;
}

interface LiveRoomRailProps {
  gameLabel: string;
  handLabel: string;
  dealerName?: string | null;
  seatedCount: number;
  players: ReadonlyArray<{ id: string; name: string }>;
  statusLabel: string;
  timerLabel: string;
  timerPct: number;
  feed: RailFeedItem[];
  feedEmpty?: string;
}

function avatarTone(index: number): string {
  if (index < 0) return "";
  return ["", " avatar--green", " avatar--slate"][index % 3] ?? "";
}

/**
 * Persistent desktop rail shared by every live table: private room card,
 * "At the table" action feed and "The parlour" chat. Mirrors the Teen Patti
 * V3 rail so all games read with the same structure.
 */
export default function LiveRoomRail({
  gameLabel,
  handLabel,
  dealerName,
  seatedCount,
  players,
  statusLabel,
  timerLabel,
  timerPct,
  feed,
  feedEmpty = "The first move will be recorded here.",
}: LiveRoomRailProps) {
  const view = useRoomStore((s) => s.view);
  const connected = useRoomStore((s) => s.connected);
  const sendChat = useRoomStore((s) => s.sendChat);
  const setToast = useRoomStore((s) => s.setToast);
  const [copied, setCopied] = useState(false);
  const [chatDraft, setChatDraft] = useState("");
  const [sendingChat, setSendingChat] = useState(false);
  const feedRef = useRef<HTMLDivElement | null>(null);
  const chatRef = useRef<HTMLDivElement | null>(null);
  const feedCount = feed.length;
  const chatCount = view?.chat.length ?? 0;

  useEffect(() => {
    const el = feedRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [feedCount]);
  useEffect(() => {
    const el = chatRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [chatCount]);

  const room = view?.room;
  if (!view || !room) return null;
  const yourId = view.room.yourId;
  const recentChat = view.chat.filter((m) => m.kind === "chat" || m.kind === "dealer").slice(-3);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(room.code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      setToast({ kind: "info", message: `Room code: ${room.code}` });
    }
  };

  const handleChat = async (e: FormEvent) => {
    e.preventDefault();
    const text = chatDraft.trim();
    if (!text || sendingChat || !connected) return;
    setSendingChat(true);
    const ok = await sendChat(text);
    setSendingChat(false);
    if (ok) setChatDraft("");
  };

  return (
    <aside className="tp-rail v3-rail" aria-label="Private table, table log and chat" data-testid="live-room-rail">
      <section className="tp-rail-panel tp-rail-room">
        <div className="tp-rail-head">
          <span className="tp-dock-title">Private table</span>
          <span className="tp-rail-tag tp-rail-tag--live"><i />{seatedCount} seated</span>
        </div>
        <div className="tp-rail-code">
          <strong>{room.code}</strong>
          <button type="button" className="icon-btn" aria-label="Copy room code" onClick={() => void handleCopy()}>
            {copied ? <Check size={19} /> : <Copy size={19} />}
          </button>
        </div>
        <p className="tp-rail-sub">
          <b>{gameLabel}</b> · {handLabel}
          {dealerName ? ` · Dealer ${dealerName}` : ""}
        </p>
        <div className="tp-rail-timer">
          <div className="tp-rail-timer__row">
            <span>{statusLabel}</span>
            <strong>{timerLabel}</strong>
          </div>
          <div className="tp-rail-timer__bar"><i style={{ width: `${timerPct}%` }} /></div>
        </div>
      </section>

      <section className="tp-rail-panel tp-rail-log">
        <div className="tp-rail-head">
          <span className="tp-dock-title">At the table</span>
          <span className="tp-rail-tag">{handLabel}</span>
        </div>
        <div className="tp-rail-feed" ref={feedRef}>
          {feed.length === 0 ? (
            <p className="tp-rail-empty">{feedEmpty}</p>
          ) : (
            feed.map((item, i) => {
              const pIndex = item.playerId ? players.findIndex((p) => p.id === item.playerId) : -1;
              const isYou = !!item.playerId && item.playerId === yourId;
              const isNew = i === feed.length - 1;
              return (
                <div key={item.id} className={`tp-rail-item${isNew ? " tp-rail-item--new" : ""}`}>
                  <span className={`avatar avatar--sm${isYou ? " avatar--gold" : avatarTone(pIndex)}`} aria-hidden="true">
                    {item.name.slice(0, 1).toUpperCase() || "?"}
                  </span>
                  <div>
                    <p>{item.text}</p>
                    {isNew && <small>Just now</small>}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>

      <section className="tp-rail-panel tp-rail-chat">
        <div className="tp-rail-head">
          <span className="tp-dock-title">The parlour</span>
          <span className="tp-rail-uppercase">Table chat</span>
        </div>
        <div className="tp-rail-chat-list" ref={chatRef}>
          {recentChat.length === 0 ? (
            <p className="tp-rail-empty">The table is quiet. Say hello to your opponents.</p>
          ) : (
            recentChat.map((m) => {
              const pIndex = players.findIndex((p) => p.id === m.playerId);
              return (
                <div className="tp-rail-chat-msg" key={m.id}>
                  <span className={`avatar avatar--sm${pIndex < 0 ? " avatar--slate" : avatarTone(pIndex)}`} aria-hidden="true">
                    {m.kind === "dealer" ? "D" : (m.name.trim()[0] ?? "?").toUpperCase()}
                  </span>
                  <div>
                    <div className="tp-rail-chat-meta">
                      <strong>{m.kind === "dealer" ? "House dealer" : m.name}</strong>
                      <small>{formatTime(m.timestamp)}</small>
                    </div>
                    <p>{m.text}</p>
                  </div>
                </div>
              );
            })
          )}
        </div>
        <form className="tp-rail-chat-form" onSubmit={handleChat}>
          <input
            type="text"
            value={chatDraft}
            onChange={(e) => setChatDraft(e.target.value)}
            maxLength={LIMITS.maxChatLength}
            placeholder={connected ? "Say something to the table…" : "Reconnecting…"}
            aria-label="Chat message"
            disabled={!connected || sendingChat}
          />
          <button type="submit" className="icon-btn" aria-label="Send message" disabled={!connected || sendingChat || !chatDraft.trim()}>
            <Send size={18} />
          </button>
        </form>
      </section>
    </aside>
  );
}
