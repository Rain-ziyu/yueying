<script setup lang="ts">
import { Volume2, VolumeX } from "@lucide/vue";
const volume = defineModel<number>("volume", { required: true });
const muted = defineModel<boolean>("muted", { required: true });
function adjust(e: Event) {
  volume.value = Number((e.target as HTMLInputElement).value);
  muted.value = false;
}
function toggleMute() {
  if (!volume.value) { volume.value = 1; muted.value = false; }
  else muted.value = !muted.value;
}
</script>
<template>
  <div class="sheet-volume">
    <button type="button" :aria-label="muted || !volume ? '取消视频静音' : '视频静音'" @click="toggleMute">
      <VolumeX v-if="muted || !volume" /><Volume2 v-else />
    </button>
    <input type="range" min="0" max="1" step=".01" :value="muted ? 0 : volume" aria-label="视频音量大小" @input="adjust" />
    <output>{{ Math.round((muted ? 0 : volume) * 100) }}%</output>
  </div>
</template>
