/**
 * Deterministic 3-player Texas Hold'em tie-break simulation.
 *
 * A rigged deck deals three manually chosen hands so that two players hold the
 * same pair hand and the pot is decided by the kicker tie-break:
 *
 *   Board : K♣ 7♦ 2♠ 9♥ 4♣
 *   Aarav (button)      K♥ Q♦  -> Pair of Kings, Queen kicker
 *   Bhavna (small blind) K♦ J♣ -> Pair of Kings, Jack kicker
 *   Charan (big blind)  9♠ 8♠  -> Pair of Nines
 *
 * The script boots the real server with a rigged Hold'em adapter, drives three
 * browser tabs through the real UI (call/call/check preflop, then check down to
 * showdown) and captures screenshots of the final result.
 *
 * Usage:
 *   npx tsx scripts/poker-tiebreak-sim.ts [--port 4310] [--out <screenshot dir>]
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "playwright-core";
import { cardFromString, cardKey, createDeck, type Card } from "@stj/shared";
import { createApp } from "../server/src/bootstrap";
import { loadConfig } from "../server/src/config";
import { createAllGameAdapters, PokerGameAdapter } from "../server/src/game";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function arg(name: string, fallback: string): string {
  const idx = process.argv.indexOf(`--${name}`);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1]! : fallback;
}

const port = Number(arg("port", "4310"));
const outDir = path.resolve(arg("out", path.join(os.tmpdir(), "stj-poker-tiebreak")));
const baseUrl = `http://127.0.0.1:${port}`;

interface SeatPlan {
  name: string;
  seat: number;
  /** Hole cards in draw order for this seat (first card, second card). */
  hole: [string, string];
  note: string;
}

const TABLE: readonly SeatPlan[] = [
  { name: "Aarav", seat: 0, hole: ["Kh", "Qd"], note: "Button / host — Pair of Kings, Queen kicker" },
  { name: "Bhavna", seat: 1, hole: ["Kd", "Jc"], note: "Small blind — Pair of Kings, Jack kicker" },
  { name: "Charan", seat: 2, hole: ["9s", "8s"], note: "Big blind — Pair of Nines" },
];
const BOARD = ["Kc", "7d", "2s", "9h", "4c"] as const;
const BURNS = ["2h", "3h", "5h"] as const;

/**
 * Build a full 52-card deck in exact draw order for a 3-handed table whose
 * button is seat 0: one card at a time starting left of the button, then a
 * burn card before each of the flop (3), turn (1) and river (1).
 */
function manualDeck(): Card[] {
  const ordered = [
    TABLE[1]!.hole[0],
    TABLE[2]!.hole[0],
    TABLE[0]!.hole[0],
    TABLE[1]!.hole[1],
    TABLE[2]!.hole[1],
    TABLE[0]!.hole[1],
    BURNS[0],
    BOARD[0],
    BOARD[1],
    BOARD[2],
    BURNS[1],
    BOARD[3],
    BURNS[2],
    BOARD[4],
  ].map(cardFromString);
  const used = new Set(ordered.map(cardKey));
  if (used.size !== ordered.length) throw new Error("manualDeck: duplicate card in the rigged deal");
  const rest = createDeck().filter((card) => !used.has(cardKey(card)));
  return [...ordered, ...rest];
}

/** The real Hold'em adapter, with the next hand dealing a caller-supplied deck. */
class RiggedPokerAdapter extends PokerGameAdapter {
  private forcedDeck: Card[] | null = null;

  rigNextHand(deck: Card[]): void {
    this.forcedDeck = deck;
  }

  protected override forcedDeckForNextHand(): readonly Card[] | undefined {
    const deck = this.forcedDeck ?? undefined;
    this.forcedDeck = null;
    return deck;
  }
}

