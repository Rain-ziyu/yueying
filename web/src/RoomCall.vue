<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import {
  ConnectionState,
  Room,
  RoomEvent,
  Track,
  AudioPresets,
  VideoPresets,
  createLocalAudioTrack,
  createLocalVideoTrack,
  type LocalTrack,
  type RemoteTrackPublication,
} from "livekit-client";
import { endpoint } from "./api";
import type { CallDevices } from "./rooms";
import { ChevronLeft, ChevronRight, GripVertical } from "@lucide/vue";
import CallToggle from "./CallToggle.vue";
import CallTrack from "./CallTrack.vue";

const props = defineProps<{
  roomConnected: boolean;
  voiceOnly: boolean;
  identity: string;
  ticket: string;
  micAllowed: boolean;
  cameraAllowed: boolean;
}>();
const emit = defineEmits<{ ready: []; devices: [state: CallDevices | null]; speakers: [names: string[]] }>();
const room = shallowRef<Room>();
const callReady = ref(false);
const disabledReason = computed(() => {
  if (!props.roomConnected) return "等待房间连接";
  if (props.voiceOnly) return "当前房间仅支持语音";
  if (!callReady.value) return "等待通话连接";
});
const reconnect = ref(0),
  failed = ref(false),
  status = ref("正在连接通话…");
const micWanted = ref(true),
  cameraWanted = ref(false),
  speaker = ref(true),
  showCameras = ref(true);
const mic = ref(false),
  camera = ref(false),
  micPending = ref(false),
  cameraPending = ref(false);
const mediaMic = ref(false),
  mediaCamera = ref(false),
  needsGesture = ref(false);
const micError = ref(""),
  cameraError = ref("");
watch([callReady, mic, camera, speaker, needsGesture], () => {
  emit("devices", callReady.value ? {
    mic: mic.value, camera: camera.value, speaker: speaker.value && !needsGesture.value,
  } : null);
});
const tracks = shallowRef<
  { id: string; track: Track; label: string; local: boolean; video: boolean }[]
>([]);
// 浮窗：说话人、收起、窄屏只留一个气泡
const speakers = shallowRef<Set<string>>(new Set());
const collapsed = ref(false);
const narrow = ref(typeof matchMedia !== "undefined" && matchMedia("(max-width: 620px)").matches);
const videoTracks = computed(() => {
  const list = tracks.value.filter((item) => item.video);
  return [
    ...list.filter((item) => speakers.value.has(item.label)),
    ...list.filter((item) => !speakers.value.has(item.label)),
  ];
});
const visibleTracks = computed(() => videoTracks.value.slice(0, narrow.value ? 1 : 3));
const hidden = computed(() => videoTracks.value.length - visibleTracks.value.length);
const audioTracks = computed(() => tracks.value.filter((item) => !item.video));

function refreshTracks(r: Room) {
  if (room.value !== r) return;
  const published = (source: Track.Source) => {
    const pub = r.localParticipant.getTrackPublication(source);
    return !!pub && !pub.isMuted && pub.track?.mediaStreamTrack.readyState === "live";
  };
  mic.value = published(Track.Source.Microphone);
  camera.value = published(Track.Source.Camera);
  const list: typeof tracks.value = [];
  for (const p of [r.localParticipant, ...r.remoteParticipants.values()]) {
    const local = p === r.localParticipant;
    for (const pub of p.trackPublications.values()) {
      if (!pub.track || pub.isMuted) continue;
      if (pub.kind === Track.Kind.Audio && (local || !speaker.value)) continue;
      if (!local && pub.kind === Track.Kind.Video && !showCameras.value)
        continue;
      list.push({
        id: pub.trackSid,
        label: p.name || "成员",
        track: pub.track,
        local,
        video: pub.kind === Track.Kind.Video,
      });
    }
  }
  tracks.value = list;
}
function subscribe(pub: RemoteTrackPublication) {
  pub.setSubscribed(
    pub.kind === Track.Kind.Audio ? speaker.value : showCameras.value,
  );
}
function syncSubscriptions(r: Room) {
  for (const p of r.remoteParticipants.values()) {
    for (const pub of p.trackPublications.values()) subscribe(pub);
  }
  refreshTracks(r);
}
watch([speaker, showCameras], () => {
  if (room.value) syncSubscriptions(room.value);
});
watch(
  () => props.cameraAllowed,
  (allowed) => {
    if (!allowed) cameraWanted.value = false;
  },
);

