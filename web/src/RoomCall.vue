<script setup lang="ts">
import { computed, ref, shallowRef, watch } from "vue";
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
const emit = defineEmits<{ ready: []; devices: [state: CallDevices | null] }>();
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
  { id: string; track: Track; label: string; local: boolean }[]
>([]);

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
    r.on(RoomEvent.TrackPublished, subscribe)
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
    <div v-if="tracks.length" class="call-tracks">
      <CallTrack
        v-for="item in tracks"
        :key="item.id"
        :track="item.track"
        :label="item.label"
        :local="item.local"
      />
    </div>
  </Teleport>
</template>

<style scoped>
.call-controls,
.call-tracks {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
}
.call-controls { justify-content: flex-end; }
.call-tracks { margin-bottom: .65rem; }
.camera-tile {
  margin-top: 0.5rem;
}
</style>
