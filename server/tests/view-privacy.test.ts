import type { GameType, RandomInt, RoomView } from "@stj/shared";
import {
  AuditLogger,
  MemoryRepository,
  MemoryStateStore,
  RoomService,
  UnoGameAdapter,
  createAllGameAdapters,
} from "../src/testing";

interface Member {
  id: string;
  token: string;
  name: string;
  spectator: boolean;
}

interface Env {
  svc: RoomService;
  store: MemoryStateStore;
}

/** Deterministic shuffle for the UNO privacy case: blue-9 top card, so no opening Draw Two changes hand sizes. */
const deterministicUnoRng: RandomInt = (maxExclusive) => maxExclusive - 1;

function makeEnv(options: { unoRng?: RandomInt } = {}): Env {
  const store = new MemoryStateStore();
  const adapters = createAllGameAdapters();
  if (options.unoRng) adapters.uno = new UnoGameAdapter(options.unoRng);
  const svc = new RoomService({
    store,
    repo: new MemoryRepository(),
    audit: new AuditLogger({ dir: null }),
    adapters,
    config: { reconnectGraceMs: 1000, handDelayMs: 2000, roomTtlMs: 60_000, deadlineTickMs: 50 },
    clock: () => 1_700_000_000_000,
    log: { debug() {}, info() {}, warn() {}, error() {} },
  });
  return { svc, store };
}

/** Public player fields each game is allowed to expose. Nothing else may appear. */
const PLAYER_KEYS: Record<GameType, string[]> = {
  holdem: [
    "id", "name", "seat", "chips", "currentBet", "totalCommitted", "folded", "allIn", "sittingOut",
    "connected", "isHost", "holeCards", "revealed", "handName", "handDescription", "winnings", "hasActed",
    "isDealer", "isSmallBlind", "isBigBlind", "isActing",
  ],
  uno: ["id", "name", "seat", "connected", "isHost", "sittingOut", "forfeited", "inRound", "cardCount", "score", "isDealer", "isActing"],
  rummy: ["id", "name", "seat", "connected", "isHost", "sittingOut", "cardCount", "isActing"],
  "teen-patti": [
    "id", "name", "seat", "connected", "isHost", "sittingOut", "chips", "inHand", "packed", "seen",
    "committed", "isDealer", "isActing", "cards", "handName",
  ],
  callbreak: [
    "id", "name", "seat", "connected", "isHost", "sittingOut", "forfeited", "inDeal", "cardCount",
    "bid", "tricksWon", "score", "scoreTenths", "lastDealScore", "isDealer", "isActing",
  ],
};

const GAME_SETUPS: Array<{ gameType: GameType; settings: Record<string, unknown>; seated: number }> = [
  { gameType: "holdem", settings: { maxPlayers: 2, turnSeconds: 45 }, seated: 2 },
  { gameType: "uno", settings: { maxPlayers: 2, turnSeconds: 45 }, seated: 2 },
  { gameType: "rummy", settings: { maxPlayers: 2, variant: "basic", turnSeconds: 45 }, seated: 2 },
  { gameType: "teen-patti", settings: { maxPlayers: 2, turnSeconds: 45 }, seated: 2 },
  { gameType: "callbreak", settings: { maxPlayers: 4, turnSeconds: 45 }, seated: 4 },
];

function gameSlice(view: RoomView, gameType: GameType): Record<string, unknown> | null {
  switch (gameType) {
    case "holdem": return view.poker as unknown as Record<string, unknown> | null;
    case "uno": return view.uno as unknown as Record<string, unknown> | null;
    case "rummy": return view.rummy as unknown as Record<string, unknown> | null;
    case "teen-patti": return view.teenPatti as unknown as Record<string, unknown> | null;
    case "callbreak": return view.callbreak as unknown as Record<string, unknown> | null;
  }
}

/** The viewer's own private cards, serialized exactly as they appear inside a view. */
function ownPrivateCards(view: RoomView, gameType: GameType): string[] {
  if (gameType === "holdem") return (view.poker?.yourCards ?? []).map((c) => JSON.stringify({ rank: c.rank, suit: c.suit }));
  if (gameType === "uno") return (view.uno?.yourHand ?? []).map((c) => JSON.stringify(c));
  if (gameType === "rummy") return (view.rummy?.yourHand ?? []).map((c) => JSON.stringify(c));
  if (gameType === "teen-patti") return (view.teenPatti?.yourCards ?? []).map((c) => JSON.stringify({ rank: c.rank, suit: c.suit }));
  return (view.callbreak?.yourHand ?? []).map((c) => JSON.stringify({ rank: c.rank, suit: c.suit }));
}

