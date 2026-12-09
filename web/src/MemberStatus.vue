<script setup lang="ts">
import { computed } from "vue";
import { Mic, MicOff, Video, VideoOff, Volume2, VolumeX } from "@lucide/vue";
import type { CallDevices } from "./rooms";

const props = defineProps<{ rtt: number | null; devices?: CallDevices }>();
const bars = computed(() => props.rtt == null ? 0 : props.rtt < 100 ? 4 : props.rtt < 200 ? 3 : props.rtt < 400 ? 2 : 1);
const latencyLabel = computed(() => props.rtt == null ? "网络延迟待测" : `到房间服务器的延迟 ${props.rtt} 毫秒`);
const deviceIcons = [
  { key: "mic", label: "麦克风", on: Mic, off: MicOff },
  { key: "camera", label: "摄像头", on: Video, off: VideoOff },
  { key: "speaker", label: "语音扬声器", on: Volume2, off: VolumeX },
] as const;
function describe(label: string, enabled?: boolean) {
  return label + (enabled === undefined ? "状态待确认" : enabled ? "已开启" : "已关闭");
}
</script>
<template>
  <span class="member-status">
    <span class="latency" :class="{ measured: rtt != null }" role="img" :aria-label="latencyLabel" :title="latencyLabel">
      <span class="signal-bars" aria-hidden="true">
        <i v-for="bar in 4" :key="bar" :class="{ lit: bar <= bars }" :style="{ height: (bar * 2 + 2) + 'px' }"></i>
      </span>
      <span>{{ rtt == null ? '待测' : rtt + ' ms' }}</span>
    </span>
    <span class="device-icons">
      <span v-for="d in deviceIcons" :key="d.key" role="img" :class="[d.key, { active: props.devices?.[d.key], unknown: !props.devices }]"
        :aria-label="describe(d.label, props.devices?.[d.key])" :title="describe(d.label, props.devices?.[d.key])">
        <component :is="props.devices?.[d.key] === false ? d.off : d.on" aria-hidden="true" />
      </span>
    </span>
  </span>
</template>
<style scoped>
.member-status { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 5px 9px; font-size: 12px; line-height: 1.3; }
.mini-member .member-status { flex-direction: column; }
.latency, .device-icons, .device-icons > span { display: inline-flex; align-items: center; }
.latency { gap: 4px; color: var(--muted); white-space: nowrap; font-variant-numeric: tabular-nums; }
.latency.measured { color: var(--room-signal); }
.signal-bars { height: 11px; display: inline-flex; align-items: end; gap: 1px; }
.signal-bars i { width: 2px; border-radius: 1px; background: currentColor; opacity: .24; }
.signal-bars i.lit { opacity: 1; }
.device-icons { gap: 4px; color: var(--muted); }
.device-icons svg { width: 15px; height: 15px; stroke-width: 1.8; }
.device-icons .active.mic { color: var(--room-signal); }
.device-icons .active.camera { color: var(--room-coral); }
.device-icons .active.speaker { color: var(--room-blue); }
.device-icons .unknown { opacity: .5; }
@media (prefers-reduced-motion: no-preference) {
  .device-icons > span, .signal-bars i { transition: color .16s, opacity .16s; }
}
</style>