watch(
  [() => props.ticket, reconnect],
  async ([ticket], _, cleanup) => {
    callReady.value = false;
    failed.value = false;
    status.value = ticket ? "正在连接通话…" : "";
    tracks.value = [];
    needsGesture.value = mediaMic.value = mediaCamera.value = false;
    if (!ticket) return;
    const r = new Room({
      adaptiveStream: true,
      dynacast: true,
      publishDefaults: {
        audioPreset: AudioPresets.speech,
        dtx: true,
        red: true,
        simulcast: true,
        videoCodec: "vp8",
        videoSimulcastLayers: [VideoPresets.h180, VideoPresets.h360],
      },
    });
    room.value = r;
    cleanup(() => {
      room.value = undefined;
      r.removeAllListeners();
      void r.disconnect().catch(() => {});
    });
    function permissions() {
      const grants = r.localParticipant.permissions;
      callReady.value = r.state === ConnectionState.Connected && !!grants?.canSubscribe;
      const allows = (s: Track.Source) =>
        !!grants?.canPublish &&
        grants.canPublishSources.includes(Track.sourceToProto(s));
      mediaMic.value = allows(Track.Source.Microphone);
      mediaCamera.value = allows(Track.Source.Camera);
      if (callReady.value) {
        status.value = "";
        syncSubscriptions(r);
      }
    }
    // Some SDK events fire before the publication map is updated.
    const refresh = () => queueMicrotask(() => refreshTracks(r));
    r.on(RoomEvent.ActiveSpeakersChanged, (list) => {
      const names = list.map((p) => p.name).filter((name): name is string => !!name);
      speakers.value = new Set(names);
      emit("speakers", names);
    })
      .on(RoomEvent.TrackPublished, subscribe)
      .on(RoomEvent.TrackSubscribed, refresh)
      .on(RoomEvent.TrackUnsubscribed, refresh)
      .on(RoomEvent.TrackUnpublished, refresh)
      .on(RoomEvent.TrackMuted, refresh)
      .on(RoomEvent.TrackUnmuted, refresh)
      .on(RoomEvent.LocalTrackPublished, refresh)
      .on(RoomEvent.LocalTrackUnpublished, refresh)
      .on(RoomEvent.ParticipantDisconnected, refresh)
      .on(RoomEvent.ParticipantPermissionsChanged, (_, participant) => {
        if (participant === r.localParticipant) permissions();
      })
      .on(RoomEvent.AudioPlaybackStatusChanged, () => {
        needsGesture.value = !r.canPlaybackAudio;
      })
      .on(RoomEvent.ConnectionStateChanged, (state) => {
        if (state !== ConnectionState.Connected) callReady.value = false;
        if (state === ConnectionState.Reconnecting || state === ConnectionState.SignalReconnecting)
          status.value = "通话重连中…";
      })
      .on(RoomEvent.Reconnected, () => {
        emit("ready");
        permissions();
      })
      .on(RoomEvent.Disconnected, () => {
        mediaMic.value = mediaCamera.value = false;
        tracks.value = [];
        status.value = "通话连接已断开";
        failed.value = true;
      });
    try {
      // The server exchanges this socket-bound ticket for a fresh SFU join grant.
      await r.connect(endpoint + "/api/v1/media/" + props.identity, ticket, {
        autoSubscribe: false,
      });
      if (room.value !== r) {
        await r.disconnect();
        return;
      }
      emit("ready");
      permissions();
      syncSubscriptions(r);
    } catch {
      if (room.value !== r) return;
      status.value = "无法连接通话服务";
      failed.value = true;
    }
  },
  { immediate: true },
);

