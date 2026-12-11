<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { ChevronDown, Ellipsis, MicOff } from "@lucide/vue";
import DanmakuInput from "./DanmakuInput.vue";
import type { Participant, RoomMessage } from "./rooms";

const props = defineProps<{
  members: Participant[];
  portraits: Record<string, string>;
  messages: RoomMessage[];
  owner: boolean;
  connected: boolean;
  allowed: boolean;
  selfId: string;
  speaking: string[];
  voice: boolean;
  playing: boolean;
  status: (person: Participant) => { text: string; tone: "" | "attention" } | null;
}>();
const draft = defineModel<string>({ required: true });
const emit = defineEmits<{ permissions: [id: string]; send: [] }>();

const roster = ref<HTMLElement>();
const wrap = ref<HTMLElement>();
const log = ref<HTMLElement>();
const open = ref(false);
const follow = ref(true);
const expandable = computed(() => props.members.length > 3);
const speaking = computed(() => new Set(props.speaking));

const tones = ["sea", "coral", "blue", "gold"] as const;
function tone(person: Participant) {
  const code = Array.from(person.name).reduce((n, c) => n + c.codePointAt(0)!, 0);
  return "tone-" + tones[code % tones.length];
}
const initial = (name: string) => Array.from(name.trim())[0] || "月";
const muted = (person: Participant) =>
  props.voice && !!person.devices && person.devices.mic === false;

const summary = computed(() => {
  if (!props.connected) return { text: "正在连接…", tone: "" as const };
  const issue = props.members.find((person) => props.status(person)?.tone === "attention");
  if (issue) {
    const text = props.status(issue)!.text;
    return { text: `${issue.name} ${text.startsWith("网络") ? "缓冲中" : "同步中"}`, tone: "attention" as const };
  }
  if (props.playing) return { text: "都在同步观看", tone: "good" as const };
  return { text: "等待放映", tone: "" as const };
});

function pin() {
  if (!expandable.value || open.value) return;
  // 列表即将脱离文档流：先钉住容器高度，卡片不缩、聊天不跳
  if (wrap.value) wrap.value.style.height = wrap.value.offsetHeight + "px";
  open.value = true;
}
function unpin() {
  if (!open.value) return;
  open.value = false;
  if (wrap.value) wrap.value.style.height = "";
}
function toggle() {
  if (open.value) unpin();
  else pin();
}
function enter(e: PointerEvent) {
  if (e.pointerType === "mouse") pin();
}
function leave(e: PointerEvent) {
  if (e.pointerType === "mouse") unpin();
}
function focusOut(e: FocusEvent) {
  if (!roster.value?.contains(e.relatedTarget as Node)) unpin();
}
function escape(e: KeyboardEvent) {
  if (e.key === "Escape" && open.value) {
    unpin();
    (e.currentTarget as HTMLElement).querySelector<HTMLElement>(".roster-head h2")?.focus();
  }
}
function edit(id: string) {
  unpin();
  emit("permissions", id);
}

let disclosure: MediaQueryList | undefined;
onMounted(() => {
  disclosure = matchMedia("(max-width: 620px)");
  disclosure.addEventListener("change", unpin);
  document.addEventListener("pointerdown", outside);
});
onUnmounted(() => {
  disclosure?.removeEventListener("change", unpin);
  document.removeEventListener("pointerdown", outside);
});
function outside(e: PointerEvent) {
  if (open.value && !roster.value?.contains(e.target as Node)) unpin();
}
watch(() => props.members.length, () => expandable.value || unpin());

function onScroll() {
  const el = log.value;
  if (el) follow.value = el.scrollHeight - el.clientHeight - el.scrollTop < 30;
}
watch(() => props.messages.at(-1)?.id, async () => {
  if (!follow.value) return;
  await nextTick();
  if (log.value) log.value.scrollTop = log.value.scrollHeight;
});
</script>

<template>
  <aside class="room-audience" aria-label="房间互动">
    <section ref="roster" class="roster" :class="{ 'is-open': open }"
      @pointerenter="enter" @pointerleave="leave" @focusout="focusOut" @keydown.esc="escape">
      <header class="roster-head">
        <h2 tabindex="-1">在线成员<span class="count">{{ members.length }}</span>
          <span v-if="expandable" class="expand-hint" aria-hidden="true"><ChevronDown /></span>
        </h2>
        <span class="sync" :class="summary.tone">{{ summary.text }}</span>
      </header>
      <div v-if="members.length" ref="wrap" class="people-wrap" :class="{ truncated: expandable }">
        <ul class="people">
          <li v-for="(person, index) in members" :key="person.id" class="person"
            :class="{ extra: expandable && index >= 3, speaking: speaking.has(person.id) }"
            :data-mic="person.devices ? String(!!person.devices.mic) : 'unknown'"
            :data-camera="person.devices ? String(!!person.devices.camera) : 'unknown'"
            :data-speaker="person.devices ? String(!!person.devices.speaker) : 'unknown'"
            :data-speaking="String(speaking.has(person.id))">
            <span class="avatar" :class="[tone(person), { speaking: speaking.has(person.id) }]">
              <img v-if="portraits[person.id]" :src="portraits[person.id]" alt="" />
              <template v-else>{{ initial(person.name) }}</template>
              <span v-if="status(person)?.tone === 'attention'" class="dot" aria-hidden="true" />
            </span>
            <span class="who">
              <span class="name-line">
                <b :title="person.name">{{ person.name }}</b>
                <span v-if="person.role === 'owner'" class="chip host">房主</span>
                <span v-if="person.id === selfId" class="chip me">我</span>
              </span>
              <span v-if="status(person)" class="state" :class="status(person)!.tone">{{ status(person)!.text }}</span>
            </span>
            <span class="trail">
              <span v-if="speaking.has(person.id)" class="eq" role="img" aria-label="正在说话"><i></i><i></i><i></i></span>
              <span v-else-if="muted(person)" class="mute" role="img" aria-label="已静音" title="已静音"><MicOff /></span>
            </span>
            <button v-if="owner && person.role === 'member'" class="more" aria-haspopup="dialog"
              :aria-label="'设置权限：' + person.name" title="设置权限" @click="edit(person.id)">
              <Ellipsis />
            </button>
          </li>
        </ul>
      </div>
      <div v-else class="roster-empty">
        <p>{{ connected ? "还没人进来" : "正在连接…" }}</p>
      </div>
    </section>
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
