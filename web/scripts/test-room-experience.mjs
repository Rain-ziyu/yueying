import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright-core";

const root = process.env.TEST_API_URL || "http://127.0.0.1:8186";
const web = process.env.TEST_WEB_URL || "http://127.0.0.1:5186";
if (!["localhost", "127.0.0.1"].includes(new URL(root).hostname))
  throw Error("Use a disposable local test backend");
async function call(path, m, data, status = 200) {
  const response = await fetch(root + "/api/v1/" + path, {
    method: data ? "POST" : "GET",
    headers: {
      "Content-Type": "application/json",
      ...(m && { Authorization: "Bearer " + m.token }),
    },
    body: JSON.stringify(data),
  });
  const text = await response.text();
  assert.equal(response.status, status, path + " " + text.slice(0, 100));
  if (status === 200) return JSON.parse(text);
}
const artifact = process.env.TEST_SCREENSHOTS;
const movie = await readFile(process.env.TEST_MP4);
const host = await call("rooms", null, { name: "放映员", title: "周末放映室" });
const guest = await call("join", null, { name: "观众", invite: host.invite });
const info = await call("room", guest);
assert.ok(info.self.permissions.upload && info.self.permissions.play);
await call("room/permission", host, {
  id: info.self.id,
  action: "manage",
  allow: true,
});
assert.equal((await call("room", guest)).self.role, "manager");
await call("room/settings", guest, { title: "周末放映室", listed: false });
await call("room/transfer", guest, { id: info.self.id }, 403);
await call("room/settings", host, {
  title: "周末放映室",
  listed: false,
  defaults: { chat: true },
});
const newcomer = await call("join", null, {
  name: "新观众",
  invite: host.invite,
});
assert.deepEqual((await call("room", newcomer)).self.permissions, {
  chat: true,
});
const browser = await chromium.launch({ channel: "chrome" });
try {
  async function room(m, width) {
    const page = await browser.newPage({ viewport: { width, height: 840 } });
    await page.addInitScript(
      (member) => sessionStorage.setItem("member", JSON.stringify(member)),
      m,
    );
    await page.goto(web);
    await page.getByText("已连接", { exact: true }).waitFor();
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    return page;
  }
  const owner = await room(host, 390),
    viewer = await room(guest, 1280);
  const gate = Promise.withResolvers();
  await owner.route("**/chunks/2?**", async (route) => {
    if (route.request().method() === "PUT") await gate.promise;
    await route.continue();
  });
  await owner.getByRole("button", { name: "房间片源", exact: true }).click();
  const bytes = Buffer.alloc(17 * 1024 * 1024);
  movie.copy(bytes);
  await owner
    .locator('input[type=file][accept^="video"]')
    .setInputFiles({ name: "测试.mp4", mimeType: "video/mp4", buffer: bytes });
  await owner.getByRole("button", { name: "关闭", exact: true }).click();
  const expectedPlacement = async (page, mobile) => {
    const controls = page.locator(".watch-actions .legacy-call-tools");
    await controls.waitFor();
    const left = await page
      .locator(mobile ? ".room-shortcuts" : ".watch-actions .chat")
      .boundingBox();
    const right = await controls.boundingBox();
    assert.ok(right.x >= left.x + left.width - 1);
    assert.ok(
      right.y < left.y + left.height && left.y < right.y + right.height,
    );
  };
  await expectedPlacement(owner, true);
  await expectedPlacement(viewer, false);
  await owner.locator(".transfer-strip progress").first().waitFor();
  await viewer
    .getByRole("button", { name: "同步下载到本机" })
    .click({ timeout: 30000 });
  await viewer.waitForFunction(
    () =>
      document.querySelector(".transfer-strip progress")?.value >=
      16 * 1024 * 1024,
    undefined,
    { timeout: 40000 },
  );
  assert.deepEqual(await call("assets", guest), []);
  if (artifact)
    await owner.screenshot({ path: artifact + "/mobile-upload.png" });

  gate.resolve();
  await viewer
    .getByRole("button", { name: "已离线 · 移除" })
    .waitFor({ timeout: 30000 });
  await viewer.reload();
  await viewer.waitForFunction(
    () =>
      document.querySelector("video")?.currentSrc.startsWith("blob:") &&
      document.querySelector("video").readyState >= 2,
  );
  await viewer.locator(".player").hover();
  await viewer.locator(".quality-menu summary").click();
  const menu = await viewer.locator(".quality-options").boundingBox(),
    trigger = await viewer.locator(".quality-menu summary").boundingBox();
  assert.ok(menu.y + menu.height <= trigger.y + 1);
  if (artifact)
    await viewer.screenshot({ path: artifact + "/desktop-quality.png" });
  await viewer.getByRole("button", { name: "自动", exact: true }).click();
  await viewer.locator(".center-toggle").click();
  await viewer.waitForFunction(() => {
    const video = document.querySelector("video");
    return (
      video?.currentSrc.startsWith("blob:") &&
      !video.paused &&
      video.currentTime > 0.4
    );
  });
  await owner.waitForFunction(() => {
    const video = document.querySelector("video");
    return video && !video.paused && video.currentTime > 0.4;
  });
  await viewer.locator("video").click({ position: { x: 24, y: 24 } });
  await owner.waitForFunction(() => document.querySelector("video")?.paused);
  const loaded = await call("assets", guest);
  const outsider = await call("rooms", null, { name: "其他房间" });
  await call("assets/" + loaded[0].id + "/chunks/1", outsider, undefined, 404);
  await viewer.getByRole("button", { name: "已离线 · 移除" }).click();
  await viewer.getByRole("button", { name: "离线到本机" }).click();
  await viewer.getByRole("button", { name: "已离线 · 移除" }).waitFor();
  await viewer.reload();
  await viewer.waitForFunction(() =>
    document.querySelector("video")?.currentSrc.startsWith("blob:"),
  );
  await owner.getByRole("button", { name: "房间管理", exact: true }).click();
  await owner.getByLabel("选择成员").selectOption(info.self.id);
  await owner.getByRole("button", { name: "转让房主", exact: true }).click();
  await owner.getByRole("button", { name: "确认转让" }).click();
  await viewer.getByRole("button", { name: "房间管理", exact: true }).waitFor();
  await owner
    .getByRole("button", { name: "房间管理", exact: true })
    .waitFor({ state: "hidden" });
  assert.equal((await call("room", guest)).self.role, "owner");
  assert.equal((await call("room", host)).self.role, "member");
  await call("room/settings", host, { title: "old owner", listed: false }, 403);
  // Exercise the four-device toolbar without opening physical microphones or cameras.
  const devices = await browser.newPage();
  await devices.addInitScript(
    (m) => sessionStorage.setItem("member", JSON.stringify(m)),
    guest,
  );
  await devices.routeWebSocket("**/api/v1/live", (ws) => {
    const upstream = ws.connectToServer();
    upstream.onMessage((data) => {
      if (JSON.parse(data).type === "voiceAvailable") {
        ws.send(
          JSON.stringify({
            type: "mediaSession",
            identity: "layout",
            ticket: "",
          }),
        );
      } else ws.send(data);
    });
  });
  await devices.goto(web);
  for (const width of [320, 390, 1280]) {
    await devices.setViewportSize({ width, height: 840 });
    const group = devices.locator("#room-call-tools .call-controls");
    await group.waitFor();
    const buttons = await group.locator("button").all();
    assert.equal(buttons.length, 4);
    const left = await devices
      .locator(width < 960 ? ".room-shortcuts" : ".watch-actions .chat")
      .boundingBox();
    const right = await group.boundingBox();
    assert.ok(
      right.x >= left.x + left.width - 1 && right.x + right.width <= width,
    );
    for (const button of buttons) {
      const rect = await button.boundingBox();
      assert.ok(
        rect.width >= 40 && rect.height >= 40 && rect.x + rect.width <= width,
        JSON.stringify({ width, rect }),
      );
    }
  }
  console.log(
    "PASS mobile + desktop room, shared first part before completion, verified offline playback, upward quality menu, manager/defaults/transfer",
  );
} finally {
  await browser.close();
}
