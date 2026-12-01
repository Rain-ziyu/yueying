<script setup lang="ts">
import type { Asset } from "./api";
defineProps<{
  assets: Asset[];
  active: string;
  online: boolean;
  loading: boolean;
  uploading: boolean;
  requesting: string;
}>();
defineEmits<{
  select: [id: string];
  transcode: [id: string];
  pick: [];
  refresh: [];
}>();
const labels: Record<string, string> = {
  queued: "转码排队中",
  reserved: "待提交",
  processing: "正在转码",
  ready: "兼容版本就绪",
  failed: "转码失败",
};
</script>
<template>
  <div class="section-head">
    <small>{{ assets.length }} 部</small
    ><button @click="$emit('refresh')" :disabled="loading">刷新</button>
  </div>
  <p v-if="!assets.length" class="muted">
    {{ loading ? "正在获取片源…" : "还没有片源。" }}
  </p>
  <div class="source-row" v-for="a in assets" :key="a.id">
    <button
      class="source-option"
      :aria-pressed="active === a.id"
      :disabled="!online"
      @click="$emit('select', a.id)"
    >
      <i aria-hidden="true">▷</i
      ><span
        ><strong>{{ a.name }}</strong
        ><small>{{ a.id === active ? "当前片源" : "选择片源" }}</small></span
      >
    </button>
    <small v-if="a.transcode"
      >{{ labels[a.transcode] || a.transcode }} {{ a.detail }}</small
    ><button
      v-else
      class="minor"
      :disabled="!!requesting"
      @click="$emit('transcode', a.id)"
    >
      {{ requesting === a.id ? "正在申请…" : "申请转码" }}
    </button>
  </div>
  <button
    class="secondary add-video"
    :disabled="uploading"
    @click="$emit('pick')"
  >
    ＋ 添加视频
  </button>
</template>
