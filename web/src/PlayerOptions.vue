<script setup lang="ts" generic="T extends string | number">
import { computed, nextTick, onMounted, onUnmounted, ref, useId, watch } from "vue";
import { Check, ChevronUp } from "@lucide/vue";

const props = defineProps<{
  label: string;
  compactLabel?: string;
  options: readonly { value: T; label: string }[];
  value: T;
  disabled?: boolean;
}>();
const emit = defineEmits<{ select: [value: T] }>();

const root = ref<HTMLElement>();
const trigger = ref<HTMLButtonElement>();
const menu = ref<HTMLElement>();
const open = ref(false);
const menuId = useId();
const selectedIndex = computed(() => props.options.findIndex(option => option.value === props.value));
const selectedLabel = computed(() => props.options[selectedIndex.value]?.label ?? props.label);

function focusOption(index: number) {
  const options = menu.value?.querySelectorAll<HTMLButtonElement>("button");
  if (options?.length) options[(index + options.length) % options.length].focus();
}

async function show(index: number) {
  if (props.disabled) return;
  open.value = true;
  await nextTick();
  focusOption(index);
}

function close(returnFocus = false) {
  if (returnFocus) trigger.value?.focus();
  open.value = false;
}

function select(value: T) {
  close(true);
  if (value !== props.value) emit("select", value);
}

function navigate(event: KeyboardEvent, index: number) {
  const positions: Record<string, number> = {
    ArrowDown: index + 1,
    ArrowUp: index - 1,
    Home: 0,
    End: props.options.length - 1,
  };
  if (!Object.hasOwn(positions, event.key)) return;
  event.preventDefault();
  focusOption(positions[event.key]);
}

function closeOutside(event: PointerEvent | FocusEvent) {
  const next = event.type === "focusout" ? (event as FocusEvent).relatedTarget : event.target;
  if (open.value && !root.value?.contains(next as Node | null)) close();
}

watch(() => props.disabled, disabled => { if (disabled) close(); });
onMounted(() => document.addEventListener("pointerdown", closeOutside, true));
onUnmounted(() => document.removeEventListener("pointerdown", closeOutside, true));
</script>

<template>
  <div ref="root" class="player-options" :class="{ 'is-open': open }" @focusout="closeOutside">
    <button
      ref="trigger"
      type="button"
      class="player-button player-options-trigger"
      :disabled="disabled"
      :aria-label="label + '，' + selectedLabel"
      aria-haspopup="menu"
      :aria-expanded="open"
      :aria-controls="open ? menuId : undefined"
      @click="open ? close() : show(Math.max(0, selectedIndex))"
      @keydown.down.prevent="show(0)"
      @keydown.up.prevent="show(options.length - 1)"
      @keydown.esc.stop="close()"
    >
      <span :class="{ 'player-options-full-label': compactLabel }">{{ selectedLabel }}</span>
      <span v-if="compactLabel" class="player-options-compact-label">{{ compactLabel }}</span>
      <ChevronUp aria-hidden="true" />
    </button>
    <div
      v-if="open"
      :id="menuId"
      ref="menu"
      class="player-options-menu"
      role="menu"
      :aria-label="label"
      @keydown.esc.prevent.stop="close(true)"
      @keydown.tab="close(true)"
    >
      <button
        v-for="(option, index) in options"
        :key="option.value"
        type="button"
        role="menuitemradio"
        tabindex="-1"
        :aria-checked="option.value === value"
        @keydown="navigate($event, index)"
        @click="select(option.value)"
      >
        {{ option.label }}
        <Check v-if="option.value === value" aria-hidden="true" />
      </button>
    </div>
  </div>
</template>
