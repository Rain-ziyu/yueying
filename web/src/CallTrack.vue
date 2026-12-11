<script setup lang="ts">
import { ref, watchPostEffect } from "vue";
import { Track } from "livekit-client";

const props = defineProps<{
  track: Track;
  label: string;
  local?: boolean;
  speaking?: boolean;
}>();
const el = ref<HTMLMediaElement>();
const expanded = ref(false);
watchPostEffect((cleanup) => {
  const track = props.track,
    element = el.value;
  if (!element) return;
  track.attach(element);
  cleanup(() => track.detach(element));
});
</script>

<template>
  <audio v-if="track.kind === Track.Kind.Audio" ref="el" autoplay />
  <button
    v-else
    class="camera-tile"
    :class="{ expanded, speaking: props.speaking }"
    :aria-pressed="expanded"
    :aria-label="(expanded ? '缩小' : '放大') + label + '的画面'"
    @click="expanded = !expanded"
  >
    <video ref="el" autoplay playsinline muted></video>
    <span class="tile-name">{{ label }}{{ local ? " · 我" : "" }}</span>
  </button>
</template>
