<script setup lang="ts">
import { computed, ref, watch } from "vue";
const props = defineProps<{ name: string; src?: string }>();
const tone = computed(() => ["sea", "coral", "blue", "gold"][Array.from(props.name).reduce((n, c) => n + c.codePointAt(0)!, 0) % 4]);
const failed = ref(false);
watch(() => props.src, () => { failed.value = false; });
</script>

<template>
  <span class="room-avatar" :class="tone">
    <img v-if="src && !failed" :src="src" alt="" @error="failed = true" />
    <span v-else aria-hidden="true">{{ Array.from(name.trim())[0] || '月' }}</span>
  </span>
</template>

<style scoped>
.room-avatar { position: relative; display: inline-grid; place-items: center; flex: none; width: var(--avatar-size, 34px); aspect-ratio: 1; border-radius: 50%; background: var(--soft); color: var(--accent); font-weight: 650; }
img { width: 100%; height: 100%; object-fit: cover; border-radius: inherit; }
.sea { --avatar-ink: var(--room-sea); }
.coral { --avatar-ink: var(--room-coral); }
.blue { --avatar-ink: var(--room-blue); }
.gold { --avatar-ink: var(--room-gold); }
.room-avatar { color: var(--avatar-ink); background: color-mix(in srgb, var(--avatar-ink) 15%, var(--card)); }
</style>