function capture(source: Track.Source.Microphone | Track.Source.Camera) {
  const audio = source === Track.Source.Microphone;
  const wanted = audio ? micWanted : cameraWanted,
    active = audio ? mic : camera;
  const pending = audio ? micPending : cameraPending,
    error = audio ? micError : cameraError;
  const allowed = computed(() =>
    audio
      ? props.micAllowed && mediaMic.value
      : props.cameraAllowed && mediaCamera.value,
  );
  watch(
    [room, wanted, allowed],
    async ([r, want, may], _, cleanup) => {
      active.value = pending.value = false;
      error.value = "";
      if (!r || !want || !may) return;
      let cancelled = false,
        track: LocalTrack | undefined;
      cleanup(() => {
        cancelled = true;
        if (track) {
          track.stop();
          void r.localParticipant.unpublishTrack(track).catch(() => {});
        }
      });
      pending.value = true;
      try {
        track = audio
          ? await createLocalAudioTrack({
              channelCount: 1,
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            })
          : await createLocalVideoTrack({
              resolution: VideoPresets.h720.resolution,
              facingMode: "user",
            });
        if (cancelled) {
          track.stop();
          return;
        }
        await r.localParticipant.publishTrack(track, { source });
        if (cancelled) {
          await r.localParticipant.unpublishTrack(track);
          return;
        }
        active.value = true;
        refreshTracks(r);
      } catch {
        track?.stop();
        if (!cancelled) {
          wanted.value = false;
          error.value = audio
            ? "麦克风未能开启，请检查设备权限"
            : "摄像头未能开启，请检查设备权限";
        }
      } finally {
        if (!cancelled) pending.value = false;
      }
    },
    { flush: "sync" },
  );
}
capture(Track.Source.Microphone);
capture(Track.Source.Camera);
// —— 浮窗拖动：挂到页面层的 #room-camera-tracks 上，可在整页内移动 ——
const DOCK_KEY = "yueying:call-dock";
let dockWired = false;
let dockPos: { x: number; y: number } | null = null;
let drag: { px: number; py: number; ox: number; oy: number } | null = null;
function dockHost() {
  return document.getElementById("room-camera-tracks");
}
function shell() {
  return document.querySelector<HTMLElement>(".app-shell");
}
function clampDock(host: HTMLElement, pos: { x: number; y: number }) {
  const box = shell()?.getBoundingClientRect();
  const rect = host.getBoundingClientRect();
  if (!box) return pos;
  return {
    x: Math.max(6, Math.min(pos.x, box.width - rect.width - 6)),
    y: Math.max(6, Math.min(pos.y, box.height - rect.height - 6)),
  };
}
function placeDock(host: HTMLElement, pos: { x: number; y: number } | null) {
  if (!pos) {
    const player = document.querySelector<HTMLElement>(".player");
    const box = shell()?.getBoundingClientRect();
    if (!player || !box) return;
    const stage = player.getBoundingClientRect();
    const rect = host.getBoundingClientRect();
    pos = { x: stage.right - box.left - rect.width - 12, y: stage.top - box.top + 12 };
  }
  const next = clampDock(host, pos);
  host.style.left = next.x + "px";
  host.style.top = next.y + "px";
  return next;
}
function saveDock() {
  if (dockPos) localStorage.setItem(DOCK_KEY, JSON.stringify(dockPos));
}
function wireDock() {
  const host = dockHost();
  if (!host) return;
  const saved = localStorage.getItem(DOCK_KEY);
  if (saved) {
    try { dockPos = JSON.parse(saved); } catch { dockPos = null; }
  }
  dockPos = placeDock(host, dockPos) ?? null;
  if (dockWired) return;
  dockWired = true;
  host.addEventListener("pointerdown", (e) => {
    const grip = (e.target as HTMLElement).closest("[data-dock-grip]");
    if (!grip || !shell()) return;
    e.preventDefault();
    try { (grip as HTMLElement).setPointerCapture(e.pointerId); } catch { /* 合成事件 */ }
    const box = shell()!.getBoundingClientRect();
    const rect = host.getBoundingClientRect();
    drag = { px: e.clientX, py: e.clientY, ox: rect.left - box.left, oy: rect.top - box.top };
    host.classList.add("dragging");
  });
  host.addEventListener("pointermove", (e) => {
    if (!drag) return;
    dockPos = placeDock(host, { x: drag.ox + e.clientX - drag.px, y: drag.oy + e.clientY - drag.py }) ?? null;
  });
  const end = () => {
    if (!drag) return;
    drag = null;
    host.classList.remove("dragging");
    saveDock();
  };
  host.addEventListener("pointerup", end);
  host.addEventListener("pointercancel", end);
  host.addEventListener("dblclick", (e) => {
    if (!(e.target as HTMLElement).closest("[data-dock-grip]")) return;
    localStorage.removeItem(DOCK_KEY);
    dockPos = placeDock(host, null) ?? null;
  });
  window.addEventListener("resize", () => {
    if (dockPos) dockPos = placeDock(host, dockPos) ?? null;
  });
  matchMedia("(max-width: 620px)").addEventListener("change", (event) => {
    narrow.value = event.matches;
  });
}
watch(
  () => videoTracks.value.length,
  async (count) => {
    if (!count) return;
    await nextTick();
    wireDock();
  },
  { flush: "post" },
);
onBeforeUnmount(() => {
  dockWired = false;
});

