import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";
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
  const guest = { id: "guest", name: "小满", role: "member", permissions: {}, rtt: 32 };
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
  const clip = await readFile(new URL("./fixtures/room-player.webm", import.meta.url));
  await page.route(clipUrl, route => {
    const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range || "");
    const start = range ? Number(range[1]) : 0;
    const end = Math.min(range?.[2] ? Number(range[2]) : clip.length - 1, clip.length - 1);
    return route.fulfill({
      status: range ? 206 : 200, contentType: "video/webm",
      headers: { "Accept-Ranges": "bytes", ...(range ? { "Content-Range": `bytes ${start}-${end}/${clip.length}` } : {}) },
      body: clip.subarray(start, end + 1),
    });
  });
  await page.route("**/api/v1/**", route => {
    const { pathname, search } = new URL(route.request().url());
    const response = {
      "/api/v1/room": { title: "播放器验证", self: owner },
      "/api/v1/room/members": [guest],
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
      if (request.type === "chat") {
        socket.send(JSON.stringify({ ...request, id: crypto.randomUUID(), name: "房主", at: Date.now() }));
      }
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
  const roster = [{ ...owner, name: "望舒", rtt: 18 }, guest];
  const presence = members => socket.send(JSON.stringify({ type: "presence", members }));
  presence(roster);
  socket.send(JSON.stringify({ type: "chatHistory", messages: [{ id: "first", name: "小满", text: "已经入座" }] }));

  const player = page.locator(".player");
  const quality = player.getByRole("button", { name: /^本机画质/ });
  const pip = player.getByRole("button", { name: "画中画", exact: true });
  const log = page.getByRole("log", { name: "弹幕记录" });
  const sidebar = page.getByRole("complementary", { name: "房间互动" });
  await page.waitForFunction(
    () => {
      const video = document.querySelector(".stage video");
      if (video?.error) throw new Error(video.error.message);
      return video?.readyState >= 1;
    },
    undefined,
    { timeout: 10000 },
  );

  await log.getByText("已经入座", { exact: false }).waitFor();
  assert.equal(await player.locator(".bullet").count(), 0, "restoring history never replays bullets");
  await page.getByRole("heading", { name: "播放器验证" }).waitFor();
  assert.equal(await page.locator(".host-identity strong").textContent(), "望舒");
  assert.equal(await sidebar.locator(".audience-preview").getByRole("img", { name: "网络已连接" }).count(), 2);
  await sidebar.getByRole("button", { name: /在线成员/ }).hover();
  await sidebar.getByRole("button", { name: "设置权限：小满" }).click();
  await page.waitForFunction(() => document.querySelector("select[aria-label='选择成员']")?.value === "guest");
  await page.getByRole("button", { name: "关闭房间管理" }).click();
  const bullets = player.getByRole("button", { name: "显示弹幕" });
  await bullets.click();
  await sidebar.getByRole("textbox", { name: "弹幕内容" }).fill("只在聊天区显示");
  await sidebar.getByRole("button", { name: "发送弹幕" }).click();
  await log.getByText("只在聊天区显示", { exact: false }).waitFor();
  assert.equal(await player.locator(".bullet").count(), 0);
  await bullets.click();
  await player.locator(".volume-control summary").click();
  await player.getByRole("slider", { name: "视频音量大小" }).fill("0.4");
  await page.waitForFunction(() => document.querySelector(".stage video").volume === 0.4);
  await player.getByRole("button", { name: "视频静音", exact: true }).click();
  await page.waitForFunction(() => document.querySelector(".stage video").muted);
  await page.keyboard.press("Escape");

  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await quality.click();
    const menu = player.getByRole("menu", { name: "本机画质" });
    const [box, origin, viewport] = await Promise.all([
      menu.boundingBox(), quality.boundingBox(), player.boundingBox(),
    ]);
    assert.ok(box.y + box.height <= origin.y && box.y >= viewport.y, String(width));
    assert.ok(box.x >= viewport.x && box.x + box.width <= viewport.x + viewport.width, String(width));
    for (const group of [".transport-playback", ".transport-settings"]) {
      const row = await player.locator(group + " .player-button").evaluateAll(buttons =>
        buttons.map(button => button.getBoundingClientRect().toJSON()),
      );
      assert.ok(row.every(b => Math.abs(b.top - row[0].top) < 1 && b.left >= viewport.x &&
        b.right <= viewport.x + viewport.width + 1), `toolbar at ${width}px`);
    }
    assert.equal(await menu.getByRole("menuitemradio", { name: "默认画质" }).getAttribute("aria-checked"), "true");
    const colors = await menu.getByRole("menuitemradio").evaluateAll(items =>
      items.map(item => [getComputedStyle(item).color, getComputedStyle(item).backgroundColor]),
    );
    assert.notEqual(colors[0][0], colors[1][0]);
    assert.equal(colors[0][1], "rgba(0, 0, 0, 0)");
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

  const webMode = player.getByRole("button", { name: "网页全屏" });
  await webMode.click();
  const composer = player.getByRole("textbox", { name: "弹幕内容" });
  await composer.fill("草稿跨模式保留");
  assert.equal(await page.evaluate(() => document.fullscreenElement), null);
  const viewport = await player.boundingBox();
  assert.equal(viewport.width, 1280);
  assert.equal(viewport.height, 800);
  await page.keyboard.press("Escape");
  assert.equal(await sidebar.getByRole("textbox", { name: "弹幕内容" }).inputValue(), "草稿跨模式保留");
  await player.getByRole("button", { name: "全屏", exact: true }).click();
  assert.equal(await composer.inputValue(), "草稿跨模式保留");
  await player.getByRole("button", { name: "发送弹幕" }).click();
  await player.locator(".bullet", { hasText: "草稿跨模式保留" }).waitFor();
  await player.getByRole("button", { name: "退出全屏", exact: true }).click();
  await log.getByText("草稿跨模式保留", { exact: false }).waitFor();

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
  socket.send(JSON.stringify({ type: "access", self: guest }));
  presence([{ ...roster[0], playback: { version: 4, at: Date.now(), rate: 1.25, asset, position: 2, phase: "paused" } }, guest]);
  await player.getByRole("button", { name: /^倍速/, disabled: true }).waitFor();
  assert.ok(await sidebar.getByRole("textbox", { name: "弹幕内容" }).isDisabled());
  const beforeSync = nextCommand.promise;
  await player.getByRole("button", { name: "同步房主进度" }).click();
  await page.waitForFunction(() => Math.abs(document.querySelector(".stage video").currentTime - 2) < 0.1);
  assert.equal(nextCommand.promise, beforeSync, "syncing a guest must not seek the room");
  await pip.click();
  await player.getByRole("button", { name: "画中画", pressed: true }).waitFor();
  const whenGuestPlays = nextCommand.promise;
  await page.evaluate(() => window.mediaActions.play({ action: "play" }));
  const guestCommand = await Promise.race([whenGuestPlays, wait(250, undefined, { ref: false })]);
  assert.equal(guestCommand, undefined, "guest PiP play obeys room permissions");
  await page.getByRole("button", { name: "离开房间" }).click();
  await page.waitForFunction(() => !document.pictureInPictureElement && !window.mediaActions.play);
  console.log("Room layout, roster, chat, volume, host sync, quality, rate, web fullscreen, fullscreen, PiP and permissions passed.");
} finally {
  await browser.close();
}
