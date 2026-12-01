<script setup lang="ts">
import { onMounted, ref } from "vue";
defineProps<{ title: string }>();
const emit = defineEmits<{ close: [] }>();
const panel = ref<HTMLDialogElement>();
onMounted(() => panel.value?.showModal());
</script>
<template>
  <dialog
    ref="panel"
    aria-labelledby="dialog-heading"
    @cancel.prevent="emit('close')"
    @click="$event.target === panel && emit('close')"
  >
    <div class="dialog-body">
      <header class="section-head">
        <h2 id="dialog-heading">{{ title }}</h2>
        <button class="icon-btn" aria-label="关闭" @click="emit('close')">
          ×
        </button>
      </header>
      <slot />
    </div>
  </dialog>
</template>
