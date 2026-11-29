// Run against a disposable Yueying room service, a real LiveKit SFU and a
// matching frontend. Chrome supplies synthetic mic/camera input on every page.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const site = process.env.TEST_WEB_URL || "http://localhost:5173";
const api = process.env.TEST_API_URL || "http://localhost:8080";
async function request(path, token, body) {
  const response = await fetch(api + "/api/v1/" + path, {
    method: body ? "POST" : "GET",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    body: JSON.stringify(body),
  });
  assert.ok(response.ok, path + " returned " + response.status);
  return response.json();
}

const browser = await chromium.launch({
  channel: "chrome",
  args: [
    "--use-fake-device-for-media-stream",
    "--use-fake-ui-for-media-stream",
    "--autoplay-policy=no-user-gesture-required",
  ],
});
async function join(member) {
  const page = await browser.newPage();
  await page.addInitScript(
    ({ member, api }) => {
      localStorage.setItem("api-origin", api);
      sessionStorage.setItem("member", JSON.stringify(member));
      const capture = navigator.mediaDevices.getUserMedia.bind(
        navigator.mediaDevices,
      );
      window.testDevices = [];
      navigator.mediaDevices.getUserMedia = async (options) => {
        const stream = await capture(options);
        window.testDevices.push(...stream.getTracks());
        return stream;
      };
    },
    { member, api },
  );
  await page.goto(site);
  return page;
}
const button = (page, name) => page.getByRole("button", { name, exact: true });
const hearing = (page, number) =>
  page.waitForFunction(
    (count) =>
      Array.from(document.querySelectorAll(".call-tracks audio")).filter(
        (el) => el.currentTime > 0.2,
      ).length === count,
    number,
  );
const watching = (page) =>
  page.waitForFunction(
    () => document.querySelector(".camera-tile video")?.videoWidth > 0,
  );
const released = (page, kind) =>
  page.waitForFunction(
    (k) =>
      window.testDevices
        .filter((track) => track.kind === k)
        .every((track) => track.readyState === "ended"),
    kind,
  );
try {
  const owner = await request("rooms", null, { name: "RTC 房主" });
  const guest = await request("join", null, {
    invite: owner.invite,
    name: "RTC 发言人",
  });
  const listener = await request("join", null, {
    invite: owner.invite,
    name: "RTC 听众",
  });
  const { self } = await request("room", guest.token);
  const grant = (action, allow) =>
    request("room/permission", owner.token, { id: self.id, action, allow });
  const [host, sender, audience] = await Promise.all(
    [owner, guest, listener].map(join),
  );
  await hearing(sender, 1);
  assert.equal(await sender.evaluate(() => window.testDevices.length), 0);
  await grant("chat", true);
  await hearing(host, 1);
  await hearing(audience, 2);
  await grant("camera", true);
  assert.equal(
    await sender.evaluate(() =>
      window.testDevices.some((t) => t.kind === "video"),
    ),
    false,
  );
  await button(sender, "开启摄像头").click();
  await watching(host);
  await watching(audience);
  await button(host, "暂停接收画面").click();
  await host.waitForFunction(() => !document.querySelector(".camera-tile"));
  await hearing(host, 1);
  await button(host, "接收成员画面").click();
  await watching(host);
  await button(audience, "关闭语音扬声器").click();
  await audience.waitForFunction(
    () => !document.querySelector(".call-tracks audio"),
  );
  await button(audience, "开启语音扬声器").click();
  await hearing(audience, 2);
  await button(host, "关闭麦克风").click();
  await released(host, "audio");
  await button(host, "开启麦克风").click();
  await hearing(audience, 2);
  await grant("camera", false);
  await released(sender, "video");
  await host.waitForFunction(() => !document.querySelector(".camera-tile"));
  await grant("chat", false);
  await released(sender, "audio");
  await button(host, "离开房间").click();
  await released(host, "audio");
  console.log(
    "PASS: three-party audio/video, subscriptions, permissions and device release",
  );
} finally {
  await browser.close();
}
