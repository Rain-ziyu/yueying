<script setup lang="ts">
import { computed } from "vue";
import { Mic, MicOff, Video, VideoOff, Volume2, VolumeX } from "@lucide/vue";
import RoomAvatar from "./RoomAvatar.vue";
import type { CallDevices } from "./rooms";

const props = defineProps<{ name: string; src?: string; rtt: number | null; devices?: CallDevices }>();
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
  <span class="member-portrait">
    <RoomAvatar :name="name" :src="src" />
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
.member-portrait {
  position: relative;
  display: block;
  flex: none;
  width: var(--avatar-size, 64px);
  aspect-ratio: 1;
  --badge-ring: color-mix(in srgb, var(--room-sea) 22%, var(--card));
}
.room-avatar {
  display: grid; width: 100%; height: 100%;
  border: 2px solid var(--card);
  box-shadow: 0 0 0 1px var(--badge-ring);
  font-size: calc(var(--avatar-size, 64px) * .34);
}
.latency, .device-icons > span {
  position: absolute; display: inline-flex; align-items: center; justify-content: center;
  background: var(--card); border: 1px solid var(--badge-ring);
}
.latency {
  top: 0; left: 50%; transform: translate(-50%, -100%);
  gap: 3px; padding: 2px 5px; border-radius: 20px;
  font: 600 10px/1.2 var(--sans); font-variant-numeric: tabular-nums;
  white-space: nowrap; color: var(--muted);
}
.latency.measured { color: var(--room-signal); }
.signal-bars { height: 11px; display: inline-flex; align-items: end; gap: 1px; }
.signal-bars i { width: 2px; border-radius: 1px; background: currentColor; opacity: .24; }
.signal-bars i.lit { opacity: 1; }
.device-icons > span {
  width: var(--badge-size, 19px); aspect-ratio: 1; border-radius: 50%;
  transform: translate(-50%, -50%); color: var(--muted);
}
.device-icons .mic { left: 88%; top: 17%; }
.device-icons .camera { left: 100%; top: 50%; }
.device-icons .speaker { left: 88%; top: 83%; }
.device-icons svg { width: 68%; height: 68%; stroke-width: 2; }
.device-icons .active { color: var(--room-sea); background: color-mix(in srgb, var(--room-sea) 10%, var(--card)); }
.device-icons .unknown { border-style: dashed; }
@media (prefers-reduced-motion: no-preference) {
  .device-icons > span, .signal-bars i { transition: color .16s, opacity .16s; }
}
</style>
