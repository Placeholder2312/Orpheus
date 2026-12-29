// Starts Vite and headless Chromium with the beat evaluation harness.
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { chromium } from "playwright-core";
import { createServer } from "vite";

export function findChromium() {
  const candidates = [process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE].filter(Boolean);
  const cache = process.env.LOCALAPPDATA || process.env.HOME;
  const browsers = cache ? path.join(cache, process.env.LOCALAPPDATA ? "ms-playwright" : ".cache/ms-playwright") : "";
  if (browsers && existsSync(browsers)) {
    const dirs = readdirSync(browsers)
      .filter((name) => /^chromium-\d+$/.test(name))
      .sort()
      .reverse();
    for (const dir of dirs) {
      candidates.push(path.join(browsers, dir, "chrome-win64", "chrome.exe"));
      candidates.push(path.join(browsers, dir, "chrome-win", "chrome.exe"));
      candidates.push(path.join(browsers, dir, "chrome-linux", "chrome"));
      candidates.push(path.join(browsers, dir, "chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium"));
    }
  }
  candidates.push("C:/Program Files/Google/Chrome/Application/chrome.exe");
  candidates.push("C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe");
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) throw new Error("No Chromium found. Set PLAYWRIGHT_CHROMIUM_EXECUTABLE.");
  return found;
}

export async function openBeatEval({ headless = true, url = "/scripts/beat-eval.html" } = {}) {
  const server = await createServer({ logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await server.listen();
  const port = server.httpServer.address().port;
  const browser = await chromium.launch({ executablePath: findChromium(), headless });
  const page = await browser.newPage();
  page.on("pageerror", (error) => console.error("browser:", error.message));
  await page.goto(`http://127.0.0.1:${port}${url}`);
  await page.waitForFunction(() => Boolean(window.beatEval));
  return {
    page,
    browser,
    port,
    close: async () => {
      await browser.close();
      await server.close();
    },
  };
}
