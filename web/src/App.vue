<script setup lang="ts">
import { computed, nextTick, ref, watch, onMounted, onBeforeUnmount } from "vue";
import {
  Link as LinkIcon,
  Check,
  Copy,
  Film,
  FolderOpen,
  LogOut,
  Ellipsis,
  Maximize,
  MessageSquare,
  MessageSquareOff,
  AppWindow,
  Radio,
  Minimize,
  Pause,
  PictureInPicture2,
  Play,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Upload as UploadIcon,
} from "@lucide/vue";
import { api, endpoint, constrainedNetwork, upload, type Member, type UploadPhase } from "./api";
import { useRoomVoice } from "./voice";
import CallToggle from "./CallToggle.vue";
import RoomCall from "./RoomCall.vue";
import AccountMenu from "./AccountMenu.vue";
import { session, accountApi, accountJoin } from "./account";
import { forget } from "./rooms";
import Lobby from "./Lobby.vue";
import { useAppearance } from "./appearance";
import ThemeToggle from "./ThemeToggle.vue";
import DialogPanel from "./DialogPanel.vue";
import RoomManagement from "./RoomManagement.vue";
import PlayerOptions from "./PlayerOptions.vue";
import PlayerVolume from "./PlayerVolume.vue";
import RoomAvatar from "./RoomAvatar.vue";
import RoomAudience from "./RoomAudience.vue";
import DanmakuInput from "./DanmakuInput.vue";
import {
  roomInfo,
  remember,
  type RoomInfo,
  type RoomMessage,
  type Participant,
  type CallDevices,
  type Ability,
} from "./rooms";
type State = {
  asset: string;
  position: number;
  rate: number;
  playing: boolean;
  version: number;
  at: number;
};
type PictureInPictureVideo = HTMLVideoElement & {
  webkitPresentationMode?: "inline" | "fullscreen" | "picture-in-picture";
  webkitSupportsPresentationMode?: (mode: "picture-in-picture") => boolean;
  webkitSetPresentationMode?: (mode: "inline" | "picture-in-picture") => void;
};
const { shell, dark, theme, appearance } = useAppearance();
const panel=ref<"invite"|null>(null);
const member = ref<Member | null>(null);
const info = ref<RoomInfo>();
const manage = ref(false),
  focusMember = ref("");
const can = (ability: Ability) =>
  !!info.value &&
  (info.value.self.role !== "member" || !!info.value.self.permissions[ability]);
const voiceAvailable = ref(false);
const mediaMode = ref(false), mediaTicket = ref(""), mediaIdentity = ref("");
const rtcDevices = ref<CallDevices | null>(null);
function mediaReady() {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "mediaReady" }));
}
const { mic, speaker, needsGesture, hint, pending, toggleMic, toggleSpeaker, resumeAudio, receive, disconnectVoice, resetVoice } =
  useRoomVoice((frame) => {
    if (socket?.readyState === WebSocket.OPEN && socket.bufferedAmount < 8192)
      socket.send(JSON.stringify({ type: "voice", text: frame }));
  }, computed(() => voiceAvailable.value && can("chat")));
const copyNotice = ref(""),
  manualCopy = ref(""),
  copyFailure = ref(false);
let copyTimer = 0,
  copyRequest = 0;
const assets = ref<
    { id: string; name: string; lowStatus?: string; transcode: string; detail: string }[]
  >([]),
  video = ref<PictureInPictureVideo>(),
  stage = ref<HTMLElement>(),
  msg = ref(""),
  text = ref(""),
  status = ref(""),
  connected = ref(false),
  position = ref(0),
  duration = ref(0),
  wide = ref(false);
type Transfer = {
  name: string;
  size: number;
  sent: number;
  bytesPerSecond?: number;
  phase: UploadPhase | "已暂停" | "上传完成" | "上传失败";
  error?: string;
};
const transfer = ref<Transfer | null>(null);
const busy = ref(false);
const prepareLow = ref(false);
const lowLabels: Record<string, string> = {
  queued: "省流版排队中",
  processing: "正在生成省流版",
  ready: "360p 省流版已就绪",
  already_small: "当前版本已更省流",
  failed: "省流版生成失败",
};
watch(
  () => assets.value.some(a => a.lowStatus === "queued" || a.lowStatus === "processing" || ["queued","processing","reserved"].includes(a.transcode)),
  (pending, _, cleanup) => {
    if (!pending) return;
    let loading = false;
    const timer = window.setInterval(async () => {
      if (loading) return;
      loading = true;
      try { await refresh(); } catch { /* Retry on the next poll. */ }
      finally { loading = false; }
    }, 8000);
    cleanup(() => clearInterval(timer));
  },
);
const percent = computed(() => {
  const t = transfer.value;
  return t?.size ? Math.floor((100 * t.sent) / t.size) : 0;
});
let pendingFile: File | undefined;
let uploadController: AbortController | undefined;
function sizeLabel(bytes: number) {
  if (bytes < 1024) return bytes + " B";
  const unit = bytes >= 1024 ** 3 ? 3 : bytes >= 1024 ** 2 ? 2 : 1;
  return (
    (bytes / 1024 ** unit).toFixed(1) + " " + ["B", "KiB", "MiB", "GiB"][unit]
  );
}
function timeLabel(value: number) {
  const seconds = Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return (
    (hours ? hours + ":" + String(minutes).padStart(2, "0") : String(minutes)) +
    ":" +
    String(seconds % 60).padStart(2, "0")
  );
}
const transcodeLabels: Record<string, string> = {
  queued: "转码排队中",
  reserved: "待提交",
  processing: "正在转码",
  ready: "兼容版本就绪",
  failed: "转码失败",
};
const state = ref<State>({
    asset: "",
    position: 0,
    rate: 1,
    playing: false,
    version: 0,
    at: 0,
  }),
  chats = ref<{ id: number; line: number; text: string }[]>([]);
let socket: WebSocket | undefined,
  retry = 0,
  expiresAt = 0,
  tick = 0,
  offset = 0,
  loaded = "",
  seq = 0,
  request = 0;
const members = ref<Participant[]>([]);
const speakerNames = ref<string[]>([]);
const speakingIds = computed(() =>
  members.value.filter((person) => speakerNames.value.includes(person.name)).map((person) => person.id),
);
const localDevices = computed(() => voiceAvailable.value
  ? { mic: mic.value, camera: false, speaker: speaker.value && !needsGesture.value }
  : rtcDevices.value);
watch([connected, localDevices], ([online, devices]) => {
  if (online && socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "devices", devices }));
});
const host = computed(() => members.value.find(person => person.role === "owner"));
const hostName = computed(() => host.value?.name || info.value?.ownerName ||
  (info.value?.self.role === "owner" ? member.value?.name : "") || "房主");
