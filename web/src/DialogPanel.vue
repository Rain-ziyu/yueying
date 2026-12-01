<script setup lang="ts">
import { onMounted, ref } from "vue";
defineProps<{ title: string }>();
const emit = defineEmits<{ close: [] }>();
const panel = ref<HTMLDialogElement>();
onMounted(() => panel.value?.showModal());
</script>
<template>
  <dialog
    class="motion-dialog"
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

<style>
dialog.motion-dialog {
  border: 1px solid var(--line);
  border-radius: var(--curve);
  color: var(--ink);
  background: var(--surface);
  box-shadow: 0 24px 100px #0004;
  padding: 0;
  width: min(440px, calc(100% - 28px));
  max-height: 85dvh;
  overflow-y: auto;
}
dialog.motion-dialog[open] {
  animation: arrive 0.18s ease-out;
}
dialog.motion-dialog::backdrop {
  background: #13131d80;
  backdrop-filter: blur(4px);
}
@keyframes arrive {
  from {
    opacity: 0;
    transform: translateY(8px);
  }
}
.dialog-body {
  padding: 24px;
}
.dialog-body h2 {
  font-size: 21px;
}
.dialog-body form > label,
.dialog-body form > .primary {
  display: grid;
  gap: 6px;
  margin-top: 16px;
}
.dialog-body form > label {
  font-size: 14px;
}
.dialog-body form > .check {
  display: flex;
  align-items: center;
  gap: 9px;
}
.dialog-body form > .primary {
  width: 100%;
  display: block;
}

.dialog-body .section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.dialog-body .icon-btn {
  font-size: 22px;
  color: inherit;
}
.dialog-body form > label > input:not([type="checkbox"]),
.dialog-body select {
  width: 100%;
}
</style>
