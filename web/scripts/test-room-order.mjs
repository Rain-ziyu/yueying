// Exercise personal ordering without creating or moving any real rooms.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const browser = await chromium.launch(
  process.env.CHROME_BIN
    ? { executablePath: process.env.CHROME_BIN }
    : { channel: "chrome" },
);
const rooms = ["北岸", "星期五", "海边", "夜航"].map((title, i) => ({
  invite: i.toString(16).padStart(16, "0"),
  title,
  name: "观众",
  owner: false,
}));
const account = { id: "order-test", token: "mock", name: "观众" };
try {
  const page = await browser.newPage();
  await page.route("**/api/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    const data = {
      "/api/v1/account/login": account,
      "/api/v1/account/me": account,
      "/api/v1/account/rooms": rooms,
      "/api/v1/rooms": { rooms, more: false },
    };
    return route.fulfill({ json: data[path] ?? [] });
  });
  await page.goto(process.env.TEST_WEB_URL || "http://localhost:5173");
  const button = (name) => page.getByRole("button", { name, exact: true });
  await button("账号登录").click();
  await page.getByRole("textbox", { name: "账号", exact: true }).fill("viewer");
  await page.locator("#yueying-password").fill("sample-password");
  await button("登录").click();
  await page.getByRole("heading", { name: "个人资料" }).waitFor();
  await button("关闭账号面板").click();
  const nav = page.getByRole("navigation", { name: "主导航" });
  await nav.getByRole("button", { name: "我的房间" }).click();
  const tiles = page.locator(".room-tile");
  await tiles.nth(3).waitFor();
  const card = tiles.first().locator(".card");
  await card.hover({ position: { x: 12, y: 15 } });
  const light = () =>
    card.evaluate((el) => getComputedStyle(el, "::before").backgroundImage);
  const left = await light();
  await card.hover({ position: { x: 105, y: 32 } });
  assert.notEqual(await light(), left);

  await card.dragTo(tiles.nth(1), {
    targetPosition: { x: (await tiles.nth(1).boundingBox()).width - 20, y: 35 },
  });
  await tiles.first().getByText("星期五", { exact: true }).waitFor();
  await tiles.nth(1).locator(".sort-grip").press("ArrowRight");
  assert.deepEqual(await tiles.locator("strong").allTextContents(), [
    "星期五",
    "海边",
    "北岸",
    "夜航",
  ]);
  await page.reload();
  await tiles.nth(1).waitFor();
  assert.deepEqual(await tiles.locator("strong").allTextContents(), [
    "星期五",
    "海边",
  ]);
  await nav.getByRole("button", { name: "公开房间" }).click();
  await page.getByRole("textbox", { name: "搜索公开房间" }).waitFor();
  assert.equal(await page.locator(".sort-grip").count(), 0);
  console.log("PASS room order, persistence, keyboard and pointer highlight");
} finally {
  await browser.close();
}