const hostStatus = computed(() => {
  if (!connected.value) return "连接中…";
  if (host.value) {
    const issue = memberState(host.value);
    if (issue) return issue.text;
    return state.value.asset ? "在线 · 正在观看" : "在线 · 等待放映";
  }
  if (info.value?.self.role === "legacy") return "共同管理";
  return info.value?.self.role === "owner" ? "在线" : "房主未在线";
});
const portraits = ref<Record<string, string>>({});
const messageHistory = ref<RoomMessage[]>([]);
const bulletsEnabled = ref(true);
const volume = ref(1), muted = ref(false);
const sourceShelf = ref<HTMLElement>();
const syncNotice = ref("");
let syncTimer = 0;
const ahead = ref(0),
  waiting = ref(false),
  blocked = ref(false),
  showPlay = ref(false);
let feedbackTimer = 0,
  commandTimer = 0;
const displayClock = ref(0);
const pendingNames = ref<string[]>([]);
let readyVersion = -1;
const bufferedTrack = ref("");
// 成员状态只说人话：正常时不显示，出问题时一句话
function memberState(person: Participant): { text: string; tone: "" | "attention" } | null {
  if (!state.value.asset) return null;
  const own = person.id === info.value?.self.id;
  if (own && state.value.playing && !waiting.value) return null;
  const sample = own ? samplePlayback() : person.playback;
  if (!sample || sample.asset !== state.value.asset) return null;
  if (!own && sample.version !== undefined && sample.version !== state.value.version)
    return { text: "还没跟上进度，同步中…", tone: "attention" };
  if (sample.phase === "buffering" || (own && waiting.value))
    return { text: "网络不稳，缓冲中…", tone: "attention" };
  return null;
}
const pendingToggle = ref<boolean | null>(null);
const slowCommand = ref(false);
const togglePauses = computed(
  () =>
    !blocked.value && (state.value.playing || pendingNames.value.length > 0),
);
const canToggle = computed(
  () =>
    connected.value &&
    !!state.value.asset &&
    pendingToggle.value === null &&
    ((state.value.playing && blocked.value) ||
      can(togglePauses.value ? "pause" : "play")),
);
const toggleLabel = computed(() => {
  if (!connected.value) return "正在重连，暂时无法控制播放";
  if (slowCommand.value) return pendingToggle.value ? "播放请求已发送，等待服务器确认" : "暂停请求已发送，等待服务器确认";
  if (pendingToggle.value !== null)
    return pendingToggle.value ? "正在请求播放…" : "正在请求暂停…";
  if (!canToggle.value)
    return togglePauses.value ? "暂停需房主授权" : "播放需房主授权";
  if (pendingNames.value.length) return "取消等待并暂停";
  return togglePauses.value ? "暂停播放" : "继续播放";
});
const feedback = computed(() => {
  if (!connected.value || pendingToggle.value !== null)
    return toggleLabel.value;
  if (pendingNames.value.length)
    return "等待缓冲 · " + pendingNames.value.join("、");
  if (!state.value.playing)
    return canToggle.value ? "" : toggleLabel.value;
  if (blocked.value) return "点按播放";
  if (waiting.value) return "缓冲中";
  return showPlay.value ? toggleLabel.value : "";
});
function resetCommand() {
  clearTimeout(commandTimer);
  pendingToggle.value = null;
  slowCommand.value = false;
}
let opening = "",
  needsSeek = false,
  bufferingSince = 0,
  lastJump = -Infinity;
