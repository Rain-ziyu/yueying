<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from "vue";
import { api, endpoint, upload, type Asset, type Member } from "./api";
import DialogPanel from "./DialogPanel.vue";
import SourceList from "./SourceList.vue";

type State = {
  asset: string;
  position: number;
  rate: number;
  playing: boolean;
  version: number;
  at: number;
};
const props = defineProps<{ member: Member }>();
const emit = defineEmits<{ expired: [] }>();
const state = ref<State>({
  asset: "",
  position: 0,
  rate: 1,
  playing: false,
  version: 0,
  at: 0,
});
const assets = ref<Asset[]>([]),
  people = ref<string[]>([]),
  phase = ref<"connecting" | "online" | "retrying">("connecting");
const online = computed(() => phase.value === "online"),
  syncing = ref(false);
const video = ref<HTMLVideoElement>(),
  stage = ref<HTMLElement>(),
  picker = ref<HTMLInputElement>();
const panel = ref<"invite" | "people" | "sources" | null>(null),
  copied = ref(""),
  manualCopy = ref("");
const error = ref(""),
  status = ref(""),
  text = ref(""),
  bubbles = ref<{ id: number; text: string }[]>([]);
const duration = ref(0),
  position = ref(0),
  wide = ref(false),
  tapToPlay = ref(false),
  hideControls = ref(false);
const loading = ref(false),
  requesting = ref(""),
  selected = ref<File>(),
  sent = ref(0),
  uploading = ref(false);
const roomTitle = computed(() => props.member.title || "观影房间");
const current = computed(() =>
  assets.value.find((a) => a.id === state.value.asset),
);
const connection = computed(() =>
  phase.value === "retrying"
    ? "正在重新连接"
    : !online.value
      ? "连接中…"
      : syncing.value
        ? "正在同步"
        : state.value.asset
          ? "已同步"
          : "已连接",
);
const roomLife = new AbortController();
const timers = new Set<number>();
let ws: WebSocket | undefined,
  retry = 0,
  renew = 0,
  tick = 0,
  fade = 0,
  attempts = 0,
  chatId = 0,
  refreshId = 0;
let offset = 0,
  loaded = "",
  sourceId = 0,
  pendingSource = "",
  transfer: AbortController | undefined;
