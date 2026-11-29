<script setup lang="ts">
import { ref, watchPostEffect } from "vue";
import { Track } from "livekit-client";

const props = defineProps<{ track: Track; label: string; local?: boolean }>();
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
    :class="{ expanded }"
    :aria-pressed="expanded"
    :aria-label="(expanded ? '缩小' : '放大') + label + '的画面'"
    @click="expanded = !expanded"
  >
    <video ref="el" autoplay playsinline muted></video>
    <span>{{ label }}{{ local ? " · 我" : "" }}</span>
  </button>
</template>

<style scoped>
.camera-tile {
  width: min(10rem, 45%);
  padding: 0;
  position: relative;
  overflow: hidden;
  border-radius: 0.65rem;
  background: #141614;
  color: white;
}
.camera-tile.expanded {
  width: min(40rem, 100%);
}
.camera-tile video {
  display: block;
  width: 100%;
  aspect-ratio: 16 / 9;
  object-fit: contain;
}
.camera-tile span {
  position: absolute;
  bottom: 0.3rem;
  left: 0.4rem;
  padding: 0.1rem 0.35rem;
  border-radius: 0.25rem;
  background: #000a;
  font-size: 0.8rem;
}
</style>
