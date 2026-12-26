import assert from "node:assert/strict";
import { chromium, webkit } from "playwright-core";
import { io } from "socket.io-client";

const base = process.env.GAMEPLAY_URL ?? "http://localhost:5173";
const api = process.env.RUMMY_TEST_API ?? "http://localhost:4000";
const matrix = [
  ["basic", 2], ["basic", 6], ["indian", 2], ["indian", 6],
];
const outcomes = [];
const caseLimit = Number(process.env.RUMMY_MATRIX_LIMIT ?? 0);
const filters = process.env.RUMMY_CASE_FILTER ? process.env.RUMMY_CASE_FILTER.split(":") : [];
const rankLabel = (rank) => rank;
const suitLabel = { c: "c", d: "d", h: "h", s: "s" };

async function arrangeKnownWinner(code) {
  const socket = io(api, { transports: ["websocket"], forceNew: true, reconnection: false, timeout: 5000 });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Rummy test-hook socket connect timed out")), 5000);
      socket.once("connect", () => { clearTimeout(timer); resolve(); });
      socket.once("connect_error", (error) => { clearTimeout(timer); reject(error); });
    });
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Rummy test deal acknowledgement timed out")), 5000);
      socket.emit("test:rummy:arrange-known-win", { code }, (reply) => {
        clearTimeout(timer);
        if (!reply?.ok) reject(new Error(reply?.error ?? "Rummy test deal failed"));
        else resolve(reply);
      });
    });
  } finally {
    socket.close();
  }
}

