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
      "/api/v1/assets": [
        { id: asset, name: "测试视频", transcode: "ready" },
        { id: "next", name: "下一部影片", transcode: "" },
      ],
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
  const more = player.getByRole("button", { name: "更多播放设置" });
  const sheet = player.getByRole("dialog", { name: "播放设置" });
  const pip = sheet.getByRole("button", { name: "画中画", exact: true });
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
  const memberCard = sidebar.locator(".mini-member").filter({ hasText: "小满" });
  await memberCard.getByRole("img", { name: "到房间服务器的延迟 32 毫秒" }).waitFor();
  await memberCard.getByRole("img", { name: "麦克风状态待确认" }).waitFor();
  presence([roster[0], { ...guest, rtt: 420, devices: { mic: true, camera: false, speaker: true } }]);
  await memberCard.getByRole("img", { name: "麦克风已开启" }).waitFor();
  assert.equal(await memberCard.locator(".signal-bars .lit").count(), 1);
  presence([roster[0], { ...guest, rtt: null }]);
  await memberCard.getByRole("img", { name: "网络延迟待测" }).waitFor();
  assert.equal(await memberCard.locator(".signal-bars .lit").count(), 0);
  presence([guest]);
  await sidebar.getByRole("heading", { name: /在线成员/ }).hover();
  assert.equal(await sidebar.locator(".member-portrait").count(), 1);
  await sidebar.getByRole("button", { name: "设置权限：小满" }).waitFor();
  presence(roster);
  const rosterTrigger = sidebar.getByRole("button", { name: /在线成员/ });
  await page.mouse.move(0, 0);
  await rosterTrigger.hover();
  assert.equal(await rosterTrigger.getAttribute("aria-expanded"), "true");
  assert.equal(await sidebar.locator(".member-portrait").count(), roster.length);
  const list = await sidebar.locator("#full-roster").boundingBox();
  const messages = await sidebar.locator(".conversation").boundingBox();
  assert.ok(list.y + list.height <= messages.y, "expanded roster stays above chat");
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
  await more.click();
  await player.getByRole("slider", { name: "视频音量大小" }).fill("0.4");
  await page.waitForFunction(() => document.querySelector(".stage video").volume === 0.4);
  await player.getByRole("button", { name: "视频静音", exact: true }).click();
  await page.waitForFunction(() => document.querySelector(".stage video").muted);
  await page.keyboard.press("Escape");

  presence([...roster, { ...guest, id: "third", name: "南星" }, { ...guest, id: "fourth", name: "五月" }]);
  const previews = sidebar.locator(".mini-member");
  await previews.nth(3).waitFor();
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    const portraits = await previews.evaluateAll(items => items.map(item => {
      const rect = selector => item.querySelector(selector).getBoundingClientRect().toJSON();
      return { avatar: rect(".room-avatar"), latency: rect(".latency"), devices: [...item.querySelectorAll(".device-icons > span")].map(el => el.getBoundingClientRect().toJSON()) };
    }));
    for (const { avatar, latency, devices } of portraits) {
      assert.ok(avatar.width >= 50 && latency.bottom <= avatar.top + 1);
      assert.ok(devices.every(b => b.left < avatar.right && b.right >= avatar.right - 1));
      assert.ok(devices[0].bottom <= devices[1].top && devices[1].bottom <= devices[2].top);
    }
    assert.ok(width !== 320 || portraits[2].latency.top > portraits[0].avatar.bottom, "four portraits wrap on a narrow phone");
    const [first, second] = await page.locator(".source-strip .asset").evaluateAll(items => items.map(el => el.getBoundingClientRect().toJSON()));
    if (width <= 960) {
      assert.ok(second.y >= first.bottom && second.left === first.left && second.width === first.width);
    } else {
      assert.ok(second.x >= first.right && second.top === first.top);
    }
    if (width <= 760) {
      assert.equal(await quality.count(), 0);
      const buttons = await player.locator(".transport .player-button:visible").evaluateAll(items => items.map(el => el.getBoundingClientRect().toJSON()));
      assert.equal(buttons.length, 4);
      assert.ok(buttons.every(b => b.width >= 44 && b.height >= 44 && b.top === buttons[0].top));
      await more.click();
      const dialog = await sheet.boundingBox();
      assert.ok(dialog.width <= width && dialog.height < 800);
      const low = sheet.getByRole("button", { name: /省流/ });
      if (width === 320) {
        await Promise.all([
          page.waitForRequest(r => new URL(r.url()).searchParams.get("quality") === "low"),
          low.click(),
        ]);
        assert.equal(await low.getAttribute("aria-pressed"), "true");
        await sheet.getByRole("button", { name: "默认画质" }).click();
      }
      await sheet.getByRole("button", { name: "关闭", exact: true }).click();
      assert.equal(await more.evaluate(el => el === document.activeElement), true);
      continue;
    }
    await quality.click();
    const menu = player.getByRole("menu", { name: "本机画质" });
    const [box, origin, viewport] = await Promise.all([
      menu.boundingBox(), quality.boundingBox(), player.boundingBox(),
    ]);
    assert.ok(box.y + box.height <= origin.y && box.y >= viewport.y, String(width));
    assert.ok(box.x >= viewport.x && box.x + box.width <= viewport.x + viewport.width, String(width));
    for (const group of [".transport-playback", ".transport-settings"]) {
      const row = await player.locator(group + " .player-button:visible").evaluateAll(buttons =>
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

  await more.click();
  const rateCommand = await expectCommand("rate", () =>
    sheet.getByRole("button", { name: "1.25×" }).click(),
  );
  assert.equal(rateCommand.state.rate, 1.25);
  sendState(1.25, 2);

  const webMode = player.getByRole("button", { name: "网页全屏" });
  await webMode.click();
  const composer = player.getByRole("textbox", { name: "弹幕内容" });
  await more.click();
  await page.keyboard.press("Escape");
  await sheet.waitFor({ state: "hidden" });
  assert.ok(await player.evaluate(el => el.classList.contains("wide")), "Escape dismisses settings first");
  await composer.fill("草稿跨模式保留");
  assert.equal(await page.evaluate(() => document.fullscreenElement), null);
  const viewport = await player.boundingBox();
  assert.equal(viewport.width, 1280);
  assert.equal(viewport.height, 800);
  await page.keyboard.press("Escape");
  assert.equal(await sidebar.getByRole("textbox", { name: "弹幕内容" }).inputValue(), "草稿跨模式保留");
  await player.getByRole("button", { name: "全屏", exact: true }).click();
  await more.click();
  const seek = await expectCommand("seek", () => sheet.getByRole("button", { name: "快进 10 秒" }).click());
  assert.equal(seek.state.position, await player.locator("video").evaluate(video => video.duration));
  await sheet.getByRole("button", { name: "关闭", exact: true }).click();
  assert.equal(await composer.inputValue(), "草稿跨模式保留");
  await player.getByRole("button", { name: "发送弹幕" }).click();
  await player.locator(".bullet", { hasText: "草稿跨模式保留" }).waitFor();
  await player.getByRole("button", { name: "退出全屏", exact: true }).click();
  await log.getByText("草稿跨模式保留", { exact: false }).waitFor();

  await more.click();
  await pip.click();
  await page.waitForFunction(() => document.pictureInPictureElement === document.querySelector(".stage video"));
  assert.ok(await sheet.isHidden());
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
  await page.waitForFunction(() => !document.pictureInPictureElement);
  socket.send(JSON.stringify({ type: "access", self: guest }));
  presence([{ ...roster[0], playback: { version: 4, at: Date.now(), rate: 1.25, asset, position: 2, phase: "paused" } }, guest]);
  await more.click();
  await sheet.getByRole("button", { name: "1.25×", disabled: true }).waitFor();
  assert.ok(await sheet.getByRole("button", { name: "后退 10 秒" }).isDisabled());
  const beforeSync = nextCommand.promise;
  await player.getByRole("button", { name: "同步房主进度" }).click();
  await page.waitForFunction(() => Math.abs(document.querySelector(".stage video").currentTime - 2) < 0.1);
  assert.ok(await sidebar.getByRole("textbox", { name: "弹幕内容" }).isDisabled());
  assert.equal(nextCommand.promise, beforeSync, "syncing a guest must not seek the room");
  await more.click();
  await pip.click();
  await page.waitForFunction(() => !!document.pictureInPictureElement);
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
