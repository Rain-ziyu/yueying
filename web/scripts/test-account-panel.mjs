// Hold provider discovery across open/close and retry to catch footer layout shifts.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const browser = await chromium.launch(
  process.env.CHROME_BIN
    ? { executablePath: process.env.CHROME_BIN }
    : { channel: "chrome" },
);
const providers = ["支付宝", "华为账号", "微信", "QQ"].map((name, i) => ({
  id: ["alipay", "huawei", "wechat", "qq"][i],
  name,
  enabled: true,
}));
try {
  for (const [width, colorScheme] of [
    [375, "dark"],
    [1200, "light"],
  ]) {
    const page = await browser.newPage({
      viewport: { width, height: 820 },
      colorScheme,
    });
    let pending = Promise.withResolvers();
    let requests = 0;
    await page.route("**/api/v1/account/providers?include=email", (route) => {
      requests++;
      pending.resolve(route);
    });
    await page.route("**/api/v1/rooms?*", (route) =>
      route.fulfill({ json: { rooms: [], more: false } }),
    );
    await page.goto(process.env.TEST_WEB_URL || "http://localhost:5173");
    const login = page.getByRole("button", { name: "账号登录" });
    const panel = page.getByRole("region", { name: "账号", exact: true });
    const box = () => panel.boundingBox();
    const first = await pending.promise;
    assert.equal(requests, 1);
    await login.click();
    const initial = await box();
    assert.ok(initial.x >= 0 && initial.x + initial.width <= width);
    assert.equal(
      await login.evaluate((e) => getComputedStyle(e).backgroundColor),
      "rgba(0, 0, 0, 0)",
    );
    await page.keyboard.press("Escape");
    await login.click();
    assert.equal(requests, 1);
    await first.fulfill({ status: 503, body: "暂时无法连接" });
    const retry = page.getByRole("button", { name: "重试", exact: true });
    await retry.waitFor();
    assert.deepEqual(await box(), initial);
    pending = Promise.withResolvers();
    await retry.click();
    const second = await pending.promise;
    await second.fulfill({ json: providers });
    for (const { name } of providers) {
      const button = panel.getByRole("button", { name, exact: true });
      const img = button.locator("img");
      await img.evaluate((e) => e.decode());
      for (const el of [button, img])
        assert.equal(
          await el.evaluate((e) => getComputedStyle(e).backgroundColor),
          "rgba(0, 0, 0, 0)",
        );
      assert.equal(
        await button.evaluate((e) => getComputedStyle(e).borderTopWidth),
        "0px",
      );
      const rect = await button.boundingBox();
      assert.ok(rect.width >= 44 && rect.height >= 44);
    }
    assert.deepEqual(await box(), initial);
    await page.keyboard.press("Escape");
    await login.click();
    assert.equal(requests, 2);
    await page.close();
  }
  console.log(
    "PASS transparent login controls, early provider discovery, stable footer and retry",
  );
} finally {
  await browser.close();
}