function resumeAudio() {
  void room.value?.startAudio().catch(() => {
    needsGesture.value = true;
  });
}
</script>

<template>
  <Teleport defer to="#room-call-tools">
    <div class="call-controls">
      <slot name="audio">
        <CallToggle
          kind="mic"
          :active="mic"
          :pending="micPending"
          :disabled-reason="disabledReason"
          :blocked="!disabledReason && !micAllowed ? '已禁言' : undefined"
          :unavailable="!mediaMic"
          @click="micWanted = !micWanted"
        />
        <CallToggle
          kind="speaker"
          :active="speaker"
          :disabled-reason="disabledReason"
          @click="speaker = !speaker"
        />
      </slot>
      <CallToggle
        kind="camera"
        :active="camera"
        :pending="cameraPending"
        :disabled-reason="disabledReason"
        :blocked="!disabledReason && !cameraAllowed ? '摄像头未授权' : undefined"
        :unavailable="!mediaCamera"
        @click="cameraWanted = !cameraWanted"
      />
      <CallToggle
        kind="receiveVideo"
        :active="showCameras"
        :disabled-reason="disabledReason"
        @click="showCameras = !showCameras"
      />
    </div>
  </Teleport>
  <Teleport defer to="#room-call-status">
    <button
      v-if="needsGesture && speaker"
      class="invite-link"
      @click="resumeAudio"
    >
      播放房间语音
    </button>
    <small v-if="status || micError || cameraError" role="status">{{
      [status, micError, cameraError].filter(Boolean).join(" · ")
    }}</small>
    <button v-if="failed" class="invite-link" @click="reconnect++">
      重新连接通话
    </button>
  </Teleport>
  <Teleport defer to="#room-camera-tracks">
    <div v-if="tracks.length" class="call-tracks" :class="{ collapsed, 'audio-only': !videoTracks.length }">
      <template v-if="videoTracks.length">
        <div class="dock-tools">
          <button class="dock-grip" data-dock-grip aria-label="拖动浮窗" title="按住拖到页面任意位置，双击复位"><GripVertical /></button>
          <button class="dock-fold" :aria-pressed="collapsed" :aria-label="collapsed ? '展开画面' : '收起画面'" @click="collapsed = !collapsed">
            <ChevronLeft v-if="collapsed" /><ChevronRight v-else />
          </button>
        </div>
        <div class="dock-tiles">
          <CallTrack
            v-for="item in visibleTracks"
            :key="item.id"
            :track="item.track"
            :label="item.label"
            :local="item.local"
            :speaking="speakers.has(item.label)"
          />
          <button v-if="hidden > 0" class="dock-more" :aria-label="'还有 ' + hidden + ' 人出镜'">+{{ hidden }}<small>出镜</small></button>
        </div>
      </template>
      <CallTrack
        v-for="item in audioTracks"
        :key="item.id"
        :track="item.track"
        :label="item.label"
        :local="item.local"
      />
    </div>
  </Teleport>
</template>

<style scoped>
.call-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 0.5rem;
}
.call-tracks { display: flex; flex-direction: column; align-items: flex-end; gap: 6px; }
/* 只有声音、没人开摄像头时，浮窗只留一个不可见的音频容器 */
.call-tracks.audio-only { position: absolute; width: 1px; height: 1px; overflow: hidden; opacity: 0; pointer-events: none; }
.dock-tools { display: flex; gap: 3px; padding: 2px; border-radius: 999px; background: rgb(12 17 21 / 0.72); }
.dock-tools button { display: grid; place-items: center; width: 24px; height: 24px; padding: 0; border-radius: 50%; color: #fffdf8; }
.dock-tools button:hover { background: rgb(255 255 255 / 0.18); }
.dock-tools svg { width: 14px; height: 14px; }
.dock-grip { cursor: grab; touch-action: none; }
.call-tracks.dragging .dock-grip { cursor: grabbing; }
.dock-tiles { display: flex; flex-direction: column; align-items: flex-end; gap: 8px; }
.dock-more {
  display: grid; place-items: center; width: 50px; padding: 7px 0;
  border: 1px solid rgb(255 255 255 / 0.55); border-radius: 13px;
  background: rgb(12 17 21 / 0.72); color: #fffdf8;
  font-weight: 650; font-size: 13px; line-height: 1.2;
}
.dock-more small { font-size: 10px; font-weight: 500; opacity: 0.8; }
</style>