function findChromium(): string | undefined {
  if (process.env.PW_EXECUTABLE_PATH) return process.env.PW_EXECUTABLE_PATH;
  const cache = path.join(os.homedir(), "Library/Caches/ms-playwright");
  if (!fs.existsSync(cache)) return undefined;
  const dirs = fs
    .readdirSync(cache)
    .filter((entry) => /^chromium-\d+$/.test(entry))
    .sort()
    .reverse();
  for (const dir of dirs) {
    const exe = path.join(
      cache,
      dir,
      "chrome-mac-arm64",
      "Google Chrome for Testing.app",
      "Contents",
      "MacOS",
      "Google Chrome for Testing",
    );
    if (fs.existsSync(exe)) return exe;
  }
  return undefined;
}

async function readFinal(page: Page) {
  const raw = await page.evaluate(() => ({
    banner: document.querySelector("[data-testid=winner-announcement-banner]")?.textContent ?? "",
    tiebreak: document.querySelector("[data-testid=winning-hand-tiebreak]")?.textContent ?? "",
    winningHand: document.querySelector("[data-testid=winning-hand-highlight]")?.textContent ?? "",
    kicker: document.querySelector(".showdown-card__kicker")?.textContent ?? "",
    board: [...document.querySelectorAll("[data-testid=community-cards-container] .playing-card")].map(
      (el) => el.getAttribute("data-testid") ?? "",
    ),
    pot: document.querySelector("[data-testid=pot-total-display] strong")?.textContent ?? "",
    ownCards: [...document.querySelectorAll("[data-testid=current-player-hole-cards] .playing-card")].map(
      (el) => el.getAttribute("data-testid") ?? "",
    ),
    seats: [...document.querySelectorAll("[data-testid=player-seat]")].map((seat) => ({
      name: seat.querySelector(".tp-seat__top strong")?.textContent ?? "",
      cards: [...seat.querySelectorAll(".tp-seat__cards .playing-card")].map(
        (el) => el.getAttribute("data-testid") ?? "",
      ),
      tags: [...seat.querySelectorAll(".tp-seat__tag")].map((tag) => tag.textContent ?? ""),
      chips: seat.querySelector("[data-testid^='chip-count-']")?.textContent ?? "",
    })),
  }));
  const clean = (value: string) => value.replace(/\s+/g, " ").trim();
  const cardName = (testId: string) => testId.replace(/^playing-card-/, "").replace("-", " ");
  return {
    banner: clean(raw.banner),
    tiebreak: clean(raw.tiebreak),
    winningHand: clean(raw.winningHand),
    kicker: clean(raw.kicker),
    board: raw.board.map(cardName),
    pot: clean(raw.pot),
    ownCards: raw.ownCards.map(cardName),
    seats: raw.seats.map((seat) => ({
      name: clean(seat.name),
      cards: seat.cards.map(cardName),
      tags: seat.tags.map(clean),
      chips: clean(seat.chips),
    })),
  };
}

function assertEqual(actual: unknown, expected: unknown, label: string): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

