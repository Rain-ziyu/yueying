<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { ChevronDown, SlidersHorizontal } from "@lucide/vue";
import RoomAvatar from "./RoomAvatar.vue";
import MemberStatus from "./MemberStatus.vue";
import DanmakuInput from "./DanmakuInput.vue";
import type { Participant, RoomMessage } from "./rooms";

const props = defineProps<{
  members: Participant[];
  portraits: Record<string, string>;
  messages: RoomMessage[];
  owner: boolean;
  connected: boolean;
  allowed: boolean;
}>();
const draft = defineModel<string>({ required: true });
const emit = defineEmits<{ permissions: [id: string]; send: [] }>();
const expanded = ref(false);
const roster = ref<HTMLElement>();
const trigger = ref<HTMLButtonElement>();
const log = ref<HTMLElement>();
const follow = ref(true);
function onScroll() {
  const el = log.value;
  if (el) follow.value = el.scrollHeight - el.clientHeight - el.scrollTop < 30;
}
watch(() => props.messages.at(-1)?.id, async () => {
  if (!follow.value) return;
  await nextTick();
  if (log.value) log.value.scrollTop = log.value.scrollHeight;
});
function edit(id: string) {
  expanded.value = false;
  emit("permissions", id);
}
function outside(e: PointerEvent) {
  if (!roster.value?.contains(e.target as Node)) expanded.value = false;
}
function leaveRoster(e: PointerEvent) {
  if (e.pointerType === "mouse" && !roster.value?.querySelector(":focus-visible")) expanded.value = false;
}
function toggleRoster(e: MouseEvent) {
  expanded.value = e.detail && matchMedia("(hover:hover)").matches ? true : !expanded.value;
}
onMounted(() => document.addEventListener("pointerdown", outside));
onUnmounted(() => document.removeEventListener("pointerdown", outside));
</script>
<template>
  <aside class="room-audience" aria-label="房间互动">
    <div ref="roster" class="audience-roster" @pointerenter="$event.pointerType === 'mouse' && (expanded = true)"
      @pointerleave="leaveRoster"
      @focusout="!($event.currentTarget as HTMLElement).contains($event.relatedTarget as Node) && (expanded = false)"
      @keydown.esc.stop="expanded = false; trigger?.focus()">
      <button ref="trigger" class="roster-trigger" :aria-expanded="expanded" aria-controls="full-roster"
        @click="toggleRoster">
        在线成员 <span>{{ members.length }}</span><ChevronDown aria-hidden="true" />
      </button>
      <div class="audience-preview">
        <div v-for="person in members.slice(0,4)" :key="person.id" class="mini-member">
          <RoomAvatar :src="portraits[person.id]" :name="person.name" />
          <span class="member-name" :title="person.name">{{ person.name }}</span>
          <MemberStatus :rtt="connected ? person.rtt : null" :devices="connected ? person.devices : undefined" />
        </div>
        <small v-if="!members.length">{{ connected ? '等待成员上线' : '正在连接…' }}</small>
      </div>
      <div v-if="expanded" id="full-roster" class="full-roster">
        <div v-for="person in members" :key="person.id" class="roster-row">
          <RoomAvatar :src="portraits[person.id]" :name="person.name" />
          <span>{{ person.name }} <small v-if="person.role === 'owner'">房主</small>
            <MemberStatus :rtt="connected ? person.rtt : null" :devices="connected ? person.devices : undefined" />
            <slot name="progress" :person="person" />
          </span>
          <button v-if="owner && person.role === 'member'" :aria-label="'设置权限：' + person.name" title="设置权限" @click="edit(person.id)"><SlidersHorizontal /></button>
        </div>
        <small v-if="!members.length">暂无在线成员</small>
      </div>
    </div>
    <section class="conversation">
      <h2>房间消息</h2>
      <div ref="log" class="message-log" role="log" aria-label="弹幕记录" tabindex="0" @scroll="onScroll">
        <p v-if="!messages.length" class="empty-messages">还没有弹幕</p>
        <p v-for="m in messages" :key="m.id"><b>{{ m.name }}</b> {{ m.text }}</p>
      </div>
      <DanmakuInput v-model="draft" :connected="connected" :allowed="allowed" @send="emit('send')" />
    </section>
  </aside>
</template>
