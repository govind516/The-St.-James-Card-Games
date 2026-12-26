import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const base = process.env.GAMEPLAY_URL ?? "http://localhost:5173";
const executablePath = process.env.PW_EXECUTABLE_PATH;
const browser = await chromium.launch({ executablePath, headless: true });
const contexts = [];
const pageFor = async (width = 1366) => {
  const context = await browser.newContext({ viewport: { width, height: width < 700 ? 844 : 768 }, hasTouch: width < 700 });
  contexts.push(context);
  return context.newPage();
};
async function clickFirstEnabled(page, selectors) {
  for (const selector of selectors) {
    const button = page.locator(selector).first();
    if (await button.count() && await button.isEnabled().catch(() => false)) { await button.click(); return selector; }
  }
  throw new Error(`No legal game control enabled: ${selectors.join(", ")}`);
}
async function hostRoom(game) {
  const host = await pageFor();
  await host.goto(`${base}${game.route}`, { waitUntil: "networkidle" });
  await host.locator(game.name).fill("ReleaseHost");
  if (game.players) await host.locator(game.players).selectOption(String(game.playerCount));
  if (game.extra) await game.extra(host);
  await host.locator(game.create).click();
  await host.waitForSelector(game.startLobby, { timeout: 15000 });
  const code = (await host.locator(game.code).innerText()).trim();
  const others = [];
  for (let i = 1; i < game.playerCount; i++) {
    const page = await pageFor();
    await page.goto(`${base}/`, { waitUntil: "networkidle" });
    await page.locator("[data-testid=hub-join-code-input]").fill(code);
    await page.locator("[data-testid=hub-join-name-input]").fill(`ReleaseGuest${i}`);
    await page.locator("[data-testid=hub-join-submit-btn]").click();
    await page.waitForURL(new RegExp(`${game.route.replaceAll("/", "\\/")}\\?code=`), { timeout: 15000 });
    others.push(page);
  }
  await host.waitForFunction((selector) => !document.querySelector(selector)?.disabled, game.startLobby, { timeout: 15000 });
  await host.locator(game.startLobby).click();
  await host.waitForSelector(game.live, { timeout: 15000 });
  for (const page of others) await page.waitForSelector(game.live, { timeout: 15000 });
  return { host, pages: [host, ...others] };
}

const games = [
  { id: "poker", route: "/poker", name: "[data-testid=create-nickname-input]", players: "[data-testid=create-max-players-select]", playerCount: 2, create: "[data-testid=create-room-submit-btn]", startLobby: "[data-testid=create-room-submit-btn]", code: "[data-testid=generated-room-code-display] strong", live: "[data-testid=live-table-layout]", act: ["[data-testid=action-btn-check]", "[data-testid=action-btn-call]", "[data-testid=action-btn-fold]"] },
  { id: "uno", route: "/uno", name: "[data-testid=uno-create-nickname-input]", players: "[data-testid=uno-create-max-players-select]", playerCount: 2, create: "[data-testid=uno-create-room-submit-btn]", startLobby: "[data-testid=uno-start-game-btn]", code: "[data-testid=uno-generated-room-code-display] strong", live: "[data-testid=uno-table]", act: ["[data-testid=uno-color-red]", "[data-testid=uno-hand-card]:not([disabled])", "[data-testid=uno-draw-pile]:not([disabled])"] },
  { id: "rummy", route: "/rummy", name: "[data-testid=rummy-name]", players: "[data-testid=rummy-players]", playerCount: 2, create: "[data-testid=rummy-create-room]", startLobby: "[data-testid=rummy-start-game]", code: "[data-testid=rummy-room-code] strong", live: "[data-testid=rummy-live-table]", act: [".rummy-deck-pile:not([disabled])"] },
  { id: "teen-patti", route: "/teen-patti", name: "[data-testid=tp-create-nickname-input]", players: "[data-testid=tp-create-max-players-select]", playerCount: 2, create: "[data-testid=tp-create-room-submit-btn]", startLobby: "[data-testid=tp-start-game-btn]", code: "[data-testid=tp-generated-room-code-display] strong", live: "[data-testid=tp-table]", act: ["[data-testid=tp-see-btn]", "[data-testid=tp-chaal-btn]", "[data-testid=tp-show-btn]"] },
  { id: "callbreak", route: "/callbreak", name: "[data-testid=cb-create-nickname-input]", playerCount: 4, extra: (page) => page.locator("[data-testid=cb-create-deals-select]").selectOption("1"), create: "[data-testid=cb-create-room-submit-btn]", startLobby: "[data-testid=cb-start-game-btn]", code: "[data-testid=cb-generated-room-code-display] strong", live: "[data-testid=cb-table]", act: ["[data-testid=cb-bid-1]", "[data-testid=cb-bid-3]", "[data-testid=cb-hand-card][data-legal=true]"] },
];

try {
  const results = [];
  for (const game of games) {
    const { pages } = await hostRoom(game);
    let acted = false;
    if (game.id === "rummy") {
      const active = await pages[0].locator(".rummy-deck-pile").isEnabled() ? pages[0] : pages[1];
      await active.locator(".rummy-deck-pile").click();
      await active.waitForFunction(() => document.querySelectorAll(".rummy-card").length === 8);
      await active.locator(".rummy-card").first().click();
      assert.equal(await active.locator(".rummy-card").first().getAttribute("aria-pressed"), "true", "Rummy card selection did not update");
      await active.getByRole("button", { name: "Discard selected" }).click();
      await active.waitForFunction(() => document.querySelectorAll(".rummy-card").length === 7);
      acted = true;
    }
    for (const page of pages) {
      if (acted) break;
      for (const selector of game.act) {
        const control = page.locator(`${selector}:not([disabled])`).first();
        if (await control.count() && await control.isEnabled().catch(() => false)) {
          await control.click();
          acted = true;
          break;
        }
      }
      if (acted) break;
    }
    assert.equal(acted, true, `${game.id} had no playable control after the round started`);
    results.push({ game: game.id, playable: true });
  }
  console.log(JSON.stringify({ ok: true, results }));
} finally {
  for (const context of contexts) await context.close();
  await browser.close();
}
