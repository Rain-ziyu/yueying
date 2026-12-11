// Run against a local frontend. Hold list requests until after the user navigates.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

// Screenshot bytes differ by ±1 due to rasterisation, so compare with a
// tolerance instead of byte equality: <=2 means "the same backdrop".
async function pixelDelta(page, a, b) {
  return page.evaluate(async ([x, y]) => {
    const load = (b64) => new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = "data:image/png;base64," + b64;
    });
    const [ia, ib] = await Promise.all([load(x), load(y)]);
    if (ia.width !== ib.width || ia.height !== ib.height) return { same: false, max: 255 };
    const canvas = document.createElement("canvas");
    canvas.width = ia.width;
    canvas.height = ia.height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(ia, 0, 0);
    const da = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(ib, 0, 0);
    const db = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let max = 0;
    for (let i = 0; i < da.length; i += 4) {
      for (let k = 0; k < 3; k++) max = Math.max(max, Math.abs(da[i + k] - db[i + k]));
      if (max > 8) break;
    }
    return { same: true, max };
  }, [a.toString("base64"), b.toString("base64")]);
}
const sameBackdrop = async (page, a, b) => {
  const r = await pixelDelta(page, a, b);
  return r.same && r.max <= 2;
};
const backdropChanged = async (page, a, b) => (await pixelDelta(page, a, b)).max > 8;

const browser = await chromium.launch(
  process.env.CHROME_BIN
    ? { executablePath: process.env.CHROME_BIN }
    : { channel: "chrome" },
);

