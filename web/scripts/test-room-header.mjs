// Exercise the restored-room screen while the live connection is still pending.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const browser = await chromium.launch(
  process.env.CHROME_BIN
    ? { executablePath: process.env.CHROME_BIN }
    : { channel: "chrome" },
);
const title = "周末一起看电影".repeat(6);
const profile = {
  id: "demo",
  name: "名字很长的观影伙伴".repeat(3),
  token: "test",
};
try {
  for (const signedIn of [false, true]) {
    const page = await browser.newPage({
      isMobile: true,
      hasTouch: true,
      colorScheme: "light",
      viewport: { width: 360, height: 800 },
    });
    await page.route("**/api/v1/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      const responses = {
        "/api/v1/room": {
          title,
          listed: false,
          self: { id: "owner", role: "owner", permissions: {} },
        },
        "/api/v1/account/me": profile,
        "/api/v1/account/guests": [
          { title, invite: "0123456789abcdef", creator: "房主" },
        ],
        "/api/v1/rooms": { rooms: [], more: false },
      };
      return route.fulfill({ json: responses[path] ?? [] });
    });
    const disconnected = Promise.withResolvers();
    const live = Promise.withResolvers();
    await page.routeWebSocket("**/api/v1/live", (socket) => {
      live.resolve(socket);
      socket.onClose(disconnected.resolve);
    });
    await page.addInitScript(
      ({ signedIn, profile, api }) => {
        localStorage.setItem("theme", signedIn ? "letter" : "phase");
        if (signedIn)
          localStorage.setItem(
            "yueying-account:" + api,
            JSON.stringify(profile),
          );
        sessionStorage.setItem(
          "member",
          JSON.stringify({
            token: "room-test",
            name: "房主",
            invite: "0123456789abcdef",
            room: "test",
          }),
        );
      },
      {
        signedIn,
        profile,
        api: process.env.TEST_API_URL || "http://localhost:8080",
      },
    );
    await page.goto(process.env.TEST_WEB_URL || "http://localhost:5173");
    await page.getByRole("heading", { name: title }).waitFor();
    const header = page.getByRole("banner");
    const palette = () =>
      page
        .locator(".app-shell")
        .first()
        .evaluate((el) => {
          const css = getComputedStyle(el);
          return [
            css.colorScheme,
            css.backgroundColor,
            css.color,
            css.getPropertyValue("--accent"),
          ];
        });
    const initial = await palette();
    assert.equal(initial[0], "light");
    await header.getByRole("button", { name: "切换夜间模式" }).click();
    await page.locator(".cinema-room.dark").waitFor();
    const night = await palette();
    assert.equal(night[0], "dark");
    assert.notEqual(night[1], initial[1]);
    const visibleControls = page.locator("#room-call-tools .call-toggle:visible");
    const enabledControls = page.locator("#room-call-tools .call-toggle:enabled");
    assert.equal(await visibleControls.count(), 4);
    assert.equal(await enabledControls.count(), 0);
    const toolbarPositions = () => visibleControls.evaluateAll(buttons =>
      buttons.map(button => button.getBoundingClientRect().x));
    const initialPositions = await toolbarPositions();
    const socket = await live.promise;
    socket.send(JSON.stringify({
      type: "state", now: Date.now(),
      state: { version: 1, asset: "", playing: false, position: 0, rate: 1, at: Date.now() }
    }));
    await page.getByText("已连接", {exact: true}).waitFor();
    await page.getByRole("button", {name: "开启麦克风（等待通话连接）"}).waitFor();
    assert.equal(await visibleControls.count(), 4);
    assert.equal(await enabledControls.count(), 0);
    socket.send(JSON.stringify({type: "voiceAvailable"}));
    await enabledControls.first().waitFor();
    assert.equal(await visibleControls.count(), 4);
    assert.equal(await enabledControls.count(), 2);
    assert.deepEqual(await toolbarPositions(), initialPositions);
    for (const toggle of await visibleControls.all()) {
      const icon = await toggle.locator(":scope > svg").boundingBox();
      const target = await toggle.boundingBox();
      assert.ok(icon.width <= 18 && target.width >= 44 && target.height >= 44);
    }
    const account = header.getByRole("button", {
      name: signedIn ? profile.name : "账号登录",
    });
    const home = header.getByRole("button", { name: "月映，返回首页" });
    const leave = header.getByRole("button", { name: "离开房间" });
    for (const width of [320, 360, 390, 430, 680, 768, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      const [roomTitle, hostInfo, player] = await Promise.all(
        [".screen-heading h1", ".host-identity", ".player"].map(selector => page.locator(selector).boundingBox()),
      );
      assert.ok(roomTitle.y + roomTitle.height <= player.y &&
        (roomTitle.x >= hostInfo.x + hostInfo.width || roomTitle.y + roomTitle.height <= hostInfo.y),
        `long room title overlaps host or picture at ${width}px`);
      for (const scale of [1, 1.5, 2]) {
        await page.evaluate(
          (scale) =>
            (document.documentElement.style.fontSize = 15 * scale + "px"),
          scale,
        );
        const bounds = await header.evaluate((header) => {
          const textBoxes = [
            ".brand strong",
            ".account-trigger span:last-child",
            ".exit span",
          ].map((selector) => {
            const el = header.querySelector(selector);
            const node = [...el.childNodes].find(
              (n) => n.nodeType === Node.TEXT_NODE && n.textContent.trim(),
            );
            const range = document.createRange();
            range.selectNodeContents(node);
            return [...range.getClientRects()].filter((rect) => rect.width);
          });
          const controls = [
            ".brand",
            ".theme-toggle",
            ".account-trigger",
            ".exit",
          ].map((s) => header.querySelector(s).getBoundingClientRect());
          const overlaps = controls.some((a, i) =>
            controls
              .slice(i + 1)
              .some(
                (b) =>
                  a.left < b.right &&
                  b.left < a.right &&
                  a.top < b.bottom &&
                  b.top < a.bottom,
              ),
          );
          return {
            lines: textBoxes.map(
              (rects) => new Set(rects.map((r) => Math.round(r.y))).size,
            ),
            inView: controls.every(
              (b) => b.x >= 0 && b.right <= innerWidth && b.width > 0,
            ),
            singleRow: controls.every(
              (b) => b.top < controls[0].bottom && b.bottom > controls[0].top,
            ),
            overlaps,
            pageWidth: document.documentElement.scrollWidth,
          };
        });
        const state = JSON.stringify({ signedIn, width, scale, bounds });
        assert.ok(
          bounds.lines.every((count) => count <= 1) && bounds.lines[1] === 1,
          state,
        );
        assert.ok(
          bounds.inView && !bounds.overlaps && bounds.pageWidth <= width,
          state,
        );
        assert.ok(bounds.singleRow, state);
      }
    }
    await page.setViewportSize({ width: 320, height: 800 });
    await account.click();
    const panel = page.getByRole("region", { name: "账号", exact: true });
    const rect = await panel.boundingBox();
    const bar = await header.boundingBox();
    assert.ok(
      rect.x >= 0 &&
        rect.x + rect.width <= 320 &&
        rect.y >= bar.y + bar.height - 1,
    );
    await account.click();
    await page.getByRole("button", { name: "邀请朋友" }).click();
    await page.getByRole("dialog", { name: "邀请朋友" }).waitFor();
    await page.getByRole("button", { name: "关闭", exact: true }).click();
    if (signedIn) {
      await leave.click();
    } else {
      await home.locator(".brand-mark").tap();
    }
    const closeTimeout = setTimeout(
      () => disconnected.reject(new Error("Room socket stayed open")),
      5000,
    );
    try {
      await disconnected.promise;
    } finally {
      clearTimeout(closeTimeout);
    }
    await page.getByRole("navigation", { name: "主导航" }).waitFor();
    await page.getByRole("button", { name: "加入房间", exact: true }).waitFor();
    assert.equal(new URL(page.url()).searchParams.has("room"), false);
    assert.equal(
      await page.evaluate(() => sessionStorage.getItem("member")),
      null,
    );
    assert.deepEqual(await palette(), night);
    await page.getByRole("button", { name: "切换日间模式" }).click();
    await page.getByRole("button", { name: "切换夜间模式" }).waitFor();
    assert.deepEqual(await palette(), initial);
    if (!signedIn) {
      await page
        .getByRole("button", { name: new RegExp(title) })
        .first()
        .click();
      await page.locator(".cinema-room").waitFor();
      assert.deepEqual(await palette(), initial);
    }
    await page.close();
  }
  console.log(
    "PASS room header layout, scaled text, profile, invitation, home navigation and exit",
  );
} finally {
  await browser.close();
}
