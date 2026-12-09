<script setup lang="ts">
import { ref, onMounted, onUnmounted } from "vue";
import { Volume2, VolumeX } from "@lucide/vue";
const volume = defineModel<number>("volume", { required: true });
const muted = defineModel<boolean>("muted", { required: true });
const root = ref<HTMLDetailsElement>();
function closeOutside(e: PointerEvent) {
  if (root.value && !root.value.contains(e.target as Node)) root.value.open = false;
}
function adjust(e: Event) {
  volume.value = Number((e.target as HTMLInputElement).value);
  muted.value = false;
}
function toggleMute() {
  if (!volume.value) { volume.value = 1; muted.value = false; }
  else muted.value = !muted.value;
}
function close() {
  if (root.value) {
    root.value.open = false;
    root.value.querySelector("summary")?.focus();
  }
}
onMounted(() => document.addEventListener("pointerdown", closeOutside));
onUnmounted(() => document.removeEventListener("pointerdown", closeOutside));
</script>
<template>
  <details ref="root" class="volume-control" @keydown.esc.prevent.stop="close"
    @focusout="root && !root.contains($event.relatedTarget as Node) && (root.open = false)">
    <summary class="player-button" aria-label="视频音量" title="视频音量">
      <VolumeX v-if="muted || volume === 0" /><Volume2 v-else />
    </summary>
    <div class="volume-panel">
      <button type="button" :aria-label="muted || !volume ? '取消视频静音' : '视频静音'" @click="toggleMute"><VolumeX v-if="muted || !volume" /><Volume2 v-else /></button>
      <input type="range" min="0" max="1" step=".01" :value="muted ? 0 : volume" aria-label="视频音量大小" @input="adjust" />
      <output>{{ Math.round((muted ? 0 : volume) * 100) }}%</output>
    </div>
  </details>
</template>
