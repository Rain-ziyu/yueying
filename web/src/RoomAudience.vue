<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { ChevronDown, SlidersHorizontal } from "@lucide/vue";
import MemberPortrait from "./MemberPortrait.vue";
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
const disclosure = ref<"closed" | "hover" | "pinned">("closed");
const expanded = computed(() => props.members.length > 1 && disclosure.value !== "closed");
const visibleMembers = computed(() => expanded.value ? props.members : props.members.slice(0, 4));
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
  disclosure.value = "closed";
  emit("permissions", id);
}
function outside(e: PointerEvent) {
  if (!roster.value?.contains(e.target as Node)) disclosure.value = "closed";
}
function leaveRoster(e: PointerEvent) {
  if (e.pointerType === "mouse" && disclosure.value === "hover" && !roster.value?.querySelector(":focus-visible")) disclosure.value = "closed";
}
function toggleRoster() {
  disclosure.value = expanded.value ? "closed" : "pinned";
}
onMounted(() => document.addEventListener("pointerdown", outside));
onUnmounted(() => document.removeEventListener("pointerdown", outside));
</script>
<template>
  <aside class="room-audience" aria-label="房间互动">
    <div ref="roster" class="audience-roster" @pointerenter="$event.pointerType === 'mouse' && members.length > 1 && !expanded && (disclosure = 'hover')"
      @pointerleave="leaveRoster"
      @focusout="!($event.currentTarget as HTMLElement).contains($event.relatedTarget as Node) && (disclosure = 'closed')"
      @keydown.esc.stop="disclosure = 'closed'; trigger?.focus()">
      <button v-if="members.length > 1" ref="trigger" class="roster-trigger" :aria-expanded="expanded" aria-controls="full-roster"
        @click="toggleRoster">
        在线成员 <span>{{ members.length }}</span><ChevronDown aria-hidden="true" />
      </button>
      <h2 v-else class="roster-heading">在线成员 <span>{{ members.length }}</span></h2>
      <div id="full-roster" class="audience-preview" :class="{ 'roster-list': expanded || members.length === 1 }">
        <div v-for="person in visibleMembers" :key="person.id" class="mini-member">
          <MemberPortrait :src="portraits[person.id]" :name="person.name"
            :rtt="connected ? person.rtt : null" :devices="connected ? person.devices : undefined" />
          <div class="member-copy">
            <span class="member-name" :title="person.name">{{ person.name }}</span>
            <div v-if="expanded || members.length === 1" class="member-detail">
              <small>{{ person.role === 'owner' ? '房主' : '成员' }}</small>
              <slot name="progress" :person="person" />
            </div>
          </div>
          <button v-if="(expanded || members.length === 1) && owner && person.role === 'member'" class="member-permissions" :aria-label="'设置权限：' + person.name" title="设置权限" @click="edit(person.id)"><SlidersHorizontal /></button>
        </div>
        <small v-if="!members.length">{{ connected ? '等待成员上线' : '正在连接…' }}</small>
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