let canJumpOutsideBuffer = true;
let playAttempt: Promise<void> | undefined;
function bufferAhead(v: HTMLVideoElement, at: number) {
  for (let i = 0; i < v.buffered.length; i++) {
    if (v.buffered.start(i) <= at + 0.05 && v.buffered.end(i) > at)
      return v.buffered.end(i) - at;
  }
  return 0;
}
let gateStarted = 0;
let lastStall = -Infinity;
function onWaiting() {
  const v = video.value;
  if (v && state.value.playing && !v.seeking && v.currentTime > 0 && bufferAhead(v, v.currentTime) < 1)
    lastStall = performance.now();
  beginBuffering();
  reportPlayback();
}
function needsExtraBuffer() {
  return constrainedNetwork() || performance.now() - lastStall < 60000;
}
function bufferGoal(v: HTMLVideoElement) {
  return Math.min((needsExtraBuffer() ? 15 : 6) * state.value.rate, Math.max(0, v.duration - v.currentTime));
}
function measureBuffer() {
  const v = video.value;
  if (!v) return;
  ahead.value = bufferAhead(v, v.currentTime);
  const stops = ["transparent 0%"];
  if (Number.isFinite(v.duration) && v.duration > 0) {
    for (let i = 0; i < v.buffered.length; i++) {
      const start = (100 * v.buffered.start(i)) / v.duration,
        end = (100 * v.buffered.end(i)) / v.duration;
      stops.push(
        "transparent " + start + "%",
        "var(--player-buffered) " + start + "% " + end + "%",
        "transparent " + end + "%",
      );
    }
  }
  bufferedTrack.value =
    "linear-gradient(to right," +
    stops.join(",") +
    ",transparent 100%)";
  if (
    pendingNames.value.length &&
    readyVersion !== state.value.version &&
    loaded === state.value.asset &&
    !v.seeking &&
    v.readyState >= 3 &&
    Math.abs(v.currentTime - Math.min(state.value.position, v.duration)) <
      0.25 &&
    (ahead.value + 0.1 >=
      bufferGoal(v) ||
      (performance.now() - gateStarted >= 8000 && v.readyState >= 3 && ahead.value >= 1))
  ) {
    if (socket?.readyState === WebSocket.OPEN) {
      readyVersion = state.value.version;
      socket.send(
        JSON.stringify({ type: "ready", state: { version: readyVersion } }),
      );
    }
  }
}
function beginBuffering() {
  if (!state.value.playing || blocked.value) return;
  if (!waiting.value) bufferingSince = performance.now();
  waiting.value = true;
}
function playbackStarted() {
  if (!state.value.playing) {
    video.value?.pause();
    return;
  }
  waiting.value = blocked.value = false;
}
function flashPlay() {
  clearTimeout(feedbackTimer);
  showPlay.value = true;
  feedbackTimer = window.setTimeout(() => (showPlay.value = false), 850);
}
function fail(e: unknown) {
  msg.value = e instanceof Error ? e.message : String(e);
}
function showPermissions(id: string) {
  focusMember.value = id;
  manage.value = true;
}
function samplePlayback() {
  const v = video.value;
  if (!v || loaded !== state.value.asset || !loaded || v.readyState < 1)
    return null;
  return {
    version: state.value.version,
    at: Math.round(performance.timeOrigin + performance.now() + offset),
    rate: v.playbackRate,
    asset: loaded,
    position: v.currentTime,
    phase: waiting.value ? "buffering" : v.paused ? "paused" : "playing",
  };
}
let sampleTimer = 0;
function reportPlayback() {
  if (sampleTimer) return;
  sampleTimer = window.setTimeout(() => {
    sampleTimer = 0;
    if (socket?.readyState === WebSocket.OPEN)
      socket.send(
        JSON.stringify({ type: "progress", playback: samplePlayback() }),
      );
  }, 950);
}
async function reloadInfo() {
  const current = member.value;
  if (!current) return;
  const result = await roomInfo(current);
  if (member.value !== current) return;
  info.value = result;
  remember(current, result);
}
watch(session, (current) => {
  if (member.value?.accountId && member.value.accountId !== current?.id)
    leave();
});
async function bindCurrent() {
  const m = member.value;
  if (!m || !session.value) return;
  await accountApi("account/claim", { guest: m.token });
  const joined = await accountJoin(m.invite, m.name);
  forget(m.invite);
  leave();
  enter(joined);
}
function enter(m: Member) {
  manage.value = false;
  member.value = m;
  sessionStorage.setItem("member", JSON.stringify(m));
  const url = new URL(location.href);
  url.searchParams.set("room", m.invite);
  history.replaceState(null, "", url);
  msg.value = "";
  reloadInfo().catch(fail);
  connect();
}
let listRequest=0;
async function refresh() {
  const current = member.value;
  if (!current) return;
  const n=++listRequest;
  try {
    const list = await api<typeof assets.value | null>("assets", current);
    if (n!==listRequest || member.value !== current)return;
    const id=state.value.asset;
    const previous=assets.value.find(a=>a.id===id);
    assets.value = list ?? [];
    if(previous && previous.transcode!=="ready" && assets.value.find(a=>a.id===id)?.transcode==="ready" && quality.value==="default")await source(id,"default",true);
  }catch(e){if(n===listRequest && member.value===current)throw e;}
}
function connect() {
  if (!member.value) return;
  const ws = new WebSocket(endpoint.replace(/^http/, "ws") + "/api/v1/live");
  socket = ws;
  let synced = false;
  const clockSamples: { rtt: number; offset: number }[] = [];
  let probe = 0,
    pingAt = 0,
    clockTimer = 0,
    watchdog = window.setTimeout(() => ws.close(), 25000);
  function ping() {
    if (socket !== ws || ws.readyState !== WebSocket.OPEN) return;
    pingAt = performance.now();
    ws.send(JSON.stringify({ type: "ping", probe: ++probe }));
    watchdog = window.setTimeout(() => ws.close(), 25000);
  }
  ws.onopen = () => {
    ws.send(
      JSON.stringify({
        token: member.value?.token,
        rtc: true,
        voice: typeof AudioContext !== "undefined",
        presence: true,
        roomDetails: true,
        assetEvents: true,
        bufferSync: true,
      }),
    );
  };
  ws.onmessage = async (event) => {
    if (socket !== ws) return;
    const m = JSON.parse(event.data);
    if (m.type === "mediaSession") {
      voiceAvailable.value = false;
      mediaMode.value = true;
      mediaIdentity.value = m.identity;
      mediaTicket.value = m.ticket;
    }
    if (m.type === "voiceAvailable") { mediaMode.value = false; voiceAvailable.value = true; }
    if (m.type === "voice") { receive(m.from, m.text); return; }
    if (
      m.type === "pong" &&
      pingAt &&
      (m.probe === probe || m.probe === undefined)
    ) {
      clearTimeout(watchdog);
      const rtt = performance.now() - pingAt;
      if (m.probe === probe)
        ws.send(
          JSON.stringify({
            type: "latency",
            probe,
            rtt: Math.round(rtt),
            playback: samplePlayback(),
          }),
        );
      if (rtt < 2000) {
        clockSamples.push({
          rtt,
          offset: m.now - performance.timeOrigin - pingAt - rtt / 2,
        });
        if (clockSamples.length > 8) clockSamples.shift();
        offset = clockSamples.reduce((a, b) => (a.rtt <= b.rtt ? a : b)).offset;
      }
      pingAt = 0;
      clockTimer = window.setTimeout(ping, probe < 3 ? 250 : 4000);
    }
    if (m.type === "error") {
      resetCommand();
      fail(m.message);
    }
    if (m.type === "access" && info.value) {
      info.value.self = m.self;
      if (!can("upload")) pauseUpload();
    }
    if (m.type === "assets") refresh().catch(fail);
    if (m.type === "settings") reloadInfo().catch(fail);
    if (m.type === "presence") members.value = m.members;
    if (m.type === "portraits") Object.assign(portraits.value, m.avatars);
    if (m.type === "chatHistory") messageHistory.value = m.messages;
    if (m.type === "bufferWait" && m.version === state.value.version) {
      if (!pendingNames.value.length) gateStarted = performance.now();
      pendingNames.value = m.names;
      measureBuffer();
    }
    if (m.type === "state") {
      if (m.state.version !== state.value.version || !synced) {
        pendingNames.value = [];
        readyVersion = -1;
      }
      connected.value = true;
      const first = !synced;
      if(m.message)fail(m.message);
      if (first) {
        refresh().catch(fail);
        clearTimeout(watchdog);
        offset = m.now - (performance.timeOrigin + performance.now());
        synced = true;
        ping();
      }
      if (
        !first && m.state.asset &&
        m.state.asset !== state.value.asset &&
        !assets.value.some((a) => a.id === m.state.asset)
      )
        refresh().catch(fail);
      resetCommand();
      const next: State = m.state;
      const prev = state.value;
      if (prev.asset !== next.asset) clearQuality();
      const priorPosition =
        prev.position +
        (prev.playing
          ? (Math.max(0, next.at - prev.at) * prev.rate) / 1000
          : 0);
      if (
        first ||
        prev.asset !== next.asset ||
        !next.playing ||
        Math.abs(next.position - priorPosition) > 0.75
      )
        needsSeek = true;
      state.value = next;
      if (next.playing && !prev.playing) {
        beginBuffering();
        flashPlay();
      }
      if (!next.playing) waiting.value = blocked.value = showPlay.value = false;
      await align().catch(fail);
    }
    if (m.type === "chat") {
      const id = ++seq;
      messageHistory.value = [...messageHistory.value.slice(-99), {
        id: m.id || String(id), name: m.name, text: m.text, at: m.at,
      }];
      if (!bulletsEnabled.value) return;
      chats.value.push({ id, line: id % 5, text: m.name + " · " + m.text });
      setTimeout(
        () => (chats.value = chats.value.filter((v) => v.id !== id)),
        7500,
      );
    }
  };
  ws.onclose = (event) => {
    clearTimeout(clockTimer);
    clearTimeout(watchdog);
    if (socket !== ws) return;
    voiceAvailable.value = false;
    rtcDevices.value = null;
    mediaTicket.value = "";
    disconnectVoice();
    connected.value = false;
    pendingNames.value = [];
    members.value = [];
    resetCommand();
    video.value?.pause();
    if(event.code===4401) {const m=member.value;if(m && !m.accountId)forget(m.invite);leave();fail("会话已失效，请重新加入房间");return;}
    retry = window.setTimeout(connect, 1800);
  };
}
function target() {
  const s = state.value;
  return (
    s.position +
    (s.playing
      ? (Math.max(
          0,
          performance.timeOrigin + performance.now() + offset - s.at,
        ) /
          1000) *
        s.rate
      : 0)
  );
}
type Quality = "default" | "low";
const qualityOptions: { value: Quality; label: string }[] = [
  { value: "default", label: "默认画质" },
  { value: "low", label: "省流 · 360p" },
];
const rateOptions = [0.5, 1, 1.25, 1.5, 2].map(value => ({ value, label: value + "×" }));
const quality = ref<Quality>("default");
const qualityNote = ref("");
let qualityTimer = 0, qualityRequest = 0;
function clearQuality() {
  clearTimeout(qualityTimer);
  qualityRequest++;
  quality.value = "default";
  qualityNote.value = "";
}
async function setQuality(value: Quality) {
  clearQuality();
  const generation = qualityRequest;
  const id = state.value.asset;
  quality.value = value;
  if (!id) return;
  if (value === "default") {
    await source(id).catch(fail);
    return;
  }
  let firstCheck = true;
  async function check() {
    try {
      const result = await api<{status:string}>("assets/" + id + (firstCheck ? "/low?retry=1" : "/low"), member.value, {});
      firstCheck = false;
      if (generation !== qualityRequest || state.value.asset !== id) return;
      if (result.status === "ready") {
        await source(id, "low");
        if (generation === qualityRequest) qualityNote.value = "";
      } else if (result.status === "queued" || result.status === "processing") {
        qualityNote.value = "正在准备省流版，完成后本机自动切换";
        qualityTimer = window.setTimeout(check, 5000);
      } else {
        clearQuality();
        qualityNote.value = result.status === "already_small" ? "当前版本已更省流，继续播放" : "省流版生成失败，继续播放当前版本";
      }
    } catch (err) {
      if (generation !== qualityRequest) return;
      clearQuality();
      fail(err);
    }
  }
  qualityNote.value = "正在检查省流版";
  await check();
}
let activeQuality: Quality = "default";
async function source(id: string, mode: Quality = "default", force = false) {
  const key = id + ":" + mode;
  if (opening === key || (!force && loaded === id && activeQuality === mode && !opening)) return;
  const nonce = ++request;
  opening = key;
  try {
    const result = await api<{ url: string; ttl: number }>(
      "assets/" + id + "/play" + (mode === "low" ? "?quality=low" : ""),
      member.value,
    );
    if (nonce !== request || id !== state.value.asset || !video.value) return;
    loaded = id;
    activeQuality = mode;
    expiresAt = Date.now() + result.ttl * 1000;
    needsSeek = true;
    ahead.value = position.value = duration.value = 0;
    bufferedTrack.value = "";
    blocked.value = false;
    playAttempt = undefined;
    video.value.src = result.url;
    video.value.load();
    beginBuffering();
  } finally {
    if (nonce === request) opening = "";
  }
}
function mediaError() {
  if (
    state.value.asset &&
    loaded === state.value.asset &&
    Date.now() >= expiresAt - 60000
  ) {
    source(loaded, activeQuality, true).catch(fail);
  } else if (activeQuality === "low" && state.value.asset === loaded) {
    void setQuality("default");
    qualityNote.value = "省流版加载失败，正在恢复默认画质";
  } else {
    msg.value = "无法播放此片源，请检查格式或网络";
  }
}
function startPlayback(v: HTMLVideoElement) {
  if (playAttempt || blocked.value) return;
  const attempt = v.play();
  playAttempt = attempt;
  attempt
    .catch((e: DOMException) => {
      if (playAttempt !== attempt || !state.value.playing) return;
      if (e.name === "NotAllowedError") {
        blocked.value = true;
        waiting.value = false;
      } else if (e.name !== "AbortError") fail(e);
    })
    .finally(() => {
      if (playAttempt === attempt) playAttempt = undefined;
    });
}
let followHostVersion: number | undefined;
function hostPosition() {
  if (!host.value || host.value.id === info.value?.self.id) return;
  const sample = host.value.playback;
  if (!sample?.at || sample.asset !== state.value.asset || sample.version !== state.value.version) return;
  const age = (performance.timeOrigin + performance.now() + offset - sample.at) / 1000;
  if (age < -1 || age > 12 || !Number.isFinite(sample.position)) return;
  return Math.max(0, sample.position + (sample.phase === "playing" ? Math.max(age, 0) * (sample.rate || 1) : 0));
}

