#!/usr/bin/env node
/**
 * Lightweight structural check of the built client bundle (used by
 * `npm run test:client`): verifies the production build exists, the recovered
 * visual shell/classnames and key test ids survived, and asset references are
 * local rather than pointing at a preview host.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(root, "client", "dist");
const failures = [];
const check = (cond, msg) => {
  if (!cond) failures.push(msg);
};

check(fs.existsSync(path.join(dist, "index.html")), "client/dist/index.html is missing — run `npm run build` first");
const chipFormatter = fs.readFileSync(path.join(root, "client/src/lib/format.ts"), "utf8");
check(!chipFormatter.includes('return `$${rounded.toLocaleString("en-US")}`'), "chip formatter still uses a currency symbol");
const chromeSource = fs.readFileSync(path.join(root, "client/src/components/SiteChrome.tsx"), "utf8");
const styleSource = fs.readFileSync(path.join(root, "client/src/index.css"), "utf8");
const callbreakSource = fs.readFileSync(path.join(root, "client/src/components/callbreak/CallbreakTable.tsx"), "utf8");
check(chromeSource.includes('aria-label="Home"'), "mobile Home navigation link has no accessible name");
check(styleSource.includes(".charter-card__intro") && styleSource.includes("color: #6b5636;"), "charter intro contrast token was not darkened");
check(styleSource.includes(".charter-seal") && styleSource.includes("color: #6f5520;"), "charter seal contrast token was not darkened");
for (const [file, label] of [
  ["client/src/pages/Poker.tsx", "Poker"],
  ["client/src/components/uno/UnoTable.tsx", "UNO"],
  ["client/src/components/teen-patti/TeenPattiTable.tsx", "Teen Patti"],
  ["client/src/components/callbreak/CallbreakTable.tsx", "Callbreak"],
]) {
  const source = fs.readFileSync(path.join(root, file), "utf8");
  check(source.includes('className="sr-only"') && source.includes(`<h1`), `${label} live table has no level-one heading`);
}
check(callbreakSource.includes('className="cb-hand" tabIndex={0}') && callbreakSource.includes('aria-label="Your cards"'), "Callbreak hand scroller is not keyboard-focusable and named");
const unoSource = fs.readFileSync(path.join(root, "client/src/components/uno/UnoTable.tsx"), "utf8");
check(unoSource.includes('className="uno-hand" tabIndex={0}') && unoSource.includes('aria-label="Your cards"'), "UNO hand scroller is not keyboard-focusable and named");
const appSource = fs.readFileSync(path.join(root, "client/src/App.tsx"), "utf8");
check(appSource.includes('path="/admin"') && appSource.includes("pages/Admin"), "admin dashboard route is missing");
const adminSource = fs.readFileSync(path.join(root, "client/src/pages/Admin.tsx"), "utf8");
check(adminSource.includes("visibilitychange") && adminSource.includes("document.visibilityState"), "admin dashboard must pause polling while the tab is hidden");
check(adminSource.includes("REFRESH_MS = 60_000"), "admin dashboard should refresh no faster than once a minute");
check(appSource.includes('path="*"') && appSource.includes("NotFound"), "unknown client routes do not render a 404 page");
check(appSource.includes("document.title") && appSource.includes('name="description"'), "route page metadata is not updated");
const htmlSource = fs.readFileSync(path.join(root, "client/index.html"), "utf8");
check(htmlSource.includes("og:title") && htmlSource.includes("og:image") && htmlSource.includes("twitter:card"), "link preview metadata is missing");
check(htmlSource.includes("/media/stj-mark.svg"), "branded SVG favicon is missing");
check(/<meta\s+name=["']robots["']\s+content=["'][^"']*noindex/i.test(htmlSource), "index.html is missing the staging noindex robots meta tag");
const robotsSource = fs.readFileSync(path.join(root, "client/public/robots.txt"), "utf8");
check(/^\s*User-agent:\s*\*\s*$/im.test(robotsSource), "robots.txt must target all user agents");
check(/^\s*Disallow:\s*\/\s*$/im.test(robotsSource), "robots.txt must disallow crawling for private staging");
check(!/^\s*Allow:\s*\/\s*$/im.test(robotsSource), "robots.txt must not allow crawling for private staging");
for (const file of ["robots.txt", "sitemap.xml", "media/stj-mark.svg", "media/social-card.svg"]) {
  check(fs.existsSync(path.join(root, "client/public", file)), `public metadata asset ${file} is missing`);
}
const legalPagePath = path.join(root, "client/src/pages/Legal.tsx");
const legalSource = fs.existsSync(legalPagePath) ? fs.readFileSync(legalPagePath, "utf8") : "";
const footerSource = fs.readFileSync(path.join(root, "client/src/components/SiteChrome.tsx"), "utf8");
for (const route of ["terms", "privacy", "contact", "responsible-play", "house-rules"]) {
  check(appSource.includes(`/${route}`), `legal route /${route} is missing`);
  check(footerSource.includes(`/${route}`), `footer link to /${route} is missing`);
  check(legalSource.includes(`/${route}`), `legal page content for /${route} is missing`);
}
for (const placeholder of ["[OPERATOR NAME]", "[CONTACT EMAIL]", "[POSTAL ADDRESS]", "[MINIMUM AGE]"]) {
  check(legalSource.includes(placeholder), `legal page placeholder ${placeholder} is missing`);
}
check(legalSource.toLowerCase().includes("not legally reviewed"), "legal drafts are not clearly marked as unreviewed");

const interactiveSource = fs.readFileSync(path.join(root, "client/src/index.css"), "utf8");
check(interactiveSource.includes(".touch-target") && interactiveSource.includes("min-height: 44px") && interactiveSource.includes("min-width: 44px"), "shared 44×44px touch-target rule is missing");
for (const file of ["client/src/pages/Home.tsx", "client/src/pages/Rummy.tsx", "client/src/components/CharterPanel.tsx", "client/src/components/uno/UnoCharter.tsx", "client/src/components/teen-patti/TeenPattiCharter.tsx", "client/src/components/callbreak/CallbreakCharter.tsx"]) {
  check(fs.readFileSync(path.join(root, file), "utf8").includes("validateNickname"), `${file} does not use shared nickname validation`);
}
check(fs.readFileSync(path.join(root, "client/src/lib/teenPattiCopy.ts"), "utf8").includes('names.length > 1 || names[0] === "You"'), "Teen Patti winner grammar does not handle a solo current player");
for (const [file, heading] of [["client/src/pages/Home.tsx", "Choose your"], ["client/src/pages/Poker.tsx", "A quiet room"], ["client/src/pages/Uno.tsx", "A lively table"], ["client/src/pages/TeenPatti.tsx", "Three cards."], ["client/src/pages/Callbreak.tsx", "Call your tricks."]]) {
  const source = fs.readFileSync(path.join(root, file), "utf8");
  check(source.includes(`${heading}{" "}`), `${file} landing heading does not preserve whitespace around its line break`);
}

if (failures.length === 0) {
  const html = fs.readFileSync(path.join(dist, "index.html"), "utf8");
  check(/<div id="root">/.test(html), "index.html does not mount #root");
  check(!/preview\.emergentagent\.com/.test(html), "index.html still references the preview host");
  check(/<meta\s+name=["']robots["']\s+content=["'][^"']*noindex/i.test(html), "built index.html is missing the staging noindex robots meta tag");
  const assetsDir = path.join(dist, "assets");
  const assets = fs.existsSync(assetsDir) ? fs.readdirSync(assetsDir) : [];
  const jsFiles = assets.filter((f) => f.endsWith(".js"));
  const cssFile = assets.find((f) => f.endsWith(".css"));
  check(jsFiles.length > 0, "no JS bundle emitted");
  check(!!cssFile, "no CSS bundle emitted");
  if (jsFiles.length > 0) {
    // The app is route-split, so test ids and copy live across chunks. Read
    // every emitted JS chunk rather than only the entry bundle.
    const js = jsFiles.map((f) => fs.readFileSync(path.join(assetsDir, f), "utf8")).join("\n");
    const requiredTestIds = [
      "club-room-shell",
      "landing-headline",
      "landing-create-room-btn",
      "landing-join-room-btn",
      "poker-table-surface",
      "pot-total-display",
      "community-cards-container",
      "dealer-button",
      "player-seat",
      "current-player-hole-cards",
      "table-footer-status",
      "room-charter-section",
      "create-room-screen",
      "charter-fields",
      "create-buyin-input",
      "create-blinds-select",
      "create-max-players-select",
      "create-timer-select",
      "generated-room-code-display",
      "copy-room-code-btn",
      "create-room-submit-btn",
      "table-console-specimen",
      "action-console",
      "bet-amount-input",
      "bet-slider",
      "action-buttons",
      "action-btn-fold",
      "action-btn-check",
      "action-btn-call",
      "action-btn-raise",
      "chat-messages-container",
      "chat-panel-toggle-button",
      "showdown-overlay",
      "winner-announcement-banner",
      "winning-hand-highlight",
      "games-preview-badge",
      "club-footer",
      // New wired states (flagged for visual pass)
      "create-nickname-input",
      "leave-room-btn",
      "lobby-member-list",
      "spectator-notice",
      "connection-banner",
      "error-toast",
      "chat-input",
      "chat-send-btn",
      // Phase 2 — Home Hub
      "home-hub",
      "hub-headline",
      "hub-game-grid",
      "game-tile-poker",
      "game-tile-uno",
      "game-tile-rummy",
      "game-tile-media-poker",
      "game-tile-status-poker",
      "hub-join-screen",
      "hub-join-code-input",
      "hub-join-name-input",
      "hub-join-submit-btn",
      // Phase 2 — UNO plain surfaces
      "uno-page",
      "uno-create-room-screen",
      "uno-create-nickname-input",
      "uno-create-stacking-input",
      "uno-create-jumpin-input",
      "uno-create-mustcall-input",
      "uno-create-penalty-select",
      "uno-create-challenge-select",
      "uno-create-max-players-select",
      "uno-create-timer-select",
      "uno-create-play-to-points-input",
      "uno-create-target-points-select",
      "uno-create-room-submit-btn",
      "uno-room-charter",
      "uno-start-game-btn",
      "uno-copy-room-code-btn",
      "uno-leave-room-btn",
      "uno-table",
      "uno-turn-indicator",
      "uno-turn-timer",
      "uno-direction",
      "uno-draw-pile",
      "uno-discard-pile",
      "uno-current-color",
      "uno-color-picker",
      "uno-color-red",
      "uno-hand",
      "uno-hand-card",
      "uno-call-btn",
      "uno-challenge-btn",
      "uno-pass-btn",
      "uno-round-result",
      "uno-next-round-btn",
      "uno-side-panel",
      // Rummy MVP
      "rummy-page",
      "rummy-charter",
      "rummy-variant",
      "rummy-live-table",
      "table-paused",
      // Phase 3 — shared chrome, primitives, live layout, audio + motion
      "nav-back-btn",
      "nav-home-btn",
      "sound-control",
      "sound-toggle-btn",
      "sound-volume-slider",
      "join-at-hub-link",
      "live-table-layout",
      "player-dock",
      "poker-turn-status",
      "poker-turn-timer",
      "status-pot",
      "status-blinds",
      "status-hand",
      "uno-turn-status",
      "uno-turn-timer",
      "uno-draw-pile-count",
      "uno-discard-pile-count",
      "parlor-log-drawer",
      "drawer-close-btn",
      "drawer-backdrop",
      "shuffle-veil",
      "pot-payout",
      // Steward's Room — private admin dashboard
      "admin-page",
      "admin-gate-title",
      "admin-token-input",
      "admin-login-btn",
      "admin-kpi-rooms",
      "admin-kpi-hands",
      "admin-kpi-players",
      "admin-kpi-live",
      "admin-kpi-pot",
      "admin-kpi-actions",
      "admin-refresh-btn",
      "admin-lock-btn",
    ];
    for (const id of requiredTestIds) check(js.includes(id), `bundle is missing test id: ${id}`);
    check(js.includes("Play money only: no purchase, no cash value, not redeemable"), "play-money notice is missing from the built app");
    check(
      js.includes("room:create") && js.includes("room:lookup") && js.includes("game:action"),
      "socket protocol events missing from bundle",
    );
    for (const id of [
      "join-room-screen",
      "join-code-input",
      "join-name-input",
      "join-room-submit-btn",
      "uno-join-screen",
      "uno-join-code-input",
      "uno-join-name-input",
      "uno-join-submit-btn",
    ]) {
      check(!js.includes(`"${id}"`), `duplicate join-by-cipher test id still in bundle: ${id}`);
    }
    for (const media of [
      "/media/poker-placeholder.svg",
      "/media/uno-placeholder.svg",
      "/media/rummy-placeholder.svg",
      "/media/teen-patti-placeholder.svg",
      "/media/callbreak-placeholder.svg",
    ]) {
      check(js.includes(media), `bundle is missing media path: ${media}`);
    }
    for (const cue of [
      "card-deal.wav",
      "card-draw.wav",
      "card-play.wav",
      "shuffle.wav",
      "chip.wav",
      "bet.wav",
      "fold.wav",
      "win.wav",
      "tick.wav",
      "tick-urgent.wav",
      "tick-final.wav",
    ]) {
      check(js.includes(cue), `bundle is missing audio cue reference: ${cue}`);
    }
    check(!/preview\.emergentagent\.com/.test(js), "bundle still references the preview host");
  }
  if (cssFile) {
    const css = fs.readFileSync(path.join(assetsDir, cssFile), "utf8");
    check(css.includes(".club-shell"), "recovered visual shell CSS missing");
    check(css.includes(".playing-card"), "card CSS missing");
    check(css.includes(".charter-card"), "charter card CSS missing");
    check(css.includes(".seat-top-left") && css.includes(".seat-left"), "oval seat positions missing");
    check(css.includes(".hub-grid") && css.includes(".hub-tile"), "Home Hub CSS missing");
    check(css.includes(".hub-tile__poster"), "Hub static game artwork CSS missing");
    check(css.includes(".ui-btn") && css.includes(".ui-toggle") && css.includes(".ui-panel--dark"), "shared UI primitive CSS missing");
    check(css.includes(".status-strip") && css.includes(".side-drawer") && css.includes(".sound-control"), "shared live chrome CSS missing");
    check(css.includes(".live-play") && css.includes(".player-dock"), "live table layout CSS missing");
    check(css.includes(".uno-table") && css.includes(".uno-card"), "UNO themed CSS missing");
    check(css.includes(".admin-shell") && css.includes(".admin-kpi") && css.includes(".admin-gate") && css.includes(".admin-chart"), "admin dashboard CSS missing");
  }
  const fontsDir = path.join(root, "client", "public", "fonts");
  check(fs.existsSync(fontsDir) && fs.readdirSync(fontsDir).length > 20, "local font files missing");
  const mediaDir = path.join(dist, "media");
  for (const file of [
    "poker-placeholder.svg",
    "uno-placeholder.svg",
    "rummy-placeholder.svg",
    "teen-patti-placeholder.svg",
    "callbreak-placeholder.svg",
  ]) {
    check(fs.existsSync(path.join(mediaDir, file)), `media asset missing from build: media/${file}`);
    if (fs.existsSync(path.join(mediaDir, file))) {
      check(fs.statSync(path.join(mediaDir, file)).size > 1024, `media asset suspiciously small: media/${file}`);
    }
  }
  const audioDir = path.join(dist, "audio");
  for (const file of [
    "card-deal.wav",
    "card-draw.wav",
    "card-play.wav",
    "shuffle.wav",
    "chip.wav",
    "bet.wav",
    "fold.wav",
    "win.wav",
    "tick.wav",
    "tick-urgent.wav",
    "tick-final.wav",
  ]) {
    check(fs.existsSync(path.join(audioDir, file)), `audio cue missing from build: audio/${file}`);
  }
}

if (failures.length > 0) {
  console.error("Client check failed:");
  for (const f of failures) console.error(` - ${f}`);
  process.exit(1);
}
console.log("Client check passed: production bundle contains the wired shell, all test ids and local assets.");