async function play(browserType, variant, playerCount, mobile, checkChat) {
  const browser = await browserType.launch({ executablePath: process.env.PW_EXECUTABLE_PATH || undefined, headless: true });
  const contexts = [];
  const viewport = mobile ? { width: 390, height: 844 } : { width: 1366, height: 768 };
  const newPage = async () => {
    const context = await browser.newContext({ viewport, hasTouch: mobile });
    contexts.push(context);
    return context.newPage();
  };
  try {
    const host = await newPage();
    const errors = [];
    host.on("pageerror", (error) => errors.push(error.message));
    await host.goto(`${base}/rummy`, { waitUntil: "networkidle" });
    await host.locator("[data-testid=rummy-name]").fill("RummyHost");
    await host.locator("[data-testid=rummy-variant]").selectOption(variant);
    await host.locator("[data-testid=rummy-players]").selectOption(String(playerCount));
    await host.locator("[data-testid=rummy-create-room]").click();
    await host.waitForSelector("[data-testid=rummy-start-game]");
    const code = (await host.locator("[data-testid=rummy-room-code] strong").innerText()).trim();
    const pages = [host];
    for (let index = 1; index < playerCount; index++) {
      const guest = await newPage();
      await guest.goto(`${base}/`, { waitUntil: "networkidle" });
      await guest.locator("[data-testid=hub-join-code-input]").fill(code);
      await guest.locator("[data-testid=hub-join-name-input]").fill(`RummyGuest${index}`);
      await guest.locator("[data-testid=hub-join-submit-btn]").click();
      await guest.waitForURL(/\/rummy\?code=/);
      await guest.waitForTimeout(350);
      pages.push(guest);
    }
    await host.waitForFunction((names) => names.every((name) => document.body.innerText.includes(name)), pages.slice(1).map((_, index) => `RummyGuest${index + 1}`), { timeout: 15000 });
    await host.waitForFunction(() => !document.querySelector("[data-testid=rummy-start-game]")?.disabled);
    await host.locator("[data-testid=rummy-start-game]").click();
    await host.waitForSelector("[data-testid=rummy-live-table]");
    await host.waitForFunction(() => document.querySelector("[data-testid=rummy-stock-pile]")?.disabled === false);

    const arranged = await arrangeKnownWinner(code);
    const drawCard = arranged.drawCard;
    const drawCardLabel = `${rankLabel(drawCard.rank)} of ${suitLabel[drawCard.suit]}`;
    await host.waitForFunction(() => document.querySelectorAll(".rummy-card").length > 0);
    await host.locator("[data-testid=rummy-stock-pile]").click();
    const winningSize = variant === "indian" ? 13 : 7;
    await host.waitForFunction((size) => document.querySelectorAll(".rummy-card").length === size + 1 && document.querySelector(".rummy-phase-pill")?.textContent === "DISCARD", winningSize, { timeout: 10000 }).catch(async () => {
      throw new Error(`Rummy draw did not advance; hand=${await host.locator(".rummy-card").count()}; phase=${await host.locator(".rummy-phase-pill").innerText().catch(() => "missing")}; stock=${await host.locator("[data-testid=rummy-stock-pile]").isEnabled().catch(() => false)}; body=${(await host.locator("body").innerText()).slice(-1000)}`);
    });

    const invalid = host.locator(`.rummy-card:not([aria-label="${drawCardLabel}"])`).first();
    if (mobile) await invalid.tap(); else await invalid.click();
    await host.getByRole("button", { name: "Declare hand" }).click();
    await host.waitForFunction(() => document.querySelector("[data-testid=error-toast]")?.textContent?.includes("does not meet") === true);
    assert.equal(await host.locator(".rummy-phase-pill").innerText(), "DISCARD", "invalid declaration must leave the round active");

    const winningDiscard = host.locator(`.rummy-card[aria-label="${drawCardLabel}"]`);
    if (mobile) await winningDiscard.tap(); else await winningDiscard.click();
    await host.getByRole("button", { name: "Declare hand" }).click();
    await host.waitForSelector("[data-testid=rummy-round-result]");
    assert.match(await host.locator("[data-testid=rummy-round-result]").innerText(), /RummyHost wins the round/);

    const ledger = await host.evaluate(async (roomCode) => {
      const response = await fetch(`/api/ledger/${roomCode}`);
      return { status: response.status, body: await response.json() };
    }, code);
    assert.equal(ledger.status, 200, "completed Rummy result should be available in the ledger");
    const winner = ledger.body.hands?.[0]?.winners?.[0];
    assert.equal(winner?.playerId, arranged.winnerId, "ledger should record the declared winner");
    assert.equal(ledger.body.hands?.[0]?.game?.winnerId, arranged.winnerId, "Rummy ledger details should agree on the winner");

    await host.locator("[data-testid=rummy-next-round-btn]").click();
    await host.waitForFunction(() => document.querySelector("[data-testid=rummy-status-round]")?.textContent?.includes("#2") === true, { timeout: 10000 }).catch(async () => {
      throw new Error(`Host did not start Rummy round two; round=${await host.locator("[data-testid=rummy-status-round]").innerText().catch(() => "missing")}; phase=${await host.locator(".rummy-phase-pill").innerText().catch(() => "missing")}; body=${(await host.locator("body").innerText()).slice(-1200)}`);
    });
    assert.equal(await host.locator(".rummy-phase-pill").innerText(), "DRAW");
    await host.waitForFunction((size) => document.querySelectorAll(".rummy-card").length === size, winningSize);

    if (checkChat) {
      const drawer = host.getByTestId("chat-panel-toggle-btn");
      if (await drawer.count()) await drawer.click();
      const chat = host.getByTestId("chat-input");
      await chat.waitFor();
      const maxLength = Number(await chat.getAttribute("maxlength"));
      assert.equal(maxLength, 240, "normal chat input must cap typed messages at the shared UI limit");
      await chat.click();
      await chat.pressSequentially("x".repeat(500));
      assert.equal((await chat.inputValue()).length, 240, "normal keyboard input cannot compose an oversized chat message");
    }
    assert.deepEqual(errors, [], "Rummy browser run should not produce page errors");
    const outcome = { browser: browserType.name(), variant, players: playerCount, viewport: mobile ? "mobile" : "desktop", invalidDeclarationRejected: true, ledgerWinnerId: winner?.playerId, winnerWasHost: winner?.playerId === arranged.winnerId, nextRound: true, ...(checkChat ? { chatTypedLimit: 240 } : {}) };
    outcomes.push(outcome);
    console.log(JSON.stringify(outcome));
  } finally {
    for (const context of contexts) await context.close();
    await browser.close();
  }
}

for (const browserType of [chromium, webkit]) {
  for (const [variant, players] of matrix) {
    for (const mobile of [false, true]) {
      if (filters.length && (filters[0] !== browserType.name() || filters[1] !== variant || Number(filters[2]) !== players || filters[3] !== (mobile ? "mobile" : "desktop"))) continue;
      await play(browserType, variant, players, mobile, outcomes.length === 0);
      if (caseLimit > 0 && outcomes.length >= caseLimit) {
        console.log(JSON.stringify({ ok: true, cases: outcomes }));
        process.exit(0);
      }
      // The matrix drives 48 guest lookups and joins from one local IP. Pause
      // halfway so the per-IP token buckets (30 burst, 30/min refill) refill
      // instead of tripping rate limits; this is pacing, not a retry.
      if (outcomes.length === 8) await new Promise((resolve) => setTimeout(resolve, 45_000));
    }
  }
}
const expectedCases = filters.length ? 1 : (caseLimit > 0 ? Math.min(caseLimit, 16) : 16);
if (outcomes.length !== expectedCases) throw new Error(`Expected ${expectedCases} Rummy browser cases; ran ${outcomes.length}.`);
console.log(JSON.stringify({ ok: true, cases: outcomes }));