async function align() {
  const v = video.value,
    s = state.value;
  if (!v || !s.asset) return;
  if (loaded !== s.asset) {
    await source(s.asset);
    return;
  }
  if (v.readyState < 1) return;
  const now = performance.now();
  const t = Math.min(
    (followHostVersion === s.version ? hostPosition() : undefined) ?? target(),
    Number.isFinite(v.duration) ? v.duration : Infinity,
  );
  const drift = t - v.currentTime;
  if (!s.playing && !v.paused) v.pause();
  if (needsSeek) {
    needsSeek = false;
    canJumpOutsideBuffer = true;
    v.playbackRate = s.rate;
    if (Math.abs(drift) > 0.08) {
      v.currentTime = t;
      lastJump = now;
      beginBuffering();
    }
  }
  measureBuffer();
  if (!s.playing) {
    v.playbackRate = s.rate;
    return;
  }
  if (v.seeking || blocked.value || v.ended) return;
  if (Math.abs(drift) < 1) canJumpOutsideBuffer = true;
  if (waiting.value || v.paused || v.readyState < 3) {
    beginBuffering();
    // A browser can cap preloading while paused. Allow native playback to take over.
    const goal = bufferGoal(v);
    if (
      ahead.value + 0.1 < goal &&
      now - bufferingSince < (needsExtraBuffer() ? 10000 : 6000)
    ) {
      if (!v.paused) v.pause();
      return;
    }
    if (v.paused) startPlayback(v);
    return;
  }
  // Never chase an advancing clock with a series of unbuffered range requests.
  if (
    Math.abs(drift) > 2 &&
    now - lastJump > 5000 &&
    (bufferAhead(v, t) >= Math.min(1, v.duration - t) ||
      (canJumpOutsideBuffer && Math.abs(drift) > 10))
  ) {
    canJumpOutsideBuffer = false;
    lastJump = now;
    v.currentTime = t;
    beginBuffering();
    return;
  }
  const adjustment =
    Math.abs(drift) < 0.12 ? 0 : Math.max(-0.08, Math.min(0.08, drift * 0.12));
  const rate = s.rate * (1 + adjustment);
  if (Math.abs(v.playbackRate - rate) > 0.005) v.playbackRate = rate;
}
function control(p: Partial<State>) {
  if (!connected.value) return;
  const action =
    p.asset !== undefined
      ? "select"
      : p.playing !== undefined
        ? p.playing
          ? "play"
          : "pause"
        : p.rate !== undefined
          ? "rate"
          : "seek";
  const ability =
    action === "seek"
      ? (p.position ?? 0) >= target()
        ? "forward"
        : "back"
      : action;
  if (!can(ability)) {
    resetCommand();
    fail("房主尚未授权此操作");
    return;
  }
  socket?.send(
    JSON.stringify({
      type: "command",
      action,
      replay: action === "play" && !!video.value?.ended,
      state: { version: state.value.version, ...p },
    }),
  );
}
const moreButton = ref<HTMLButtonElement>();
const settingsOpen = ref(false);
function closeSettings() {
  settingsOpen.value = false;
  nextTick(() => moreButton.value?.focus({ preventScroll: true }));
  revealControls();
}
const controlsVisible = ref(false);
const showControls = computed(() =>
  settingsOpen.value || controlsVisible.value || (!!state.value.asset && (!state.value.playing || blocked.value)),
);
let controlsTimer = 0;
function revealControls() {
  clearTimeout(controlsTimer);
  controlsVisible.value = !!state.value.asset || wide.value;
  if (controlsVisible.value)
    controlsTimer = window.setTimeout(
      () => (controlsVisible.value = false),
      3000,
    );
}
watch(() => state.value.asset, asset => {
  revealControls();
  if (!asset) {
    settingsOpen.value = false;
    closePictureInPicture();
  }
});
function clickPicture(event: MouseEvent) {
  const firstTap =
    !showControls.value &&
    ("pointerType" in event
      ? event.pointerType === "touch"
      : matchMedia("(pointer: coarse)").matches);
  revealControls();
  if (!firstTap) toggle();
}
function toggle() {
  if (!canToggle.value) return;
  if (state.value.playing && blocked.value && video.value) {
    blocked.value = false;
    startPlayback(video.value);
    return;
  }
  if (pendingNames.value.length) {
    control({ playing: false });
    return;
  }
  pendingToggle.value = !state.value.playing;
  commandTimer = window.setTimeout(() => {
    slowCommand.value = true;
    commandTimer = window.setTimeout(() => socket?.close(), 20000);
  }, 10000);
  control({
    playing: !state.value.playing,
    position: video.value?.ended ? 0 : (video.value?.currentTime ?? target()),
  });
}
function select(e: Event) {
  const input = e.target as HTMLInputElement,
    file = input.files?.[0];
  input.value = "";
  if (file) void runUpload(file);
}
function pauseUpload() {
  if (!uploadController || !transfer.value) return;
  transfer.value.phase = "已暂停";
  uploadController.abort();
}
async function runUpload(file = pendingFile) {
  if (!file || !member.value || busy.value || !can("upload")) return;
  pendingFile = file;
  const controller = new AbortController();
  busy.value = true;
  uploadController = controller;
  transfer.value = {
    name: file.name,
    size: file.size,
    sent: 0,
    phase: "准备上传",
  };
  const current = transfer.value;
  const startedAt = performance.now();
  try {
    if (!file.size) throw Error("文件为空，请选择一个视频文件");
    const id = await upload(
      file,
      member.value,
      (phase, bytes, transferred) => {
        if (controller.signal.aborted) return;
        current.phase = phase;
        current.sent = bytes;
        const seconds = (performance.now() - startedAt) / 1000;
        if (transferred && seconds >= 1)
          current.bytesPerSecond = Math.round(transferred / seconds);
      },
      controller.signal,
      prepareLow.value,
    );
    if (controller.signal.aborted) return;
    current.sent = file.size;
    pendingFile = undefined;
    current.phase = "上传完成";
    prepareLow.value = false;
    await refresh().catch(fail);
    if (controller.signal.aborted) return;
    if (!state.value.asset && can("select")) control({ asset: id, position: 0, playing: false });
  } catch (e) {
    if (!controller.signal.aborted) {
      current.phase = "上传失败";
      current.error = e instanceof Error ? e.message : String(e);
    }
  } finally {
    if (uploadController === controller) {
      uploadController = undefined;
      busy.value = false;
    }
  }
}
async function transcode(id: string) {
  try {
    const current=member.value;
    await api("assets/" + id + "/transcode", current, {});
    if(member.value!==current)return;
    await refresh();
    status.value = "已请求兼容播放版本";
  } catch (e) {
    fail(e);
  }
}
function chat() {
  if (text.value.trim() && connected.value && can("chat")) {
    socket?.send(JSON.stringify({ type: "chat", text: text.value.trim() }));
    text.value = "";
  }
}
function leave() {
  rtcDevices.value = null;
  settingsOpen.value = false;
  clearTimeout(syncTimer);
  syncNotice.value = "";
  messageHistory.value = [];
  portraits.value = {};
  followHostVersion = undefined;
  closePictureInPicture();
  panel.value=null;
  listRequest++;
  text.value="";wide.value=false;
  prepareLow.value = false;
  clearQuality();
  pendingFile = undefined;
  uploadController?.abort();
  uploadController = undefined;
  busy.value = false;
  transfer.value = null;
  assets.value = [];
  status.value = "";
  clearTimeout(copyTimer);
  copyRequest++;
  copyNotice.value = manualCopy.value = "";
  info.value = undefined;
  manage.value = false;
  focusMember.value = "";
  const url = new URL(location.href);
  url.searchParams.delete("room");
  history.replaceState(null, "", url);
  duration.value = position.value = 0;
  clearTimeout(retry);
  clearTimeout(sampleTimer);
  sampleTimer = 0;
  clearTimeout(feedbackTimer);
  resetCommand();
  pendingNames.value = [];
  readyVersion = -1;
  bufferedTrack.value = "";
  members.value = [];
  waiting.value = blocked.value = showPlay.value = false;
  opening = "";
  playAttempt = undefined;
  voiceAvailable.value = false;
  mediaTicket.value = "";
  mediaMode.value = false;
  resetVoice();
  const old = socket;
  socket = undefined;
  old?.close();
  sessionStorage.removeItem("member");
  member.value = null;
  connected.value = false;
  loaded = "";
  request++;
  state.value.asset = "";
  chats.value = [];
}
async function fullscreen() {
  if (document.fullscreenElement) await document.exitFullscreen();
  else if (stage.value?.requestFullscreen) {
    await stage.value.requestFullscreen();
    wide.value = false;
  } else wide.value = !wide.value;
}

