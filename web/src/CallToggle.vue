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
  disabledReason?: string;
}>();
const control = computed(() => controls[props.kind]);
const label = computed(() => {
  if (props.disabledReason) return control.value.enable + "（" + props.disabledReason + "）";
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
    :aria-pressed="!disabledReason && active"
    :disabled="!!disabledReason || !!blocked || unavailable"
  >
    <component :is="active && !disabledReason ? control.on : control.off" aria-hidden="true" />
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
  width: 32px;
  height: 32px;
  padding: 0;
  color: var(--muted);
}
.call-toggle::before {
  content: "";
  position: absolute;
  width: 30px;
  height: 30px;
  border-radius: 8px;
}
.call-toggle[aria-pressed="true"] {
  color: var(--accent);
}
.call-toggle[aria-pressed="true"]::before {
  background: var(--soft);
}
.call-toggle:enabled:hover::before {
  box-shadow: inset 0 0 0 1px var(--line);
}
.call-toggle:disabled { cursor: not-allowed; }
.call-toggle > svg {
  position: relative;
  width: 17px;
  height: 17px;
}
@media (pointer: coarse), (max-width: 680px) {
  .call-toggle {
    width: 44px;
    height: 44px;
  }
}
.indicator {
  position: absolute;
  left: calc(50% + 2px);
  top: calc(50% + 2px);
  display: grid;
  place-items: center;
  width: 13px;
  height: 13px;
  border-radius: 50%;
  background: var(--card);
  color: var(--ink);
}
.indicator svg {
  width: 10px;
  height: 10px;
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
