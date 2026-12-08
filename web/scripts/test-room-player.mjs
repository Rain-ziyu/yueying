import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const browser = await chromium.launch({
  ...(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : { channel: "chrome" }),
  headless: process.env.HEADED !== "1",
});

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const api = process.env.TEST_API_URL || "http://localhost:8080";
  const asset = "test-clip";
  const owner = { id: "owner", role: "owner", permissions: {} };
  let nextCommand = Promise.withResolvers();
  const live = Promise.withResolvers();
  const qualityRequests = [];
  const webUrl = process.env.TEST_WEB_URL || "http://localhost:5173";
  const clipUrl = new URL("/test-room-player.webm", webUrl).href;
  await page.addInitScript(api => {
    localStorage.setItem("api-origin", api);
    sessionStorage.setItem("member", JSON.stringify({
      token: "room-test", name: "房主", invite: "0123456789abcdef", room: "test",
    }));
    const session = navigator.mediaSession;
    const setActionHandler = session.setActionHandler.bind(session);
    window.mediaActions = {};
    session.setActionHandler = (action, handler) => {
      window.mediaActions[action] = handler;
      setActionHandler(action, handler);
    };
  }, api);
  await page.route(clipUrl, route => route.fulfill({
    path: fileURLToPath(new URL("./fixtures/room-player.webm", import.meta.url)),
    contentType: "video/webm",
  }));
  await page.route("**/api/v1/**", route => {
    const { pathname, search } = new URL(route.request().url());
    const response = {
      "/api/v1/room": { title: "播放器验证", self: owner },
      "/api/v1/assets": [{ id: asset, name: "测试视频", transcode: "ready" }],
      ["/api/v1/assets/" + asset + "/play"]: { url: clipUrl, ttl: 3600 },
      ["/api/v1/assets/" + asset + "/low"]: { status: "ready" },
    };
    if (pathname.endsWith("/play") || pathname.endsWith("/low")) qualityRequests.push(pathname + search);
    return route.fulfill({ json: response[pathname] ?? [] });
  });
  await page.routeWebSocket("**/api/v1/live", socket => {
    live.resolve(socket);
    socket.onMessage(message => {
      const request = JSON.parse(message);
      if (request.type === "command") {
        nextCommand.resolve(request);
        nextCommand = Promise.withResolvers();
      }
    });
  });
  await page.goto(webUrl);
  const socket = await live.promise;
  const sendState = (rate = 1, version = 1, playing = false) => socket.send(JSON.stringify({
    type: "state", now: Date.now(),
    state: { version, asset, playing, position: 0, rate, at: Date.now() },
  }));
  async function expectCommand(action, trigger) {
    const [command] = await Promise.all([
      Promise.race([nextCommand.promise, wait(5000, undefined, { ref: false })]),
      trigger(),
    ]);
    assert.equal(command?.action, action);
    return command;
  }
  sendState();

  const player = page.locator(".player");
  const quality = player.getByRole("button", { name: /^本机画质/ });
  const pip = player.getByRole("button", { name: "画中画", exact: true });
  await page.waitForFunction(
    () => {
      const video = document.querySelector(".stage video");
      if (video?.error) throw new Error(video.error.message);
      return video?.readyState >= 1;
    },
    undefined,
    { timeout: 10000 },
  );

  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await quality.click();
    const menu = player.getByRole("menu", { name: "本机画质" });
    const [box, origin, viewport] = await Promise.all([
      menu.boundingBox(), quality.boundingBox(), player.boundingBox(),
    ]);
    assert.ok(box.y + box.height <= origin.y && box.y >= viewport.y, String(width));
    assert.ok(box.x >= viewport.x && box.x + box.width <= viewport.x + viewport.width, String(width));
    const row = await player.locator(".transport .player-button").evaluateAll(buttons =>
      buttons.map(button => button.getBoundingClientRect().top),
    );
    assert.ok(row.every(top => Math.abs(top - row[0]) < 1), `toolbar at ${width}px`);
    assert.equal(await menu.getByRole("menuitemradio", { name: "默认画质" }).getAttribute("aria-checked"), "true");
    await page.keyboard.press("Escape");
    assert.equal(await quality.evaluate(element => document.activeElement === element), true);
    assert.equal(await quality.getAttribute("aria-expanded"), "false");
  }

  const duringQualityChange = nextCommand.promise;
  await quality.press("ArrowUp");
  await Promise.all([
    page.waitForRequest(request => new URL(request.url()).searchParams.get("quality") === "low"),
    page.keyboard.press("Enter"),
  ]);
  assert.match(await quality.getAttribute("aria-label"), /360p/);
  assert.ok(qualityRequests.some(path => path.endsWith("/low?retry=1")));
  assert.equal(nextCommand.promise, duringQualityChange, "quality is local to the viewer");

  const rate = player.getByRole("button", { name: /^倍速/ });
  await rate.click();
  const rateCommand = await expectCommand("rate", () =>
    player.getByRole("menuitemradio", { name: "1.25×" }).click(),
  );
  assert.equal(rateCommand.state.rate, 1.25);
  sendState(1.25, 2);

  await player.getByRole("button", { name: "全屏", exact: true }).click();
  await player.getByRole("button", { name: "退出全屏", exact: true }).click();

  await pip.click();
  await page.waitForFunction(() => document.pictureInPictureElement === document.querySelector(".stage video"));
  assert.equal(await pip.getAttribute("aria-pressed"), "true");
  await expectCommand("play", () => page.evaluate(() => window.mediaActions.play({ action: "play" })));
  sendState(1.25, 3, true);
  await page.waitForFunction(() => {
    const video = document.pictureInPictureElement;
    return video && !video.paused && video.currentTime > 0.1;
  });
  await expectCommand("pause", () => page.evaluate(() => window.mediaActions.pause({ action: "pause" })));
  sendState(1.25, 4);
  await page.waitForFunction(() => document.pictureInPictureElement?.paused);

  await page.evaluate(() => document.exitPictureInPicture());
  await player.getByRole("button", { name: "画中画", pressed: false }).waitFor();
  socket.send(JSON.stringify({ type: "access", self: { ...owner, role: "member" } }));
  await player.getByRole("button", { name: /^倍速/, disabled: true }).waitFor();
  await pip.click();
  await player.getByRole("button", { name: "画中画", pressed: true }).waitFor();
  const whenGuestPlays = nextCommand.promise;
  await page.evaluate(() => window.mediaActions.play({ action: "play" }));
  const guestCommand = await Promise.race([whenGuestPlays, wait(250, undefined, { ref: false })]);
  assert.equal(guestCommand, undefined, "guest PiP play obeys room permissions");
  await page.getByRole("button", { name: "离开房间" }).click();
  await page.waitForFunction(() => !document.pictureInPictureElement && !window.mediaActions.play);
  console.log("Room player layout, quality, rate, fullscreen, native PiP and room permissions passed.");
} finally {
  await browser.close();
}