const fullscreenActive = ref(false);
const expandedPlayer = computed(() => wide.value || fullscreenActive.value);
const fullscreenLabel = computed(() => fullscreenActive.value ? "退出全屏" : "全屏");
async function toggleWebMode() {
  if (fullscreenActive.value) await document.exitFullscreen();
  wide.value = !wide.value;
  revealControls();
}
function escapeWebMode(e: KeyboardEvent) {
  if (e.key === "Escape" && !settingsOpen.value && !e.defaultPrevented && !fullscreenActive.value) wide.value = false;
}
function toggleBullets() {
  bulletsEnabled.value = !bulletsEnabled.value;
  chats.value = [];
}
async function syncToHost() {
  followHostVersion = state.value.version;
  needsSeek = true;
  await align();
  syncNotice.value = hostPosition() !== undefined ? "已同步房主进度" : "已对齐房间进度";
  clearTimeout(syncTimer);
  syncTimer = window.setTimeout(() => { syncNotice.value = ""; }, 2000);
}
async function selectSource() {
  if (document.fullscreenElement) await document.exitFullscreen();
  wide.value = false;
  sourceShelf.value?.focus();
  sourceShelf.value?.scrollIntoView({ block: "start" });
}
function updateFullscreen() {
  fullscreenActive.value = document.fullscreenElement === stage.value;
  revealControls();
}

