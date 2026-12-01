<script setup lang="ts">
import { Moon, Sun } from "@lucide/vue";
defineProps<{ dark: boolean }>();
</script>

<template>
  <button
    type="button"
    class="theme-toggle icon-btn"
    :aria-label="dark ? '切换日间模式' : '切换夜间模式'"
    :title="dark ? '切换日间模式' : '切换夜间模式'"
  >
    <Sun v-if="dark" aria-hidden="true" /><Moon v-else aria-hidden="true" />
  </button>
</template>

<style scoped>
.theme-toggle {
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 44px;
  height: 44px;
  padding: 0;
  border: 0;
  border-radius: 50%;
}
.theme-toggle:hover {
  background: var(--soft);
}
</style>