function fail(e: unknown) {
  if (roomLife.signal.aborted) return;
  error.value =
    e instanceof TypeError
      ? "连接失败，请检查网络后重试"
      : e instanceof Error
        ? e.message
        : String(e);
}
async function refresh() {
  const id = ++refreshId;
  loading.value = true;
  try {
    const rows = await api<Asset[]>(
      "assets",
      props.member,
      undefined,
      roomLife.signal,
    );
    if (id === refreshId) {
      const was = current.value?.transcode;
      assets.value = rows;
      if (
        was !== undefined &&
        was !== "ready" &&
        current.value?.transcode === "ready"
      )
        await loadSource(state.value.asset);
    }
  } catch (e) {
    if (id === refreshId) fail(e);
  } finally {
    if (id === refreshId) loading.value = false;
  }
}
function target() {
  const s = state.value;
  return (
    s.position +
    (s.playing ? (Math.max(0, Date.now() + offset - s.at) / 1000) * s.rate : 0)
  );
}
async function loadSource(id: string) {
  const n = ++sourceId;
  pendingSource = id;
  clearTimeout(renew);
  try {
    const result = await api<{ url: string; ttl: number }>(
      "assets/" + id + "/play",
      props.member,
      undefined,
      roomLife.signal,
    );
    if (n !== sourceId || id !== state.value.asset || !video.value) return;
    loaded = id;
    video.value.src = result.url;
    renew = window.setTimeout(
      () => loadSource(id),
      Math.max(1, result.ttl - 60) * 1000,
    );
  } catch (e) {
    if (n === sourceId) {
      fail(e);
      if (loaded === id && !roomLife.signal.aborted)
        renew = window.setTimeout(() => loadSource(id), 10000);
    }
  } finally {
    if (n === sourceId) pendingSource = "";
  }
}
async function align() {
  const v = video.value,
    s = state.value;
  if (!v || !s.asset || !online.value) return;
  if (loaded !== s.asset) {
    if (pendingSource !== s.asset) await loadSource(s.asset);
    return;
  }
  if (v.readyState < 1) return;
  const t = Math.min(
    target(),
    Number.isFinite(v.duration) ? v.duration : Infinity,
  );
  if (Math.abs(v.currentTime - t) > 0.45) v.currentTime = t;
  v.playbackRate = s.rate;
  if (!s.playing) {
    tapToPlay.value = false;
    v.pause();
  } else if (v.paused && !v.ended && !tapToPlay.value) {
    try {
      await v.play();
    } catch (e) {
      if (
        v === video.value &&
        e instanceof DOMException &&
        e.name === "NotAllowedError"
      )
        tapToPlay.value = true;
    }
  }
}
function send(payload: object) {
  if (ws?.readyState !== WebSocket.OPEN || !online.value) return false;
  ws.send(JSON.stringify(payload));
  return true;
}
function control(change: Partial<State>) {
  if (
    send({
      type: "control",
      state: { ...state.value, position: target(), ...change },
    })
  )
    syncing.value = true;
  reveal();
}
function connect() {
  const sock = new WebSocket(endpoint.replace(/^http/, "ws") + "/api/v1/live");
  ws = sock;
  sock.onopen = () =>
    sock.send(JSON.stringify({ token: props.member.token, presence: true }));
  sock.onmessage = async (ev) => {
    if (sock !== ws) return;
    const m = JSON.parse(ev.data);
    switch (m.type) {
      case "state": {
        const first = !online.value;
        phase.value = "online";
        syncing.value = false;
        attempts = 0;
        if (state.value.asset !== m.state.asset) {
          duration.value = 0;
          position.value = 0;
          tapToPlay.value = false;
          sourceId++;
          pendingSource = "";
          loaded = "";
          clearTimeout(renew);
          video.value?.pause();
        }
        offset = m.now - Date.now();
        state.value = m.state;
        if (m.message) error.value = m.message;
        if (first) void refresh();
        await nextTick();
        await align();
        if (sock === ws) reveal();
        break;
      }
      case "assets":
        void refresh();
        break;
      case "members":
        people.value = m.names;
        break;
      case "error":
        syncing.value = false;
        error.value = m.message;
        break;
      case "chat": {
        const id = ++chatId;
        bubbles.value.push({ id, text: m.name + " · " + m.text });
        const timer = window.setTimeout(() => {
          bubbles.value = bubbles.value.filter((b) => b.id !== id);
          timers.delete(timer);
        }, 7500);
        timers.add(timer);
        break;
      }
    }
  };
  sock.onclose = (e) => {
    if (sock !== ws) return;
    people.value = [];
    phase.value = "retrying";
    syncing.value = false;
    video.value?.pause();
    if (e.code === 4401) {
      emit("expired");
      return;
    }
    retry = window.setTimeout(connect, Math.min(1000 * 2 ** attempts++, 10000));
  };
}
function reveal() {
  hideControls.value = false;
  clearTimeout(fade);
  if (state.value.playing)
    fade = window.setTimeout(() => (hideControls.value = true), 2800);
}
function toggle() {
  if (!online.value) return;
  if (tapToPlay.value && state.value.playing && video.value) {
    video.value
      .play()
      .then(() => (tapToPlay.value = false))
      .catch(fail);
    return;
  }
  control({
    playing: video.value?.ended || !state.value.playing,
    ...(video.value?.ended ? { position: 0 } : {}),
  });
}
function stamp(n: number) {
  const sec = Math.floor(n || 0);
  return [Math.floor(sec / 60), String(sec % 60).padStart(2, "0")].join(":");
}
function chat() {
  if (text.value.trim() && send({ type: "chat", text: text.value.trim() }))
    text.value = "";
}
function pick() {
  picker.value?.click();
}
function picked(e: Event) {
  const input = e.target as HTMLInputElement,
    file = input.files?.[0];
  input.value = "";
  if (!file || uploading.value) return;
  if (!file.size || file.size > 8 * 1024 ** 3) {
    error.value = "请选择大小在 8 GiB 以内的非空视频";
    return;
  }
  selected.value = file;
  panel.value = null;
  void startUpload();
}
async function startUpload() {
  const file = selected.value;
  if (!file || uploading.value) return;
  const ctrl = new AbortController();
  transfer = ctrl;
  uploading.value = true;
  sent.value = 0;
  error.value = "";
  status.value = "";
  try {
    const id = await upload(
      file,
      props.member,
      (n) => (sent.value = n),
      ctrl.signal,
    );
    if (roomLife.signal.aborted) return;
    selected.value = undefined;
    status.value = "《" + file.name + "》已加入片单";
    await refresh();
    if (!state.value.asset && !roomLife.signal.aborted)
      control({ asset: id, position: 0, playing: false });
  } catch (e) {
    if (!ctrl.signal.aborted) fail(e);
  } finally {
    uploading.value = false;
  }
}
async function transcode(id: string) {
  if (requesting.value) return;
  requesting.value = id;
  try {
    await api("assets/" + id + "/transcode", props.member, {}, roomLife.signal);
    await refresh();
    status.value = "已请求兼容播放版本";
  } catch (e) {
    fail(e);
  } finally {
    requesting.value = "";
  }
}
function choose(id: string) {
  control({ asset: id, position: 0, playing: false });
  panel.value = null;
}
function invite() {
  copied.value = "";
  manualCopy.value = "";
  panel.value = "invite";
}
function inviteLink() {
  // Packaged clients may load from a file or a WebView's private origin.
  const packaged =
    (location.protocol !== "https:" && location.protocol !== "http:") ||
    (["tauri.localhost", "localhost"].includes(location.hostname) &&
      !location.port);
  const base = import.meta.env.VITE_INVITE_URL || (!packaged && location.href);
  if (!base) return "";
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    return "";
  }
  if (!["https:", "http:"].includes(url.protocol)) return "";
  url.search = "";
  url.hash = "";
  url.searchParams.set("room", props.member.invite);
  return url.href;
}
const link = inviteLink();
async function copy(asLink: boolean) {
  const value = asLink ? link : props.member.invite;
  try {
    await navigator.clipboard.writeText(value);
    copied.value = asLink ? "邀请链接已复制" : "房间码已复制";
    manualCopy.value = "";
  } catch {
    manualCopy.value = value;
    copied.value = "请选中并复制";
  }
}
async function fullscreen() {
  if (document.fullscreenElement) await document.exitFullscreen();
  else if (wide.value) wide.value = false;
  else if (stage.value?.requestFullscreen) {
    try {
      await stage.value.requestFullscreen();
    } catch {
      wide.value = true;
    }
  } else wide.value = true;
}
onMounted(() => {
  connect();
  let count = 0;
  tick = window.setInterval(() => {
    if (online.value) void align();
    if (
      ++count % 3 === 0 &&
      !loading.value &&
      assets.value.some((a) =>
        ["queued", "processing", "reserved"].includes(a.transcode),
      )
    )
      void refresh();
  }, 3000);
});
onUnmounted(() => {
  roomLife.abort();
  transfer?.abort();
  sourceId++;
  clearTimeout(renew);
  clearTimeout(retry);
  clearTimeout(fade);
  clearInterval(tick);
  timers.forEach(clearTimeout);
  const old = ws;
  ws = undefined;
  old?.close();
});
</script>
<template>
  <main class="wrap room">
    <header class="room-head">
      <div>
        <h1>{{ roomTitle }}</h1>
        <small
          class="live"
          :class="{ waiting: !online || syncing }"
          role="status"
          >{{ connection }}</small
        >
      </div>
      <button class="secondary" @click="invite">邀请朋友 ↗</button>
    </header>
    <div class="room-grid">
      <section>
        <div
          class="stage"
          ref="stage"
          :class="{ wide, hiddenUI: hideControls && !tapToPlay }"
          tabindex="0"
          @pointermove="reveal"
          @pointerdown="reveal"
          @focusin="reveal"
          @keydown="reveal"
        >
          <template v-if="state.asset">
            <video
              :key="state.asset"
              ref="video"
              playsinline
              @click="toggle"
              @loadedmetadata="
                duration = Number.isFinite(video?.duration)
                  ? video!.duration
                  : 0;
                align();
              "
              @timeupdate="position = video?.currentTime || 0"
              @ended="control({ playing: false, position: duration })"
              @error="error = '无法播放此片源，请检查网络或申请转码'"
            ></video>
            <span class="film-label">{{ current?.name || "房间片源" }}</span>
            <button
              v-if="tapToPlay"
              class="tap"
              :disabled="!online"
              @click="toggle"
            >
              点按开始本机播放
            </button>
            <div class="transport">
              <input
                aria-label="房间播放进度"
                type="range"
                min="0"
                :max="duration || 1"
                step=".1"
                :value="position"
                :disabled="!online || !duration"
                @change="
                  control({
                    position: Number(($event.target as HTMLInputElement).value),
                  })
                "
              />
              <div class="actions">
                <button :disabled="!online" @click="toggle">
                  {{ state.playing ? "暂停" : "播放" }}</button
                ><button
                  class="seek-step"
                  :disabled="!online"
                  @click="control({ position: Math.max(0, target() - 10) })"
                >
                  −10秒</button
                ><span class="time"
                  >{{ stamp(position) }} / {{ stamp(duration) }}</span
                ><button
                  class="seek-step"
                  :disabled="!online || !duration"
                  @click="
                    control({ position: Math.min(duration, target() + 10) })
                  "
                >
                  +10秒</button
                ><select
                  aria-label="房间播放倍速"
                  :value="state.rate"
                  :disabled="!online"
                  @change="
                    control({
                      rate: Number(($event.target as HTMLSelectElement).value),
                    })
                  "
                >
                  <option v-for="n in [0.5, 1, 1.25, 1.5, 2]" :value="n">
                    {{ n }}×
                  </option></select
                ><button @click="fullscreen().catch(fail)">
                  {{ wide ? "退出影院" : "全屏" }}
                </button>
              </div>
            </div>
          </template>
          <div v-else class="empty-stage">
            <i aria-hidden="true">▷</i>
            <h2>等待放映</h2>
            <p>为房间选一部影片。</p>
            <button class="primary" @click="panel = 'sources'">选择片源</button>
          </div>
          <div
            v-for="b in bubbles"
            :key="b.id"
            class="bullet"
            :style="{ top: 8 + (b.id % 5) * 12 + '%' }"
          >
            {{ b.text }}
          </div>
        </div>
        <div class="interact">
          <button :disabled="!online" @click="panel = 'people'">
            在线成员 · {{ people.length }}</button
          ><button class="mobile-sources secondary" @click="panel = 'sources'">
            房间片源
          </button>
        </div>
        <div class="transfer" v-if="selected">
          <strong>{{ selected.name }}</strong
          ><progress :value="sent" :max="selected.size"></progress
          ><small
            >{{
              uploading
                ? sent === selected.size
                  ? "正在确认"
                  : "正在上传"
                : "上传已暂停"
            }}
            · {{ Math.floor((sent / selected.size) * 100) }}%</small
          ><button v-if="uploading" @click="transfer?.abort()">暂停</button
          ><button v-else @click="startUpload">继续上传</button>
        </div>
        <form class="chat" @submit.prevent="chat">
          <input
            v-model="text"
            aria-label="弹幕内容"
            maxlength="200"
            placeholder="发一条弹幕…"
          /><button class="primary" :disabled="!online || !text.trim()">
            发送
          </button>
        </form>
        <small v-if="!online">连接恢复后将对齐房间进度。</small>
        <p role="status">{{ status }}</p>
      </section>
      <aside>
        <h2>房间片源</h2>
        <SourceList
          :assets="assets"
          :active="state.asset"
          :online="online"
          :loading="loading"
          :uploading="uploading"
          :requesting="requesting"
          @pick="pick"
          @select="choose"
          @refresh="refresh"
          @transcode="transcode"
        />
      </aside>
    </div>
    <input
      hidden
      ref="picker"
      type="file"
      accept="video/*,.mkv"
      @change="picked"
    />
    <div class="feedback" v-if="error" role="alert">
      {{ error }} <button @click="error = ''">关闭</button>
    </div>
    <DialogPanel
      v-if="panel"
      :title="
        panel === 'invite'
          ? '邀请朋友'
          : panel === 'people'
            ? '在线成员'
            : '房间片源'
      "
      @close="panel = null"
    >
      <template v-if="panel === 'invite'"
        ><div class="pass">
          <div class="pass-art"></div>
          <div class="ticket">
            <strong>{{ roomTitle }}</strong
            ><small>房间码</small
            ><b class="pass-code">{{
              props.member.invite.match(/.{1,4}/g)?.join(" ")
            }}</b>
          </div>
        </div>
        <div class="actions">
          <button class="primary" @click="copy(false)">复制房间码</button
          ><button v-if="link" class="secondary" @click="copy(true)">
            复制链接
          </button>
        </div>
        <p role="status">{{ copied }}</p>
        <input
          v-if="manualCopy"
          aria-label="手动复制邀请"
          readonly
          :value="manualCopy"
          @focus="($event.target as HTMLInputElement).select()"
      /></template>
      <ul v-else-if="panel === 'people'" class="people">
        <li v-for="(p, i) in people" :key="i">
          <span class="avatar">{{ p.slice(0, 1) }}</span
          >{{ p }}
        </li>
        <li v-if="!online">正在重新连接…</li>
      </ul>
      <SourceList
        v-else
        :assets="assets"
        :active="state.asset"
        :online="online"
        :loading="loading"
        :uploading="uploading"
        :requesting="requesting"
        @pick="pick"
        @select="choose"
        @refresh="refresh"
        @transcode="transcode"
      />
      <p v-if="panel === 'sources' && error" class="error" role="alert">
        {{ error }}
      </p>
    </DialogPanel>
  </main>
</template>
