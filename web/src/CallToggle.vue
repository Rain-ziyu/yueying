<script setup lang="ts">
import { computed } from "vue";
import {
  LoaderCircle,
  LockKeyhole,
  Mic,
  MicOff,
  MonitorOff,
  MonitorPlay,
  Video,
  VideoOff,
  Volume2,
  VolumeX,
} from "@lucide/vue";

const controls = {
  mic: { on: Mic, off: MicOff, enable: "开启麦克风", disable: "关闭麦克风" },
  speaker: {
    on: Volume2,
    off: VolumeX,
    enable: "开启语音扬声器",
    disable: "关闭语音扬声器",
  },
  camera: {
    on: Video,
    off: VideoOff,
    enable: "开启摄像头",
    disable: "关闭摄像头",
  },
  receiveVideo: {
    on: MonitorPlay,
    off: MonitorOff,
    enable: "接收成员画面",
    disable: "暂停接收画面",
  },
};
const props = defineProps<{
  kind: keyof typeof controls;
  active: boolean;
  pending?: boolean;
  blocked?: string;
  unavailable?: boolean;
}>();
const control = computed(() => controls[props.kind]);
const label = computed(() => {
  if (props.blocked) return props.blocked;
  if (props.pending) return "取消" + control.value.enable;
  return props.active ? control.value.disable : control.value.enable;
});
</script>

<template>
  <button
    type="button"
    class="call-toggle"
    :aria-label="label"
    :title="label"
    :aria-pressed="active"
    :disabled="!!blocked || unavailable"
  >
    <component :is="active ? control.on : control.off" aria-hidden="true" />
    <span v-if="blocked || pending" class="indicator" aria-hidden="true">
      <LockKeyhole v-if="blocked" />
      <LoaderCircle v-else class="spinner" />
    </span>
  </button>
</template>

<style scoped>
.call-toggle {
  position: relative;
  flex: none;
  display: inline-grid;
  place-items: center;
  width: 44px;
  height: 44px;
  padding: 0;
  border: 1px solid var(--line);
  border-radius: 13px;
  background: var(--card);
  color: var(--muted);
}
.call-toggle[aria-pressed="true"] {
  background: var(--soft);
  color: var(--accent);
  border-color: color-mix(in srgb, var(--accent) 36%, var(--line));
}
.call-toggle:enabled:hover {
  border-color: var(--accent);
}
.call-toggle > svg {
  width: 21px;
  height: 21px;
}
.indicator {
  position: absolute;
  right: 1px;
  bottom: 1px;
  display: grid;
  place-items: center;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--card);
  color: var(--ink);
}
.indicator svg {
  width: 12px;
  height: 12px;
  stroke-width: 2;
}
@media (prefers-reduced-motion: no-preference) {
  .spinner {
    animation: call-spin 1s linear infinite;
  }
  @keyframes call-spin {
    to {
      transform: rotate(360deg);
    }
  }
}
</style>
