import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

// Run against the built web preview. Only the room API and WebSocket are mocked.
const site = process.env.TEST_WEB_URL || "http://127.0.0.1:4187";
const dir = await mkdtemp(join(tmpdir(), "yueying-network-"));
const media = new Map();
const videoRequests = [];
const server = createServer((req, res) => {
  const bytes = media.get(req.url);
  if (!bytes) { res.writeHead(404).end(); return; }
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || "");
  const start = Number(range?.[1] || 0);
  const end = Math.min(Number(range?.[2] || bytes.length - 1), bytes.length - 1);
  videoRequests.push({ url: req.url, range: !!range });
  if (start > end) { res.writeHead(416).end(); return; }
  res.writeHead(range ? 206 : 200, {
    "Content-Type": "video/mp4", "Accept-Ranges": "bytes",
    "Content-Length": end - start + 1,
    ...(range && { "Content-Range": `bytes ${start}-${end}/${bytes.length}` }),
  });
  // Deliver at most 8 KiB per 100 ms, including on loopback.
  let offset = start;
  const timer = setInterval(() => {
    const next = Math.min(end + 1, offset + 8192);
    res.write(bytes.subarray(offset, next));
    offset = next;
    if (offset > end) { clearInterval(timer); res.end(); }
  }, 100);
  res.on("close", () => clearInterval(timer));
});
let browser;
try {
  for (const [name, size] of [["low", "640x360"], ["default", "960x540"]]) {
    const file = join(dir, name + ".mp4");
    execFileSync(process.env.FFMPEG_BIN || "ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i",
      "testsrc2=size=" + size + ":rate=12", "-t", "16", "-c:v", "libx264", "-threads", "1",
      "-b:v", name === "low" ? "180k" : "650k", "-movflags", "+faststart", file]);
    media.set("/" + name, await readFile(file));
  }
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const mediaBase = "http://127.0.0.1:" + server.address().port;
  browser = await chromium.launch({ channel: "chrome" });
  const home = await browser.newPage();
  const homeRequests = [];
  home.on("request", r => homeRequests.push(r.url()));
  await home.goto(site);
  assert.ok(!homeRequests.some(url => url.includes("/RoomCall-")));
  await home.close();
  for (const [weak, ready, height] of [[true, true, 360], [false, true, 540], [true, false, 540]]) {
    const page = await browser.newPage();
    await page.addInitScript(weak => {
      Object.defineProperty(navigator, "connection", { value: { effectiveType: weak ? "3g" : "4g" } });
      sessionStorage.setItem("member", JSON.stringify({ token: "test", name: "观众", room: "room", invite: "0123456789abcdef" }));
    }, weak);
    let jobs = 0;
    const commands = [];
    await page.route("**/api/v1/**", async route => {
      const url = new URL(route.request().url());
      const path = url.pathname.slice(8);
      let json = [];
      if (path === "room") json = { title: "弱网测试", self: { id: "viewer", role: "owner", permissions: {} } };
      if (path === "assets") json = [{ id: "film", name: "电影", lowStatus: ready ? "ready" : "" }];
      if (path.endsWith("/low")) jobs++;
      if (path === "assets/film/play") {
        const low = url.searchParams.get("quality") === "low";
        if (low && !ready) return route.fulfill({ status: 404, body: "片源不可用" });
        json = { url: mediaBase + (low ? "/low" : "/default"), ttl: 3600 };
      }
      return route.fulfill({ json });
    });
    let startPlayback;
    await page.routeWebSocket("**/api/v1/live", ws => {
      function sendState(playing) {
        ws.send(JSON.stringify({ type: "state", now: Date.now(),
          state: { asset: "film", position: 2, at: Date.now(), rate: 1, version: playing ? 2 : 1, playing } }));
      }
      startPlayback = () => sendState(true);
      ws.onMessage(raw => {
      const m = JSON.parse(raw);
      if (m.token) sendState(false);
      if (m.type === "command") commands.push(m);
      });
    });
    await page.goto(site);
    await page.waitForFunction(h => {
      const v = document.querySelector("video");
      return v?.videoHeight === h && v.readyState >= 3 && Math.abs(v.currentTime - 2) < 0.2;
    }, height);
    if (weak && ready) {
      startPlayback();
      await page.waitForFunction(() => {
        const v = document.querySelector("video");
        return v && !v.paused && v.currentTime >= 5;
      });
      assert.ok(!videoRequests.some(r => r.url === "/default"));
      await page.locator(".player").hover();
      await page.getByLabel("本机画质",{exact:true}).click();
      await page.getByRole("button",{name:"原画",exact:true}).click();
      await page.waitForFunction(() => document.querySelector("video")?.videoHeight === 540);
    }
    assert.equal(jobs, 0);
    assert.deepEqual(commands, []);
    await page.close();
  }
  assert.ok(videoRequests.some(r => r.range));
  console.log("PASS: homepage deferred calls, direct ranged MP4, weak/normal/missing rendition and manual override");
} finally {
  await browser?.close();
  server.closeAllConnections();
  server.close();
  await rm(dir, { recursive: true, force: true });
}