const pipSupported = ref(false);
const pipReady = ref(false);
const pipActive = ref(false);
let pipPending = false;

function standardPictureInPicture(v: HTMLVideoElement) {
  return document.pictureInPictureEnabled && typeof v.requestPictureInPicture === "function";
}

function setPictureInPictureActive(active: boolean) {
  if (active === pipActive.value) return;
  pipActive.value = active;
  for (const action of ["play", "pause"] as const) {
    navigator.mediaSession?.setActionHandler(action, active ? () => {
      if (pipActive.value && togglePauses.value === (action === "pause")) toggle();
    } : null);
  }
}

function updatePictureInPicture() {
  const v = video.value;
  const standard = !!v && standardPictureInPicture(v);
  const webkit = typeof v?.webkitSetPresentationMode === "function";
  pipSupported.value = standard || webkit;
  pipReady.value = !!v && v.readyState >= 1 && v.videoWidth > 0 &&
    (standard || (webkit && !!v.webkitSupportsPresentationMode?.("picture-in-picture")));
  setPictureInPictureActive(!!v && !!state.value.asset && (
    document.pictureInPictureElement === v || v.webkitPresentationMode === "picture-in-picture"
  ));
}
watch(video, updatePictureInPicture);

async function exitPictureInPicture(v: PictureInPictureVideo) {
  if (document.pictureInPictureElement === v) await document.exitPictureInPicture();
  else if (v.webkitPresentationMode === "picture-in-picture") v.webkitSetPresentationMode?.("inline");
}

function closePictureInPicture() {
  if (video.value) void exitPictureInPicture(video.value).catch(() => {});
  setPictureInPictureActive(false);
}