async function startTable(env: Env, setup: (typeof GAME_SETUPS)[number]): Promise<{ code: string; members: Member[] }> {
  const host = await env.svc.createRoom({ name: "Alice", gameType: setup.gameType, settings: setup.settings });
  const code = host.room.code;
  const members: Member[] = [{ id: host.playerId, token: host.token, name: "Alice", spectator: false }];
  // one extra joiner past capacity becomes a spectator
  for (let i = 1; i <= setup.seated; i++) {
    const name = i === 1 ? "Bob" : `Seat${i + 1}`;
    const joined = await env.svc.joinRoom({ code, name });
    members.push({ id: joined.playerId, token: joined.token, name, spectator: joined.spectator });
  }
  await env.svc.startGame({ code, playerId: host.playerId });
  if (setup.gameType === "teen-patti") {
    // The first player looks at their cards so the hand has real private cards to protect.
    const hostView = await env.svc.getRoomView(code, host.playerId);
    const tp = hostView!.teenPatti!;
    const actor = members.find((m) => m.id === tp.actingPlayerId);
    if (!actor) throw new Error("expected a seated acting player");
    await env.svc.submitAction({ code, playerId: actor.id, action: { handId: tp.handId, type: "see" } });
  }
  return { code, members };
}

describe("view privacy (B-01)", () => {
  test("no viewer, including spectators, receives another player's token, socket id or hidden cards in any game", async () => {
    for (const setup of GAME_SETUPS) {
      const env = makeEnv({ unoRng: setup.gameType === "uno" ? deterministicUnoRng : undefined });
      const { code, members } = await startTable(env, setup);
      expect(members.filter((m) => !m.spectator)).toHaveLength(setup.seated);
      expect(members.some((m) => m.spectator)).toBe(true);

      const views = new Map<string, RoomView>();
      for (const m of members) {
        const view = await env.svc.getRoomView(code, m.id);
        expect(view).not.toBeNull();
        views.set(m.id, view!);
      }
      // Bulk broadcast reads use one snapshot but must produce identical per-viewer privacy.
      const bulk = await env.svc.getRoomViews(code, members.map((m) => m.id));
      expect(bulk.size).toBe(members.length);
      for (const m of members) expect(bulk.get(m.id)).toEqual(views.get(m.id));
      const privateCards = new Map<string, string[]>();
      for (const m of members) privateCards.set(m.id, ownPrivateCards(views.get(m.id)!, setup.gameType));
      const ownCardCounts = new Map(members.map((m) => [m.id, ownPrivateCards(views.get(m.id)!, setup.gameType).length]));

      for (const viewer of members) {
        const view = views.get(viewer.id)!;
        const serialized = JSON.stringify(view);
        const slice = gameSlice(view, setup.gameType);
        expect(slice).not.toBeNull();

        // 1. Only the viewer's own resume token appears; no other member's token, ever.
        expect(view.room.yourToken).toBe(viewer.token);
        for (const other of members) {
          if (other.id === viewer.id) continue;
          expect(serialized).not.toContain(other.token);
        }
        expect(serialized).not.toContain('"token"');
        expect(serialized).not.toContain("socketId");

        // 2. Lobby lists only carry public fields.
        for (const p of view.room.players) {
          expect(Object.keys(p).sort()).toEqual(["connected", "graceUntil", "id", "isHost", "joinedAt", "name", "seat", "sittingOut"]);
        }
        for (const s of view.room.spectators) {
          expect(Object.keys(s).sort()).toEqual(["connected", "id", "joinedAt", "name"]);
        }

        // 3. Every game's player list is built from an explicit whitelist — no extra fields.
        const players = slice!.players as Array<Record<string, unknown>>;
        for (const p of players) {
          expect(Object.keys(p).sort()).toEqual([...PLAYER_KEYS[setup.gameType]].sort());
        }

        // 4. Hidden cards: no other player's private cards appear anywhere in the viewer's snapshot.
        for (const other of members) {
          if (other.id === viewer.id || other.spectator || viewer.id === other.id) continue;
          for (const fragment of privateCards.get(other.id) ?? []) {
            expect(serialized).not.toContain(fragment);
          }
        }

        // 5. Structure of hidden cards per game at the first moment of the round.
        if (setup.gameType === "holdem") {
          const poker = view.poker!;
          expect(poker.phase).toBe("PREFLOP");
          expect(poker.showdown).toBeNull();
          for (const p of poker.players) {
            if (p.id === viewer.id) expect(p.holeCards).toHaveLength(2);
            else expect(p.holeCards).toBeNull();
          }
          expect(poker.yourCards).toHaveLength(viewer.spectator ? 0 : 2);
          expect(poker.board).toHaveLength(0);
        } else if (setup.gameType === "uno") {
          const uno = view.uno!;
          expect(uno.topCard?.kind).toBe("number");
          expect(uno.yourHand).toHaveLength(viewer.spectator ? 0 : 7);
          for (const p of uno.players) expect(p.cardCount).toBe(ownCardCounts.get(p.id));
        } else if (setup.gameType === "rummy") {
          const rummy = view.rummy!;
          expect(rummy.yourHand).toHaveLength(viewer.spectator ? 0 : 7);
          for (const p of rummy.players) expect(p.cardCount).toBe(7);
        } else if (setup.gameType === "teen-patti") {
          const tp = view.teenPatti!;
          expect(tp.showdown).toBeNull();
          expect(tp.sideShow).toBeNull();
          const self = tp.players.find((p) => p.id === viewer.id);
          // Only a seated player who has paid to "see" gets their own cards; nobody sees anyone else's.
          if (self && !viewer.spectator && self.seen) {
            expect(tp.yourCards).toHaveLength(3);
            expect(self.cards).toHaveLength(3);
          } else {
            expect(tp.yourCards).toHaveLength(0);
            if (self) expect(self.cards).toBeNull();
          }
          for (const p of tp.players) {
            if (p.id !== viewer.id) expect(p.cards).toBeNull();
          }
          expect([...privateCards.values()].flat().length).toBe(3);
        } else {
          const cb = view.callbreak!;
          expect(cb.yourHand).toHaveLength(viewer.spectator ? 0 : 13);
          expect(cb.currentTrick).toHaveLength(0);
          expect(cb.lastTrick).toBeNull();
          expect(cb.roundResult).toBeNull();
        }
      }
    }
  });

  test("tokens issued before the fix are rejected even when persisted in a stored room", async () => {
    const env = makeEnv();
    const host = await env.svc.createRoom({ name: "Alice", gameType: "rummy", settings: { maxPlayers: 2 } });
    const code = host.room.code;
    const guest = await env.svc.joinRoom({ code, name: "Bob" });

    // New tokens are versioned.
    expect(host.token).toMatch(/^stj2_[0-9a-f]{48}$/);
    expect(guest.token).toMatch(/^stj2_[0-9a-f]{48}$/);

    // Simulate a room persisted by the previous build: bare 48-hex tokens.
    const legacyHost = "ab".repeat(24);
    const legacyGuest = "cd".repeat(24);
    const stored = (await env.store.getRoom(code))!;
    stored.seats[0]!.token = legacyHost;
    stored.seats[1]!.token = legacyGuest;
    await env.store.saveRoom(stored, 60_000);

    await expect(env.svc.resumeRoom({ code, playerToken: legacyHost })).rejects.toMatchObject({ code: "INVALID_TOKEN" });
    await expect(env.svc.resumeRoom({ code, playerToken: legacyGuest })).rejects.toMatchObject({ code: "INVALID_TOKEN" });
    // Unprefixed tokens are rejected even if they happen to match a stored seat token.
    await expect(env.svc.resumeRoom({ code, playerToken: host.token })).rejects.toMatchObject({ code: "INVALID_TOKEN" });

    // A fresh room's current-format token still resumes normally.
    const fresh = await env.svc.createRoom({ name: "Cara", gameType: "rummy", settings: { maxPlayers: 2 } });
    const resumed = await env.svc.resumeRoom({ code: fresh.room.code, playerToken: fresh.token });
    expect(resumed.playerId).toBe(fresh.playerId);
  });
});
