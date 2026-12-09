<script setup lang="ts">
import { ref, watch } from "vue";
const props = withDefaults(defineProps<{ name: string; src?: string; online?: boolean }>(), { online: undefined });
const failed = ref(false);
watch(() => props.src, () => { failed.value = false; });
</script>

<template>
  <span class="room-avatar">
    <img v-if="src && !failed" :src="src" alt="" @error="failed = true" />
    <span v-else aria-hidden="true">{{ Array.from(name.trim())[0] || '月' }}</span>
    <i v-if="online !== undefined" role="img" :class="{ online }"
      :aria-label="online ? '网络已连接' : '网络状态待确认'" :title="online ? '网络已连接' : '网络状态待确认'"></i>
  </span>
</template>

<style scoped>
.room-avatar { position: relative; display: inline-grid; place-items: center; flex: none; width: var(--avatar-size, 34px); aspect-ratio: 1; border-radius: 50%; background: var(--soft); color: var(--accent); font-weight: 650; }
img { width: 100%; height: 100%; object-fit: cover; border-radius: inherit; }
i { position: absolute; bottom: -1px; right: 1px; width: 10px; height: 10px; border: 2px solid var(--card); border-radius: 50%; background: var(--sub); }
i.online { background: #36ab79; }
</style>
