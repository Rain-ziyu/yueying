<script setup lang="ts">
import { computed, ref, shallowRef, watch } from "vue";
import {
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
import CallTrack from "./CallTrack.vue";

const props = defineProps<{
  identity: string;
  ticket: string;
  micAllowed: boolean;
  cameraAllowed: boolean;
}>();
const emit = defineEmits<{ ready: [] }>();
const room = shallowRef<Room>();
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
const tracks = shallowRef<
  { id: string; track: Track; label: string; local: boolean }[]
>([]);

function refreshTracks(r: Room) {
  if (room.value !== r) return;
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
    failed.value = false;
    status.value = "正在连接通话…";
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
      const allows = (s: Track.Source) =>
        !!grants?.canPublish &&
        grants.canPublishSources.includes(Track.sourceToProto(s));
      mediaMic.value = allows(Track.Source.Microphone);
      mediaCamera.value = allows(Track.Source.Camera);
      if (grants?.canSubscribe) {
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
      .on(RoomEvent.Reconnecting, () => {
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
  <section class="room-call" aria-label="房间通话">
    <div class="call-controls">
      <button
        class="invite-link"
        :aria-pressed="mic"
        :disabled="!micAllowed || !mediaMic"
        @click="micWanted = !micWanted"
      >
        {{
          !micAllowed
            ? "已禁言"
            : micPending
              ? "取消开启麦克风"
              : mic
                ? "关闭麦克风"
                : "开启麦克风"
        }}
      </button>
      <button
        class="invite-link"
        :aria-pressed="speaker"
        @click="speaker = !speaker"
      >
        {{ speaker ? "关闭语音扬声器" : "开启语音扬声器" }}
      </button>
      <button
        class="invite-link"
        :disabled="!cameraAllowed || !mediaCamera"
        :aria-pressed="camera"
        @click="cameraWanted = !cameraWanted"
      >
        {{
          !cameraAllowed
            ? "摄像头未授权"
            : cameraPending
              ? "取消开启摄像头"
              : camera
                ? "关闭摄像头"
                : "开启摄像头"
        }}
      </button>
      <button
        class="invite-link"
        :aria-pressed="showCameras"
        @click="showCameras = !showCameras"
      >
        {{ showCameras ? "暂停接收画面" : "接收成员画面" }}
      </button>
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
    </div>
    <div class="call-tracks">
      <CallTrack
        v-for="item in tracks"
        :key="item.id"
        :track="item.track"
        :label="item.label"
        :local="item.local"
      />
    </div>
  </section>
</template>

<style scoped>
.call-controls,
.call-tracks {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
}
.room-call {
  margin: 0.6rem 0 1rem;
}
.camera-tile {
  margin-top: 0.5rem;
}
</style>