try {
  const page = await browser.newPage();
  await page.addInitScript(() => {
    const fetch = window.fetch.bind(window);
    window.pendingLists = [];
    window.fetch = (url, init) => {
      const path = new URL(url, location.href).pathname;
      if (path !== "/api/v1/rooms" || init?.method !== "GET")
        return fetch(url, init);
      // Resolve even after abort to exercise late responses and stale errors.
      return new Promise((resolve) =>
        window.pendingLists.push({
          signal: init.signal,
          finish: (body, status = 200) =>
            resolve(Response.json(body, { status })),
        }),
      );
    };
  });
  await page.goto(process.env.TEST_WEB_URL || "http://localhost:5173");
  const nav = page.getByRole("navigation", { name: "主导航" });
  const tab = (name) => nav.getByRole("button", { name, exact: true });
  const room = {
    title: "当前列表",
    invite: "1234567890abcdef",
    creator: "测试",
  };

  await page.getByText("正在获取房间…", { exact: true }).waitFor();
  await page.waitForFunction(() => pendingLists.length === 1);
  await tab("我的房间").click();
  assert.ok(await page.evaluate(() => pendingLists[0].signal.aborted));
  const publicTab = page.getByRole("button", { name: "公开房间", exact: true });
  await publicTab.click();
  await page.getByText("正在获取房间…").waitFor();
  await page.waitForFunction(() => pendingLists.length === 2);
  await tab("观影大厅").click();
  await page.waitForFunction(() => pendingLists.length === 3);
  await page.getByRole("button", { name: "创建房间" }).click();
  await page.getByLabel("房间名称", { exact: true }).waitFor();
  await page.getByRole("button", { name: "关闭", exact: true }).click();
  await tab("我的房间").click();
  await publicTab.click();
  await page.waitForFunction(() => pendingLists.length === 4);
  await page.evaluate(
    (room) => pendingLists[3].finish({ rooms: [room], more: true }),
    room,
  );
  await page.getByRole("button", { name: "加载更多" }).click();
  await page.waitForFunction(() => pendingLists.length === 5);
  await page.evaluate(() => pendingLists[0].finish({ rooms: [], more: false }));
  assert.ok(await page.getByRole("button", { name: "加载更多" }).isDisabled());
  await tab("我的房间").click();
  await page.evaluate(() => pendingLists[4].finish("过期的分页请求", 503));
  assert.equal(
    await page.getByText("过期的分页请求", { exact: false }).count(),
    0,
  );
  await tab("观影大厅").click();
  for (const width of [320, 360, 390, 430]) {
    await page.setViewportSize({ width, height: 800 });
    const brand = await page
      .getByRole("button", { name: "月映，返回观影大厅" })
      .boundingBox();
    const navigation = await nav.boundingBox();
    assert.ok(
      navigation.y >= brand.y + brand.height,
      `navigation at ${width}px`,
    );
    const join = await page
      .getByRole("button", { name: "加入房间", exact: true })
      .boundingBox();
    const create = await page
      .getByRole("button", { name: "创建房间", exact: true })
      .boundingBox();
    assert.equal(join.y, create.y);
    assert.equal(join.height, create.height);
    assert.ok(join.height >= 44 && create.x >= join.x + join.width);
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth),
      width,
    );
  }
  const brand = page.getByRole("button", { name: "月映，返回观影大厅" });
  const background = () =>
    brand.evaluate((el) => getComputedStyle(el).backgroundColor);
  const moons = () =>
    brand
      .locator(".brand-mark")
      .evaluate((el) =>
        ["::before", "::after"].map(
          (part) => getComputedStyle(el, part).transform,
        ),
      );
  await page.mouse.move(0, 0);
  const resting = await moons();
  const original = await background();
  await brand.hover();
  await brand.evaluate(async (el) => {
    await Promise.all(
      el.getAnimations({ subtree: true }).map((a) => a.finished),
    );
  });
  assert.equal(await background(), original);
  const hovered = await moons();
  assert.ok(hovered.every((transform, i) => transform !== resting[i]));
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.deepEqual(await moons(), resting);

  await page.emulateMedia({ reducedMotion: "no-preference" });
  const toggle = page.getByRole("button", { name: /切换(日间|夜间)模式/ });
  const { x, y, width, height } = await toggle.boundingBox();
  // Observe the actual pseudo-element animation, even if the test is scheduled
  // after it has finished.
  await page.evaluate(() => {
    function onStart(event) {
      if (event.animationName !== "theme-circle") return;
      document.removeEventListener("animationstart", onStart);
      window.themeWave = getComputedStyle(document.documentElement)
        .getPropertyValue("--theme-reveal-from")
        .trim();
    }
    document.addEventListener("animationstart", onStart);
  });
  await toggle.click();
  await page.waitForFunction(() => window.themeWave, undefined, {
    timeout: 5000,
  });
  assert.equal(
    await page.evaluate(() => window.themeWave),
    `circle(0px at ${x + width / 2}px ${y + height / 2}px)`,
  );
  await page.waitForFunction(
    () => !document.documentElement.classList.contains("theme-reveal"),
  );
  // Hide only the foreground when sampling the actual painted background.
  // Its layout and the page scrollbar must still respond to the tab content.
  const scene = page.locator(".lobby-scene");
  const capture = () =>
    scene.screenshot({
      style:
        ".lobby-view > :not(.lobby-scene) { visibility: hidden !important; }",
    });
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const width of [375, 1360]) {
    await page.setViewportSize({ width, height: 800 });
    let previous;
    for (let i = 0; i < 2; i++) {
      await tab("观影大厅").click();
      await toggle.click();
      const home = await capture();
      if (previous)
        assert.ok(await backdropChanged(page, home, previous), "day and night artwork differ");
      previous = home;
      await tab("我的房间").click();
      assert.ok(
        await sameBackdrop(page, home, await capture()),
        "my rooms shifted the backdrop at " + width,
      );
      const count = await page.evaluate(() => pendingLists.length);
      await tab("公开房间").click();
      await page.waitForFunction((count) => pendingLists.length > count, count);
      await page.evaluate(
        (room) =>
          pendingLists.at(-1).finish({
            rooms: Array.from({ length: 60 }, (_, index) => ({
              ...room,
              invite: String(index).padStart(16, "0"),
            })),
            more: false,
          }),
        room,
      );
      await page.locator(".shelf .card").nth(59).waitFor();
      assert.ok(
        await sameBackdrop(page, home, await capture()),
        "public rooms shifted the backdrop at " + width,
      );
    }
  }
  console.log(
    "PASS: list loading and pagination allow navigation and ignore stale responses; mobile header and room actions fit",
  );
} finally {
  await browser.close();
}
