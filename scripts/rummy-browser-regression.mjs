import assert from "node:assert/strict";

import * as playwright from "playwright-core";

const browserName = process.env.BROWSER ?? "chromium";
const browserType = playwright[browserName];
const browser = await browserType.launch({
  executablePath: process.env.PW_EXECUTABLE_PATH || undefined,
  headless: true,
});
const viewport = { width: Number(process.env.WIDTH ?? 1366), height: Number(process.env.HEIGHT ?? 768) };
const playerCount = Number(process.env.PLAYERS ?? 2);
const contexts = [];
try {
  const hostContext = await browser.newContext({ viewport, hasTouch: viewport.width <= 768 }); contexts.push(hostContext);
  const host = await hostContext.newPage();
  await host.goto("http://localhost:5173/rummy", { waitUntil: "networkidle" });
  await host.locator("[data-testid=rummy-name]").fill("RummyHost");
  await host.locator("[data-testid=rummy-players]").selectOption(String(playerCount));
  await host.locator("[data-testid=rummy-create-room]").click();
  await host.waitForSelector("[data-testid=rummy-start-game]");
  const code = (await host.locator("[data-testid=rummy-room-code] strong").innerText()).trim();
  const players = [host];
  for (let index = 1; index < playerCount; index++) {
    const context = await browser.newContext({ viewport, hasTouch: viewport.width <= 768 }); contexts.push(context);
    const guest = await context.newPage();
    await guest.goto("http://localhost:5173/", { waitUntil: "networkidle" });
    await guest.locator("[data-testid=hub-join-code-input]").fill(code);
    await guest.locator("[data-testid=hub-join-name-input]").fill(`RummyGuest${index}`);
    await guest.locator("[data-testid=hub-join-submit-btn]").click();
    await guest.waitForURL(/\/rummy\?code=/);
    await guest.waitForTimeout(350);
    players.push(guest);
  }
  await host.waitForFunction((names) => names.every((name) => document.body.innerText.includes(name)), players.slice(1).map((_, i) => `RummyGuest${i + 1}`), { timeout: 10000 }).catch(async () => {
    throw new Error(`Room did not seat all ${playerCount} players: ${(await host.locator("body").innerText()).slice(-1200)}`);
  });
  await host.waitForFunction(() => !document.querySelector("[data-testid=rummy-start-game]")?.disabled);
  await host.locator("[data-testid=rummy-start-game]").click();
  for (const [index, page] of players.entries()) {
    await page.waitForSelector(".rummy-card", { timeout: 10000 }).catch(async () => {
      throw new Error(`Rummy player ${index + 1} did not receive a hand after start: ${(await page.locator("body").innerText()).slice(-800)}`);
    });
  }

  const activePage = await host.locator(".rummy-deck-pile").isEnabled() ? host : players.find((page) => page !== host);
  if (!activePage) throw new Error("No Rummy player page available");
  await activePage.locator(".rummy-deck-pile").click();
  await activePage.waitForFunction(() => document.querySelectorAll(".rummy-card").length === 8);
  const card = activePage.locator(".rummy-card").first();
  await activePage.evaluate(() => { window.__rummyClicks = 0; document.addEventListener("click", (event) => { if (event.target instanceof Element && event.target.closest(".rummy-card")) window.__rummyClicks++; }, true); });
  if (viewport.width <= 768) await card.tap(); else await card.click();
  await activePage.waitForTimeout(120);
  const pressed = await card.getAttribute("aria-pressed");
  const details = await card.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return { rect: { x: r.x, y: r.y, w: r.width, h: r.height }, hit: hit?.outerHTML.slice(0, 160) };
  });
  const clickCount = await activePage.evaluate(() => window.__rummyClicks);
  assert.equal(pressed, "true", `a dealt card should become selected after browser input; ${JSON.stringify({ ...details, clickCount, outer: await card.evaluate((el) => el.outerHTML.slice(0, 260)) })}`);
  assert.equal(await activePage.getByRole("button", { name: "Discard selected" }).isEnabled(), true, "selecting a card should enable discard");
  await activePage.getByRole("button", { name: "Discard selected" }).click();
  await activePage.waitForFunction(() => document.querySelectorAll(".rummy-card").length === 7);

  const nextPage = players.find((page) => page !== activePage);
  if (!nextPage) throw new Error("Rummy regression needs a second player");
  await nextPage.waitForFunction(() => { const pile = document.querySelector(".rummy-deck-pile"); return !!pile && !pile.hasAttribute("disabled"); });
  await nextPage.waitForTimeout(500);
  const discardCard = (await nextPage.locator(".rummy-discard-pile .playing-card").last().getAttribute("aria-label")) ?? "";
  const suitCodes = { "♣": "c", "♦": "d", "♥": "h", "♠": "s" };
  const match = /^(.+) of (.)$/.exec(discardCard);
  if (!match) throw new Error(`Could not read the visible discard card: ${discardCard}`);
  const protectedLabel = `${match[1] === "10" ? "T" : match[1]} of ${suitCodes[match[2]]}`;
  await nextPage.getByRole("button", { name: "Take discard" }).click();
  await nextPage.waitForFunction(() => document.querySelectorAll(".rummy-card").length === 8);
  const protectedCard = nextPage.locator(`.rummy-card[aria-label="${protectedLabel}"]`);
  await protectedCard.click();
  await nextPage.getByRole("button", { name: "Discard selected" }).click();
  await nextPage.waitForTimeout(150);
  assert.equal(await nextPage.locator(".rummy-phase-pill").innerText(), "DISCARD", `the card just taken from discard must not be accepted as the same turn's discard; top=${discardCard}, expected=${protectedLabel}, hand=${JSON.stringify(await nextPage.locator(".rummy-card").evaluateAll((els) => els.map((el) => el.getAttribute("aria-label"))))}`);
  const alternative = nextPage.locator(`.rummy-card:not([aria-label="${protectedLabel}"])`).first();
  await alternative.click();
  await nextPage.getByRole("button", { name: "Discard selected" }).click();
  await nextPage.waitForFunction(() => document.querySelectorAll(".rummy-card").length === 7);
  console.log(JSON.stringify({ ok: true, browserName, viewport, playerCount, code, selectedCard: await card.getAttribute("aria-label"), protectedDiscardRejected: true }));
} finally {
  for (const context of contexts) await context.close();
  await browser.close();
}
