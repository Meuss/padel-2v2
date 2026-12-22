// Headless screenshot + render stats tool.
// Usage: pnpm shoot [--out dir] [--wait ms] [--spectator] [--autoserve] [--width n --height n] [--url u] [--quality high|medium|low|auto] [--query k=v&…]
//                   [--no-join [--type text]]
// Each page is clicked once before the wait, to unlock audio (browsers need a gesture);
// stats.json then includes `audio`, the dev-only count of sounds played by type.
// --autoserve makes the player page serve by itself (toss, then a Drive at the apex), so bots rally.
// --quality pins the renderer level (default high): SwiftShader is far too slow for the
// automatic fallback, which would otherwise always drop to "low" mid-shot. "auto" pins
// nothing, so the fallback runs (use a --wait longer than ~4.5 s to see it drop).
// --query appends dev params to every page, e.g. --query banner=golden to hold a Banner.
// --no-join loads without ?join, so the join screen shows over the live arena (join.png), and
// --type then types that text into the nickname field. The join screen's dev params:
// joinView=loading|outdated holds that state, roomStatus=<playing>,<watching> fakes the room line.
// --gpu renders on the real GPU (Metal) instead of SwiftShader: real frame rates, much faster.
// --uncapped (with --gpu) lifts the vsync limit, so stats.json's fps is the real render headroom.
// --frames n --every ms also saves a sequence (player-00.png…) after the wait, to judge motion.
import { parseArgs } from "node:util";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import puppeteer from "puppeteer-core";

const { values: o } = parseArgs({
  options: {
    out: { type: "string", default: ".shots" },
    wait: { type: "string", default: "4000" },
    spectator: { type: "boolean", default: false },
    autoserve: { type: "boolean", default: false },
    width: { type: "string", default: "1440" },
    height: { type: "string", default: "900" },
    url: { type: "string", default: "http://localhost:5173" },
    quality: { type: "string", default: "high" },
    query: { type: "string", default: "" },
    "no-join": { type: "boolean", default: false },
    type: { type: "string" },
    gpu: { type: "boolean", default: false },
    uncapped: { type: "boolean", default: false },
    frames: { type: "string", default: "0" },
    every: { type: "string", default: "150" },
  },
});
if (!["high", "medium", "low", "auto"].includes(o.quality)) throw new Error(`--quality must be high, medium, low or auto, got ${o.quality}`);
const qualityParam = (o.quality === "auto" ? "" : `&quality=${o.quality}`) + (o.query ? `&${o.query}` : "");
const wait = Number(o.wait);
const width = Number(o.width);
const height = Number(o.height);
const chrome = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

async function shoot(browser, path, file, expectTags, { click = true, type } = {}) {
  const page = await browser.newPage();
  page.on("pageerror", (e) => console.error("[pageerror]", e.message));
  await page.goto(`${o.url}/${path}${qualityParam}`, { waitUntil: "domcontentloaded" });
  try {
    await page.waitForFunction(
      (n) => window.__padelScene && document.querySelectorAll(".nametag").length >= n,
      { timeout: 20000 },
      expectTags,
    );
  } catch {
    throw new Error(`Timed out waiting for scene and ${expectTags} nametags at ${path}`);
  }
  // A real (trusted) click: the page unlocks its AudioContext on the first pointerdown.
  if (click) await page.mouse.click(Math.round(width / 2), Math.round(height / 2));
  if (type !== undefined) await page.type("#nick-input", type);
  await new Promise((r) => setTimeout(r, wait));
  const fps = await page.evaluate(
    () =>
      new Promise((resolve) => {
        let n = 0;
        const t0 = performance.now();
        const tick = () => {
          n++;
          if (performance.now() - t0 >= 2000) resolve(Math.round((n * 1000) / (performance.now() - t0) * 10) / 10);
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
  );
  const stats = await page.evaluate(() => window.__padelScene.stats());
  const audio = await page.evaluate(() => (window.__padelAudioStats ? { ...window.__padelAudioStats } : undefined));
  await page.screenshot({ path: join(o.out, file) });
  for (let i = 0; i < Number(o.frames); i++) {
    await new Promise((r) => setTimeout(r, Number(o.every)));
    await page.screenshot({ path: join(o.out, file.replace(".png", `-${String(i).padStart(2, "0")}.png`)) });
  }
  return { ...stats, fps, ...(audio ? { audio } : {}) };
}

let browser;
try {
  await mkdir(o.out, { recursive: true });
  browser = await puppeteer.launch({
    executablePath: chrome,
    headless: true,
    args: [
      ...(o.gpu ? ["--use-angle=metal", "--enable-gpu"] : ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"]),
      ...(o.uncapped ? ["--disable-frame-rate-limit", "--disable-gpu-vsync"] : []),
      "--ignore-gpu-blocklist",
      "--no-first-run",
    ],
    defaultViewport: { width, height, deviceScaleFactor: 1 },
  });
  const result = {};
  const autoserve = o.autoserve ? "&autoserve=1" : "";
  if (o["no-join"]) {
    // No click: it would take the focus off the nickname field.
    result.join = await shoot(browser, "?", "join.png", 0, { click: false, type: o.type });
  } else {
    result.player = await shoot(browser, `?join=Shooter&bots=3${autoserve}`, "player.png", 4);
  }
  if (o.spectator) result.spectator = await shoot(browser, "?join=Watcher&watch=1", "spectator.png", 4);
  const json = JSON.stringify(result, null, 2);
  await writeFile(join(o.out, "stats.json"), json + "\n");
  console.log(json);
} catch (e) {
  console.error(`shoot failed: ${e.message}`);
  process.exitCode = 1;
} finally {
  await browser?.close();
}
