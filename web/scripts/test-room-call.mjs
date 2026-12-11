// Run against a disposable Yueying room service, a real LiveKit SFU and a
// matching frontend. Chrome supplies synthetic mic/camera input on every page.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const site = process.env.TEST_WEB_URL || "http://localhost:5173";
const api = process.env.TEST_API_URL || "http://localhost:8080";
const forceRelay = process.env.TEST_FORCE_RELAY === "1";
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
  ...(process.env.CHROME_BIN
    ? { executablePath: process.env.CHROME_BIN }
    : { channel: "chrome" }),
  args: [
    "--use-fake-device-for-media-stream",
    "--use-fake-ui-for-media-stream",
    "--autoplay-policy=no-user-gesture-required",
  ],
});
async function join(member) {
  const page = await browser.newPage();
  await page.addInitScript(
    ({ member, api, forceRelay }) => {
      localStorage.setItem("api-origin", api);
      sessionStorage.setItem("member", JSON.stringify(member));
      if (forceRelay) {
        const Peer = window.RTCPeerConnection;
        window.testConnections = [];
        window.RTCPeerConnection = class extends Peer {
          constructor(config) {
            super({ ...config, iceTransportPolicy: "relay" });
            window.testConnections.push(this);
          }
          setConfiguration(config) {
            super.setConfiguration({ ...config, iceTransportPolicy: "relay" });
          }
        };
      }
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
    { member, api, forceRelay },
  );
  await page.goto(site);
  return page;
}
const button = (page, name) => page.getByRole("button", { name, exact: true });
// 名单行现在用 data-* 暴露设备状态，不再堆三个图标
const memberFlag = async (page, member, key, value) => {
  await page.waitForFunction(
    ([name, k, v]) => {
      const row = [...document.querySelectorAll(".person")].find((el) =>
        el.textContent?.includes(name),
      );
      return row?.dataset?.[k] === v;
    },
    [member, key, String(value)],
  );
};
async function checkIcon(page, label, icon, pressed) {
  const toggle = button(page, label);
  await toggle.locator("svg.lucide-" + icon).waitFor();
  assert.equal(await toggle.getAttribute("aria-pressed"), String(pressed));
  assert.equal(await toggle.innerText(), "");
}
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
  await memberFlag(audience, "RTC 房主", "mic", true);
  await memberFlag(audience, "RTC 发言人", "mic", false);
  await checkIcon(host, "关闭麦克风", "mic", true);
  await checkIcon(sender, "已禁言", "mic-off", false);
  assert.ok(await button(sender, "已禁言").isDisabled());
  await checkIcon(host, "开启摄像头", "video-off", false);
  await checkIcon(host, "关闭语音扬声器", "volume-2", true);
  await checkIcon(host, "暂停接收画面", "monitor-play", true);
  await audience.setViewportSize({ width: 320, height: 740 });
  const bounds = await audience
    .locator(".call-controls .call-toggle")
    .evaluateAll((els) =>
      els.map((el) => {
        const { y, right, width, height } = el.getBoundingClientRect();
        return { y, right, width, height };
      }),
    );
  assert.equal(bounds.length, 4);
  assert.ok(
    bounds.every(
      (b) =>
        b.y === bounds[0].y &&
        b.right <= 320 &&
        b.width >= 44 &&
        b.height >= 44,
    ),
  );
  assert.equal(await sender.evaluate(() => window.testDevices.length), 0);
  await grant("chat", true);
  await hearing(host, 1);
  await memberFlag(host, "RTC 发言人", "mic", true);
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
  await memberFlag(host, "RTC 发言人", "camera", true);
  await checkIcon(sender, "关闭摄像头", "video", true);
  await watching(audience);
  if (forceRelay) {
    for (const page of [host, sender, audience]) {
      const routes = await page.evaluate(async () => {
        const routes = [];
        for (const pc of window.testConnections) {
          const report = await pc.getStats();
          for (const transport of report.values()) {
            if (
              transport.type !== "transport" ||
              !transport.selectedCandidatePairId
            )
              continue;
            const pair = report.get(transport.selectedCandidatePairId);
            const local = report.get(pair.localCandidateId);
            routes.push({
              type: local.candidateType,
              protocol: local.relayProtocol,
              bytes: pair.bytesReceived + pair.bytesSent,
            });
          }
        }
        return routes;
      });
      assert.ok(
        routes.length && routes.every((r) => r.type === "relay" && r.bytes > 0),
        JSON.stringify(routes),
      );
      console.log("Selected TURN routes", routes);
    }
  }
  await button(host, "暂停接收画面").click();
  await checkIcon(host, "接收成员画面", "monitor-off", false);
  await host.waitForFunction(() => !document.querySelector(".camera-tile"));
  await hearing(host, 1);
  await button(host, "接收成员画面").click();
  await watching(host);
  await button(audience, "关闭语音扬声器").click();
  await memberFlag(host, "RTC 听众", "speaker", false);
  await audience.waitForFunction(
    () => !document.querySelector(".call-tracks audio"),
  );
  await checkIcon(audience, "开启语音扬声器", "volume-x", false);
  await button(audience, "开启语音扬声器").click();
  await memberFlag(host, "RTC 听众", "speaker", true);
  await hearing(audience, 2);
  await button(host, "关闭麦克风").click();
  await released(host, "audio");
  await checkIcon(host, "开启麦克风", "mic-off", false);
  await button(host, "开启麦克风").click();
  await hearing(audience, 2);
  const { self: third } = await request("room", listener.token);
  for (const action of ["chat", "camera"]) {
    await request("room/permission", owner.token, {
      id: third.id,
      action,
      allow: true,
    });
  }
  await Promise.all(
    [host, audience].map((p) => button(p, "开启摄像头").click()),
  );
  for (const page of [host, sender, audience]) {
    await hearing(page, 2);
    await page.waitForFunction(() => {
      const remoteTiles = Array.from(
        document.querySelectorAll(".camera-tile"),
      ).filter((tile) => !tile.textContent.includes(" · 我"));
      return (
        remoteTiles.length === 2 &&
        remoteTiles.every(
          (tile) =>
            tile.querySelector("video")?.getVideoPlaybackQuality()
              .totalVideoFrames > 0,
        )
      );
    });
  }
  await Promise.all(
    [host, audience].map((p) => button(p, "关闭摄像头").click()),
  );
  await grant("camera", false);
  await released(sender, "video");
  await memberFlag(host, "RTC 发言人", "camera", false);
  await host.waitForFunction(() => !document.querySelector(".camera-tile"));
  await grant("chat", false);
  await released(sender, "audio");
  await memberFlag(host, "RTC 发言人", "mic", false);
  await button(host, "离开房间").click();
  await released(host, "audio");
  console.log(
    "PASS: three-party audio/video, subscriptions, permissions and device release",
  );
} finally {
  await browser.close();
}
