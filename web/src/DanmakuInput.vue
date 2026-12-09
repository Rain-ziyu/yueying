<script setup lang="ts">
import { Send } from "@lucide/vue";
defineProps<{ connected: boolean; allowed: boolean }>();
const text = defineModel<string>({ required: true });
defineEmits<{ send: [] }>();
</script>
<template>
  <form class="danmaku-input" @submit.prevent="$emit('send')">
    <input v-model="text" aria-label="弹幕内容" maxlength="200" :disabled="!allowed || !connected"
      :placeholder="!connected ? '等待房间连接' : allowed ? '发一条弹幕…' : '当前已禁言'" />
    <button type="submit" :disabled="!connected || !allowed || !text.trim()" aria-label="发送弹幕"><Send aria-hidden="true" /></button>
  </form>
</template>
<style scoped>
.danmaku-input { display: flex; align-items: center; gap: 6px; padding: 3px 5px 3px 12px; border: 1px solid var(--line); background: var(--paper); color: var(--ink); border-radius: 9px; }
input { width: 0; min-width: 0; flex: 1; background: transparent; border: 0; outline: 0; color: inherit; font: inherit; }
.danmaku-input:focus-within { outline: 2px solid var(--accent); }
button { display: grid; place-items: center; min-width: 35px; min-height: 34px; color: var(--accent); }
.controls .danmaku-input { background: #191d2594; border-color: #ffffff38; color: white; }
.controls input::placeholder { color: #ffffffbf; }
.controls button { color: white; }
</style>