async function main(): Promise<void> {
  fs.mkdirSync(outDir, { recursive: true });

  const rigged = new RiggedPokerAdapter();
  const baseConfig = loadConfig({});
  const app = await createApp({
    config: {
      ...baseConfig,
      port,
      host: "127.0.0.1",
      databaseUrl: null,
      redisUrl: null,
      auditLogDir: null,
      adminToken: null,
      corsOrigin: `${baseUrl},http://localhost:${port}`,
      clientDistDir: path.join(root, "client", "dist"),
    },
    env: { NODE_ENV: "test" },
    adapters: { ...createAllGameAdapters(), holdem: rigged },
  });
  await app.start();
  await new Promise<void>((resolve, reject) => {
    app.httpServer.once("error", reject);
    app.httpServer.listen(port, "127.0.0.1", () => resolve());
  });

  const browser = await chromium.launch({ executablePath: findChromium(), headless: true });
  const contexts: Awaited<ReturnType<typeof browser.newContext>>[] = [];
  const pageErrors: string[] = [];

  try {
    const viewport = { width: 1440, height: 900 };

    // ---- Host opens a 3-seat Hold'em room --------------------------------
    const hostCtx = await browser.newContext({ viewport });
    contexts.push(hostCtx);
    const host = await hostCtx.newPage();
    host.on("pageerror", (err) => pageErrors.push(`host: ${err.message}`));
    await host.goto(`${baseUrl}/poker`, { waitUntil: "networkidle" });
    await host.locator("[data-testid=create-nickname-input]").fill(TABLE[0]!.name);
    await host.locator("[data-testid=create-max-players-select]").selectOption("3");
    await host.locator("[data-testid=create-room-submit-btn]").click();
    await host.waitForFunction(() => {
      const el = document.querySelector("[data-testid=generated-room-code-display] strong");
      return !!el && /^[A-Z0-9]{6}$/.test((el.textContent ?? "").trim());
    });
    const code = (await host.locator("[data-testid=generated-room-code-display] strong").innerText()).trim();

    // ---- Two guests join through the Home Hub ----------------------------
    const pages: Page[] = [host];
    for (const seat of TABLE.slice(1)) {
      const ctx = await browser.newContext({ viewport });
      contexts.push(ctx);
      const page = await ctx.newPage();
      page.on("pageerror", (err) => pageErrors.push(`${seat.name}: ${err.message}`));
      await page.goto(`${baseUrl}/`, { waitUntil: "networkidle" });
      await page.locator("[data-testid=hub-join-code-input]").fill(code);
      await page.locator("[data-testid=hub-join-name-input]").fill(seat.name);
      await page.locator("[data-testid=hub-join-submit-btn]").click();
      await page.waitForURL(new RegExp(`/poker\\?code=${code}`), { timeout: 15000 });
      pages.push(page);
    }

    await host.waitForFunction(() => document.querySelectorAll("[data-testid=lobby-player-row]").length === 3, undefined, {
      timeout: 15000,
    });
    await host.waitForFunction(
      () => {
        const btn = document.querySelector("[data-testid=create-room-submit-btn]");
        return btn instanceof HTMLButtonElement && !btn.disabled;
      },
      undefined,
      { timeout: 15000 },
    );

    // ---- Deal the manually kept cards, then play check/call to showdown ---
    const deck = manualDeck();
    rigged.rigNextHand(deck);
    await host.locator("[data-testid=create-room-submit-btn]").click();
    for (const page of pages) await page.waitForSelector("[data-testid=live-table-layout]", { timeout: 15000 });

    const log: string[] = [];
    const startedAt = Date.now();
    while ((await host.locator("[data-testid=showdown-overlay]").count()) === 0) {
      if (Date.now() - startedAt > 30_000) throw new Error("Timed out waiting for the hand to reach showdown");
      let acted = false;
      for (let i = 0; i < pages.length && !acted; i++) {
        const page = pages[i]!;
        for (const selector of ["[data-testid=action-btn-check]", "[data-testid=action-btn-call]"]) {
          const button = page.locator(selector);
          if ((await button.count()) > 0 && (await button.isEnabled().catch(() => false))) {
            const label = ((await button.innerText()) || "").replace(/\s+/g, " ").trim();
            await button.click();
            log.push(`${TABLE[i]!.name}: ${label}`);
            acted = true;
            break;
          }
        }
      }
      if (!acted) await host.waitForTimeout(60);
    }

    // Let the reveal animation and the result card settle.
    for (const page of pages) await page.waitForSelector("[data-testid=showdown-overlay]", { timeout: 15000 });
    await host.waitForTimeout(1200);

    // ---- Assert the final logic and message -------------------------------
    const expectedBoard = ["K ♣", "7 ♦", "2 ♠", "9 ♥", "4 ♣"];
    const expectedCards: Record<string, string[]> = {
      Aarav: ["K ♥", "Q ♦"],
      Bhavna: ["K ♦", "J ♣"],
      Charan: ["9 ♠", "8 ♠"],
    };
    const results: Record<string, Awaited<ReturnType<typeof readFinal>>> = {};
    for (let i = 0; i < pages.length; i++) {
      const name = TABLE[i]!.name;
      const info = await readFinal(pages[i]!);
      results[name] = info;
      assertEqual(info.banner, "Aarav takes the pot on a tie-breaker", `${name} banner`);
      assertEqual(info.tiebreak, "Queen kicker beats Jack kicker", `${name} tie-break detail`);
      if (!info.winningHand.includes("Pair, K's")) throw new Error(`${name} winning hand: ${info.winningHand}`);
      if (!info.winningHand.includes("+60")) throw new Error(`${name} winning amount: ${info.winningHand}`);
      assertEqual(info.board, expectedBoard, `${name} board`);
      assertEqual(info.ownCards, expectedCards[name], `${name} own hole cards`);
      assertEqual(info.pot, "60 chips", `${name} pot`);
      const byName = new Map(info.seats.map((seat) => [seat.name.replace(/ \(you\)$/, ""), seat]));
      for (const seat of TABLE) {
        const shown = byName.get(seat.name);
        if (!shown) throw new Error(`${name} view is missing seat ${seat.name}`);
        // The viewer's own cards sit in the dock, not on the seat; opponents are revealed at showdown.
        const expectedSeatCards = seat.name === name ? [] : expectedCards[seat.name];
        assertEqual(shown.cards, expectedSeatCards, `${name} view of ${seat.name} seat cards`);
      }
      assertEqual(byName.get("Aarav")?.tags.includes("Winner"), true, `${name} view: Aarav winner tag`);
      for (const [player, chips] of [["Aarav", "540"], ["Bhavna", "480"], ["Charan", "480"]] as const) {
        if (!(byName.get(player)?.chips ?? "").startsWith(chips)) {
          throw new Error(`${name} view: ${player} chips: expected ${chips}, got ${byName.get(player)?.chips}`);
        }
      }
    }
    if (pageErrors.length > 0) throw new Error(`Page errors: ${pageErrors.join("; ")}`);

    // ---- Screenshots -------------------------------------------------------
    const shots: string[] = [];
    const shot = async (page: Page, name: string, clip?: { x: number; y: number; width: number; height: number }) => {
      const file = path.join(outDir, name);
      await page.screenshot({ path: file, ...(clip ? { clip } : {}) });
      shots.push(file);
    };
    await shot(pages[0]!, "01-aarav-winner-view.png");
    await shot(pages[1]!, "02-bhavna-runner-up-view.png");
    await shot(pages[2]!, "03-charan-third-player-view.png");
    const overlayBox = await pages[0]!.locator(".showdown-card").boundingBox();
    if (overlayBox) {
      await shot(pages[0]!, "04-final-message-closeup.png", {
        x: Math.max(0, overlayBox.x - 16),
        y: Math.max(0, overlayBox.y - 16),
        width: Math.min(viewport.width, overlayBox.width + 32),
        height: overlayBox.height + 32,
      });
    }
    const boardBox = await pages[0]!.locator(".tp-play > .live-board").boundingBox();
    if (boardBox) {
      await shot(pages[0]!, "05-table-and-overlay-closeup.png", {
        x: Math.max(0, boardBox.x),
        y: Math.max(0, boardBox.y),
        width: Math.min(viewport.width, boardBox.width),
        height: Math.min(viewport.height, boardBox.height),
      });
    }

    // ---- Console report ----------------------------------------------------
    console.log(
      JSON.stringify(
        {
          room: code,
          actions: log,
          board: expectedBoard.join(" "),
          hands: TABLE.map((seat) => ({ player: seat.name, hole: expectedCards[seat.name]!.join(" "), note: seat.note })),
          banner: results.Aarav!.banner,
          tiebreak: results.Aarav!.tiebreak,
          winningHand: results.Aarav!.winningHand,
          screenshots: shots,
        },
        null,
        2,
      ),
    );
  } finally {
    for (const ctx of contexts) await ctx.close().catch(() => undefined);
    await browser.close().catch(() => undefined);
    await app.close().catch(() => undefined);
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