async function togglePictureInPicture() {
  const v = video.value;
  const currentMember = member.value;
  if (!v || !currentMember || !state.value.asset || pipPending || (!pipActive.value && !pipReady.value)) return;
  pipPending = true;
  try {
    if (pipActive.value) await exitPictureInPicture(v);
    else if (standardPictureInPicture(v)) await v.requestPictureInPicture();
    else v.webkitSetPresentationMode?.("picture-in-picture");
    if (member.value !== currentMember || video.value !== v || !state.value.asset) {
      await exitPictureInPicture(v);
    }
  } catch {
    if (video.value === v && member.value === currentMember) fail("无法切换画中画，请稍后重试");
  } finally {
    pipPending = false;
    updatePictureInPicture();
  }
}
async function copyInvitation(link: boolean) {
  const current = member.value;
  if (!current) return;
  const url = new URL(
    import.meta.env.VITE_INVITE_URL || (import.meta.env.PROD &&
    (!/^https?:$/.test(location.protocol) ||
      ["localhost", "tauri.localhost"].includes(location.hostname))
      ? "https://rain-ziyu.github.io/yueying/"
      : location.href),
  );
  url.search = "";
  url.hash = "";
  url.searchParams.set("room", current.invite);
  const value = link ? url.href : current.invite;
  const id = ++copyRequest;
  clearTimeout(copyTimer);
  manualCopy.value = "";
  copyNotice.value = "";
  copyFailure.value = false;
  try {
    await navigator.clipboard.writeText(value);
    if (id !== copyRequest) return;
    copyNotice.value = link ? "邀请链接已复制" : "房间码已复制";
    copyTimer = window.setTimeout(() => (copyNotice.value = ""), 3000);
  } catch {
    if (id !== copyRequest) return;
    copyFailure.value = true;
    copyNotice.value = "复制失败，请选中后手动复制";
    manualCopy.value = value;
  }
}
onMounted(() => {
  window.addEventListener("keydown", escapeWebMode);
  document.addEventListener("fullscreenchange", updateFullscreen);
  const raw = sessionStorage.getItem("member");
  if (raw) {
    const m = JSON.parse(raw);
    const code = new URL(location.href).searchParams.get("room");
    if (
      (!m.accountId || session.value?.id === m.accountId) &&
      (!code || code === m.invite)
    )
      enter(m);
  }
  tick = window.setInterval(() => {
    displayClock.value = performance.timeOrigin + performance.now() + offset;
    if (
      connected.value &&
      video.value &&
      loaded === state.value.asset &&
      video.value.readyState >= 1
    )
      align().catch(fail);
  }, 500);
});
onBeforeUnmount(() => {
  window.removeEventListener("keydown", escapeWebMode);
  document.removeEventListener("fullscreenchange", updateFullscreen);
  clearTimeout(controlsTimer);
  clearInterval(tick);
  leave();
});
</script>
<template>
  <div v-if="member" ref="shell" class="app-shell cinema-room" :class="[theme, { dark }]">
  <header class="mast">
    <div class="bar shell">
      <button type="button" class="brand" aria-label="月映，返回首页" title="返回首页" @click="leave">
        <span class="brand-mark" aria-hidden="true"></span><strong>月映</strong><em>Yueying</em>
      </button>
      <span class="mast-label">共同观影</span>
      <div class="room-account-actions">
        <ThemeToggle :dark="dark" @click="appearance" />
        <AccountMenu />
        <button type="button" class="exit" aria-label="离开房间" title="离开房间" @click="leave">
          <LogOut aria-hidden="true" /><span>离开房间</span>
        </button>
      </div>
    </div>
  </header>
  <div id="room-camera-tracks" class="call-dock"></div>

  <article class="room shell">
    <DialogPanel v-if="panel==='invite'" title="邀请朋友" @close="panel=null">
      <div class="invite-pass"><div class="pass-art"></div><strong>{{info?.title || "观影房间"}}</strong><small>房间码</small><b>{{member.invite.match(/.{1,4}/g)?.join(" ")}}</b></div>
      <div class="invite-actions"><button class="invite-link" @click="copyInvitation(false)"><Copy/>复制房间码</button><button class="invite-link" @click="copyInvitation(true)"><LinkIcon/>复制链接</button></div>
        <div
          v-if="copyNotice"
          class="copy-feedback"
          :class="{ failed: copyFailure }"
          role="status"
        >
          {{ copyNotice
          }}<input
            v-if="manualCopy"
            readonly
            :value="manualCopy"
            aria-label="手动复制邀请"
            @focus="($event.target as HTMLInputElement).select()"
          />
        </div>
    </DialogPanel>
    <RoomManagement
      v-if="manage && info?.self.role === 'owner'"
      :member="member"
      :info="info"
      :camera-available="mediaMode"
      :focus="focusMember"
      :online="members.map((m) => m.id)"
      @update="reloadInfo().catch(fail)"
      @close="manage = false"
    />
    <div class="layout">
      <section class="screen-column" aria-label="放映区">
        <header class="screen-heading">
          <div class="host-identity">
            <RoomAvatar :name="hostName" :src="host ? portraits[host.id] : undefined" />
            <div class="host-copy">
              <div class="host-byline"><small>房主</small><strong :title="hostName">{{ hostName }}</strong></div>
              <span class="host-status">{{ hostStatus }}</span>
            </div>
          </div>
          <h1>{{ info?.title || "观影房间" }}</h1>
        </header>
        <div
          ref="stage"
          class="player"
          :class="{ wide, expanded: expandedPlayer }"
          @pointermove="$event.pointerType !== 'touch' && revealControls()"
          @focusin="revealControls"
          @keydown="revealControls"
        >
          <div class="stage">
            <video
              ref="video"
              :volume.prop="volume"
              :muted.prop="muted"
              @volumechange="video && (volume = video.volume, muted = video.muted)"
              playsinline
              preload="auto"
              @click="clickPicture"
              @playing="
                playbackStarted();
                reportPlayback();
              "
              @pause="reportPlayback"
              @seeked="reportPlayback"
              @waiting="onWaiting"
              @progress="measureBuffer"
              @canplay="align().catch(fail)"
              @enterpictureinpicture="updatePictureInPicture"
              @leavepictureinpicture="updatePictureInPicture"
              @webkitpresentationmodechanged="updatePictureInPicture"
              @emptied="updatePictureInPicture"
              @resize="updatePictureInPicture"
              @loadedmetadata="
                duration = video?.duration || 0;
                updatePictureInPicture();
                align().catch(fail);
              "
              @timeupdate="
                position = video?.currentTime || 0;
                reportPlayback();
                measureBuffer();
              "
              @ended="
                can('pause') && control({ playing: false, position: duration })
              "
              @error="mediaError"
            ></video>
            <div
              v-if="state.asset && (feedback || !state.playing)"
              class="play-feedback"
              aria-live="polite"
            >
              <button
                type="button"
                class="center-toggle"
                :disabled="!canToggle"
                :aria-label="toggleLabel"
                @click="
                  revealControls();
                  toggle();
                "
              >
                <span aria-hidden="true">
                  <RefreshCw v-if="!connected || pendingToggle !== null" />
                  <Pause v-else-if="togglePauses" /><Play v-else />
                </span>
                <b v-if="feedback">{{ feedback }}</b>
              </button>
            </div>
            <div v-if="!state.asset" class="empty-stage">
              <div>
                <Film />
                <h2>等待放映</h2>
                <p>为房间选一部影片。</p>
                <button class="stage-pick" @click="selectSource().catch(fail)">选择片源</button>
              </div>
            </div>
            <div
              v-for="c in chats"
              :key="c.id"
              class="bullet"
              :style="{ top: 6 + c.line * 13 + '%' }"
            >
              {{ c.text }}
            </div>
          </div>
          <span v-if="syncNotice" class="sync-toast" role="status">{{ syncNotice }}</span>
          <div
            v-if="state.asset || expandedPlayer"
            class="controls"
            :class="{ 'controls-visible': showControls }"
            @pointerdown="revealControls"
            @pointerup="revealControls"
            @input="revealControls"
            @change="revealControls"
          >
            <input
              class="player-timeline"
              aria-label="播放进度"
              type="range"
              min="0"
              :max="duration || 1"
              step=".1"
              :value="position"
              :disabled="!connected || !duration || (!can('forward') && !can('back'))"
              :style="{
                '--buffer-track': bufferedTrack,
                '--played': (duration ? (position / duration) * 100 : 0) + '%',
              }"
              @change="
                control({
                  position: Number(($event.target as HTMLInputElement).value),
                })
              "
            />
            <div class="transport">
              <div class="transport-playback">
                <button
                  type="button"
                  class="player-button player-play"
                  :aria-label="togglePauses ? '暂停' : '播放'"
                  :title="toggleLabel"
                  :disabled="!canToggle"
                  @click="toggle"
                >
                  <Pause v-if="togglePauses" aria-hidden="true" /><Play v-else aria-hidden="true" />
                </button>
                <span class="time">
                  {{ timeLabel(position) }} <i>/</i> {{ timeLabel(duration) }}
                </span>
                <small v-if="state.asset" class="buffer-info">
                  已缓冲 {{ Math.floor(ahead) }} 秒
                </small>
              </div>
              <DanmakuInput v-if="expandedPlayer" v-model="text" :connected="connected" :allowed="can('chat')" @send="chat" />
              <div class="transport-settings">
                <PlayerOptions
                  v-if="state.asset"
                  class="quality-options"
                  label="本机画质"
                  :compact-label="quality === 'low' ? '360p' : '画质'"
                  :options="qualityOptions"
                  :value="quality"
                  @select="setQuality"
                />
                <button class="player-button bullet-toggle" aria-label="显示弹幕" :aria-pressed="bulletsEnabled"
                  :title="bulletsEnabled ? '关闭弹幕' : '开启弹幕'" @click="toggleBullets">
                  <template v-if="bulletsEnabled"><MessageSquare aria-hidden="true" /><span aria-hidden="true">弹</span></template>
                  <MessageSquareOff v-else aria-hidden="true" />
                </button>
                <button ref="moreButton" class="player-button more-button" aria-label="更多播放设置" title="更多播放设置"
                  aria-haspopup="dialog" :aria-expanded="settingsOpen" @click="settingsOpen = true"><Ellipsis /></button>
                <button
                  type="button"
                  class="player-button"
                  :aria-label="fullscreenLabel"
                  :title="fullscreenLabel"
                  @click="fullscreen().catch(fail)"
                >
                  <Minimize v-if="fullscreenActive" aria-hidden="true" />
                  <Maximize v-else aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>
          <DialogPanel v-if="settingsOpen" title="播放设置" class="player-sheet" @close="closeSettings">
            <div class="sheet-actions">
              <button :disabled="!connected || !duration || !state.asset" @click="closeSettings(); syncToHost().catch(fail)">
                <RefreshCw /><span>同步房主进度</span>
              </button>
              <button v-if="state.asset && pipSupported" :aria-pressed="pipActive" :disabled="!pipReady && !pipActive"
                @click="closeSettings(); togglePictureInPicture()">
                <PictureInPicture2 /><span>{{ pipActive ? '退出画中画' : '画中画' }}</span>
              </button>
              <button :aria-pressed="wide" @click="closeSettings(); toggleWebMode().catch(fail)">
                <AppWindow /><span>{{ wide ? '退出网页全屏' : '网页全屏' }}</span>
              </button>
            </div>
            <div class="sheet-rows">
              <div v-if="state.asset" class="sheet-row sheet-quality" role="group" aria-label="本机画质">
                <span>画质</span>
                <div class="sheet-choices">
                  <button v-for="option in qualityOptions" :key="option.value" :aria-pressed="quality === option.value"
                    @click="quality !== option.value && setQuality(option.value)">{{ option.label }}</button>
                </div>
              </div>
              <p v-if="qualityNote" class="sheet-quality-note" role="status">{{ qualityNote }}</p>
              <div class="sheet-row" role="group" aria-label="播放倍速">
                <span>倍速</span>
                <div class="sheet-choices">
                  <button v-for="rate in rateOptions" :key="rate.value" :disabled="!connected || !can('rate')"
                    :aria-pressed="rate.value === state.rate" @click="rate.value !== state.rate && control({ rate: rate.value })">{{ rate.label }}</button>
                </div>
              </div>
              <div class="sheet-row">
                <span>音量</span>
                <PlayerVolume v-model:volume="volume" v-model:muted="muted" />
              </div>
              <div class="sheet-row" role="group" aria-label="调整进度">
                <span>调整进度</span>
                <div class="sheet-choices">
                  <button :disabled="!connected || !state.asset || !can('back')" @click="control({ position: Math.max(0, target() - 10) })">
                    <RotateCcw />后退 10 秒
                  </button>
                  <button :disabled="!connected || !state.asset || !can('forward')" @click="control({ position: Math.min(duration, target() + 10) })">
                    <RotateCw />快进 10 秒
                  </button>
                </div>
              </div>
            </div>
          </DialogPanel>
        </div>
        <div class="screen-actions">
          <span class="connection" :class="{ online: connected }"><i></i>{{ connected ? "已连接" : "连接中…" }}</span>
          <div class="invite-tools">
            <button
              v-if="session && !member.accountId"
              class="invite-link"
              @click="bindCurrent().catch(fail)"
            >
              绑定当前房间身份
            </button>
            <button class="invite-link" @click="copyNotice='';manualCopy='';panel='invite'"><LinkIcon/>邀请朋友</button>
            <button
              v-if="info?.self.role === 'owner'"
              class="invite-link"
              aria-haspopup="dialog"
              @click="showPermissions('')"
            >
              房间管理
            </button>

          </div>
          <div id="room-call-tools" class="watch-call-tools" aria-label="房间通话" role="group"></div>
        </div>
        <div v-show="connected" id="room-call-status" class="call-notices">
          <template v-if="voiceAvailable">
            <button v-if="needsGesture && (speaker || mic)" class="invite-link" @click="resumeAudio">启用设备音频</button>
            <small v-if="hint" role="status">{{ hint }}</small>
          </template>
        </div>
        <RoomCall
          :room-connected="connected"
          :voice-only="voiceAvailable"
          :identity="mediaIdentity"
          :ticket="connected && mediaMode ? mediaTicket : ''"
          :mic-allowed="can('chat')"
          :camera-allowed="can('camera')"
          @ready="mediaReady"
          @devices="rtcDevices = $event"
          @speakers="speakerNames = $event"
        >
          <template v-if="voiceAvailable" #audio>
            <CallToggle kind="mic" :active="mic" :pending="pending"
              :disabled-reason="!connected ? '等待房间连接' : undefined"
              :blocked="connected && !can('chat') ? '已禁言' : undefined" @click="toggleMic" />
            <CallToggle kind="speaker" :active="speaker"
              :disabled-reason="!connected ? '等待房间连接' : undefined" @click="toggleSpeaker" />
          </template>
        </RoomCall>
        <p v-if="qualityNote" role="status">{{ qualityNote }}</p>
        <small v-if="status" class="notice" role="status">{{ status }}</small>
      </section>
      <RoomAudience v-model="text" :members="members" :portraits="portraits" :messages="messageHistory"
        :owner="info?.self.role === 'owner'" :connected="connected" :allowed="can('chat')"
        :self-id="info?.self.id || ''" :speaking="speakingIds" :voice="voiceAvailable"
        :playing="!!state.asset" :status="memberState"
        @permissions="showPermissions" @send="chat" />
    </div>
    <section ref="sourceShelf" class="source-shelf" tabindex="-1" aria-label="房间片源">
      <header class="shelf-heading"><div class="shelf-title"><Film /><h2>房间片源</h2><small>{{ assets.length }} 部</small></div>
        <div class="source-upload">
          <label v-if="can('upload')" class="prepare-low">
            <input type="checkbox" v-model="prepareLow" :disabled="busy" />
            上传后提前生成 360p 省流版
          </label>
          <label class="pick" :class="{ busy }"
            ><input
              type="file"
              accept="video/*,.mkv"
              :disabled="busy || !can('upload')"
              @change="select"
            />
            <span class="upload-symbol"><UploadIcon /></span
            ><span>{{
              !can("upload")
                ? "上传需房主授权"
                : busy
                  ? "正在处理上传"
                  : "上传本地视频"
            }}</span>
          </label>
          <button class="invite-link" aria-label="刷新列表" title="刷新列表" @click="refresh().catch(fail)"><RefreshCw /></button>
        </div>
      </header>
      <div
        v-if="transfer"
        class="transfer"
        :class="{ failed: transfer.phase === '上传失败' }"
      >
        <div class="progress-head">
          <strong role="status">{{ transfer.phase }}</strong
          ><b>{{ percent }}%</b>
        </div>
        <progress
          aria-label="视频上传进度"
          :value="transfer.sent"
          :max="transfer.size || 1"
        ></progress>
        <div class="transfer-name" :title="transfer.name">
          {{ transfer.name }}
        </div>
        <small
          >{{ sizeLabel(transfer.sent) }} /
          {{ sizeLabel(transfer.size) }}
          <span
            v-if="transfer.bytesPerSecond && transfer.phase === '正在上传'"
          >
            · 平均 {{ sizeLabel(transfer.bytesPerSecond) }}/s
          </span></small
        >
        <button v-if="transfer.phase === '正在上传'" class="invite-link" @click="pauseUpload">暂停上传</button>
        <button v-if="transfer.phase === '已暂停' || transfer.phase === '上传失败'" class="invite-link" :disabled="busy || !can('upload')" @click="runUpload()">继续上传</button>
        <small v-if="transfer.phase === '已暂停'">继续时会复用已完成的分片。</small>
        <p v-if="transfer.error" role="alert">{{ transfer.error }}</p>
      </div>
      <p v-if="!assets.length" class="empty-list"><FolderOpen />暂无片源</p>
      <div v-else class="source-strip">
        <div
          v-for="a in assets"
          :key="a.id"
          class="asset"
          :class="{ selected: state.asset === a.id }"
        >
          <button
            class="asset-select"
            :disabled="!connected || !can('select')"
            :aria-pressed="state.asset === a.id"
            :aria-label="a.name"
            @click="control({ asset: a.id, position: 0, playing: false })"
          >
            <span class="asset-icon"><Film /></span
            ><span class="asset-info"
              ><strong>{{ a.name }}</strong
              ><small>{{
                state.asset === a.id ? "当前片源" : "选择播放"
              }}</small><small v-if="a.lowStatus">{{ lowLabels[a.lowStatus] }}</small></span
            ><Check v-if="state.asset === a.id" class="check" />
          </button>
          <button
            v-if="!a.transcode"
            class="transcode"
            :disabled="!can('upload')"
            @click="transcode(a.id)"
          >
            申请转码</button
          ><small v-else
            >{{ transcodeLabels[a.transcode] }} {{ a.detail }}</small
          >
        </div>
      </div>
    </section>
    <section class="recommend-shelf" aria-label="房间推荐">
      <div class="shelf-title"><Radio /><h2>房间推荐</h2></div><p>暂无推荐房间</p>
    </section>
  </article>
  </div>
  <Lobby v-else @enter="enter" />
  <div v-if="msg" class="error" role="alert">
    {{ msg }} <button @click="msg = ''">关闭</button>
  </div>
</template>
