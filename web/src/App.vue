<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { api, endpoint, configureEndpoint, type Member } from "./api";
import WatchRoom from "./WatchRoom.vue";
import DialogPanel from "./DialogPanel.vue";

type Card = { invite: string; title: string; creator: string };
type Recent = Pick<Member, "invite" | "title" | "owner">;
function read<T>(store: Storage, key: string, fallback: T): T {
  try {
    return JSON.parse(store.getItem(key) || "null") ?? fallback;
  } catch {
    return fallback;
  }
}
const initialInvite = new URL(location.href).searchParams.get("room") || "";
const code = ref(initialInvite),
  nick = ref(localStorage.getItem("nickname") || "");
const title = ref(""),
  listed = ref(false),
  mode = ref<"home" | "mine" | "public">("home");
const modal = ref<"join" | "create" | "settings" | null>(null),
  preview = ref<Card>();
const active = ref<Member | null>(null),
  busy = ref(false),
  error = ref(""),
  codeError = ref("");
const search = ref(""),
  rooms = ref<Card[]>([]),
  listing = ref(false),
  directoryError = ref("");
const service = ref(endpoint),
  serverInput = ref(endpoint),
  configurable = !import.meta.env.VITE_API_URL;
const recent = ref<Recent[]>([]),
  dark = ref(
    read(
      localStorage,
      "dark",
      matchMedia("(prefers-color-scheme: dark)").matches,
    ),
  );
const theme = ref(
  localStorage.getItem("theme") === "letter" ? "letter" : "phase",
);
const draftNick = ref(""),
  draftTheme = ref(theme.value);
const key = (kind: string) => kind + ":" + service.value;
function cleanCode(raw: string) {
  let value = raw.trim();
  if (/^https?:\/\//i.test(value)) {
    try {
      value = new URL(value).searchParams.get("room") || "";
    } catch {
      return "";
    }
  }
  return value.normalize("NFKC").replace(/[\s-]/g, "").toLowerCase();
}
const cleaned = computed(() => cleanCode(code.value));
function formatCode(event: Event) {
  if (event instanceof InputEvent && event.isComposing) return;
  const input = event.target as HTMLInputElement;
  const value = input.value,
    raw = cleanCode(value);
  codeError.value = "";
  if (!/^[0-9a-f]{0,16}$/.test(raw) || (value && !raw)) {
    code.value = value;
    codeError.value = "请输入 16 位十六进制房间码，或粘贴邀请链接";
    return;
  }
  const cursor = cleanCode(
    value.slice(0, input.selectionStart ?? value.length),
  ).length;
  const grouped = raw.match(/.{1,4}/g)?.join(" ") || "";
  code.value = grouped;
  input.value = grouped;
  const pos = /^https?:/i.test(value)
    ? grouped.length
    : cursor + Math.max(0, Math.floor((cursor - 1) / 4));
  input.setSelectionRange(pos, pos);
}
function pasteInvite(event: ClipboardEvent) {
  const pasted = cleanCode(event.clipboardData?.getData("text/plain") || "");
  if (!/^[0-9a-f]{16}$/.test(pasted)) return;
  event.preventDefault();
  code.value = pasted.match(/.{4}/g)!.join(" ");
  codeError.value = "";
}
const sessions = () =>
  read<Record<string, Member>>(sessionStorage, key("sessions"), {});
function enter(m: Member) {
  recent.value = [
    { invite: m.invite, title: m.title || "观影房间", owner: m.owner },
    ...recent.value.filter((r) => r.invite !== m.invite),
  ].slice(0, 30);
  localStorage.setItem(key("recent"), JSON.stringify(recent.value));
  sessionStorage.setItem(
    key("sessions"),
    JSON.stringify({ ...sessions(), [m.invite]: m }),
  );
  sessionStorage.setItem(key("active"), JSON.stringify(m));
  localStorage.setItem("nickname", m.name);
  nick.value = m.name;
  active.value = m;
  modal.value = null;
  error.value = "";
  codeError.value = "";
}
function leave(expired = false) {
  if (expired && active.value) {
    const saved = sessions();
    delete saved[active.value.invite];
    sessionStorage.setItem(key("sessions"), JSON.stringify(saved));
  }
  sessionStorage.removeItem(key("active"));
  active.value = null;
  mode.value = "home";
  const url = new URL(location.href);
  url.searchParams.delete("room");
  history.replaceState(null, "", url);
  if (expired) codeError.value = "会话已失效，请重新加入房间";
}
function close() {
  if (!busy.value) {
    modal.value = null;
    error.value = "";
  }
}
async function lookup(invite = cleaned.value) {
  if (busy.value) return;
  if (!/^[0-9a-f]{16}$/.test(invite)) {
    codeError.value = "请输入 16 位十六进制房间码，或粘贴邀请链接";
    return;
  }
  code.value = invite.match(/.{4}/g)!.join(" ");
  codeError.value = "";
  error.value = "";
  const saved = sessions()[invite];
  if (saved) {
    enter(saved);
    return;
  }
  busy.value = true;
  try {
    preview.value = await api<Card>("rooms/" + invite);
    modal.value = "join";
  } catch (e) {
    codeError.value = message(e);
  } finally {
    busy.value = false;
  }
}
function message(e: unknown) {
  return e instanceof TypeError
    ? "无法连接服务，请检查网络和连接设置"
    : e instanceof Error
      ? e.message
      : String(e);
}
async function submit() {
  if (busy.value || !nick.value.trim()) return;
  const create = modal.value === "create";
  busy.value = true;
  error.value = "";
  try {
    enter(
      await api<Member>(create ? "rooms" : "join", null, {
        name: nick.value.trim(),
        title: title.value.trim(),
        listed: listed.value,
        invite: create ? "" : preview.value?.invite,
      }),
    );
  } catch (e) {
    error.value = message(e);
  } finally {
    busy.value = false;
  }
}
function create() {
  title.value = "";
  listed.value = false;
  error.value = "";
  modal.value = "create";
}
function settings() {
  draftNick.value = nick.value;
  draftTheme.value = theme.value;
  serverInput.value = service.value;
  error.value = "";
  modal.value = "settings";
}
function saveSettings() {
  try {
    if (configurable) configureEndpoint(serverInput.value.trim());
    service.value = endpoint;
    nick.value = draftNick.value.trim();
    theme.value = draftTheme.value;
    recent.value = read(localStorage, key("recent"), []);
    localStorage.setItem("theme", theme.value);
    localStorage.setItem("nickname", nick.value.trim());
    close();
  } catch (e) {
    error.value = message(e);
  }
}
function appearance() {
  dark.value = !dark.value;
  localStorage.setItem("dark", JSON.stringify(dark.value));
}
const reload = ref(0);
watch(
  [service, search, active, mode, reload],
  (_, __, cleanup) => {
    directoryError.value = "";
    if (active.value || mode.value === "mine") return;
    const ctrl = new AbortController();
    listing.value = true;
    rooms.value = [];
    const timer = setTimeout(
      async () => {
        try {
          rooms.value = await api<Card[]>(
            "rooms?q=" +
              encodeURIComponent(mode.value === "public" ? search.value : ""),
            null,
            undefined,
            ctrl.signal,
          );
        } catch (e) {
          if (!ctrl.signal.aborted) directoryError.value = message(e);
        } finally {
          if (!ctrl.signal.aborted) listing.value = false;
        }
      },
      search.value ? 180 : 0,
    );
    cleanup(() => {
      clearTimeout(timer);
      ctrl.abort();
    });
  },
  { immediate: true },
);
onMounted(() => {
  recent.value = read(localStorage, key("recent"), []);
  const saved =
    read<Member | null>(sessionStorage, key("active"), null) ??
    read<Member | null>(sessionStorage, "member", null);
  sessionStorage.removeItem("member");
  if (saved?.token && (!initialInvite || cleaned.value === saved.invite))
    enter(saved);
  else if (initialInvite) lookup();
});
</script>
<template>
  <div
    class="app-shell"
    :class="[
      { dark: dark || active, landscape: !active && mode === 'home' },
      theme,
    ]"
  >
    <header class="wrap top">
      <button
        class="brand"
        aria-label="月映，返回观影大厅"
        @click="active ? leave() : (mode = 'home')"
      >
        <i aria-hidden="true"></i>月映 <em>Yueying</em>
      </button>
      <nav v-if="!active" aria-label="主导航">
        <button
          :aria-current="mode === 'home' ? 'page' : undefined"
          @click="mode = 'home'"
        >
          观影大厅</button
        ><button
          :aria-current="mode !== 'home' ? 'page' : undefined"
          @click="mode = 'mine'"
        >
          我的房间
        </button>
      </nav>
      <button v-else @click="leave()">← 观影大厅</button>
      <div class="top-end">
        <button
          v-if="!active"
          class="icon-btn"
          :aria-label="dark ? '切换日间模式' : '切换夜间模式'"
          @click="appearance"
        >
          {{ dark ? "☀" : "☾" }}</button
        ><button
          class="avatar"
          :aria-label="active ? '当前昵称 ' + active.name : '个人与连接设置'"
          :disabled="!!active || busy"
          @click="settings"
        >
          {{ (active?.name || nick || "客").slice(0, 1) }}
        </button>
      </div>
    </header>
    <WatchRoom
      v-if="active"
      :key="active.token"
      :member="active"
      @expired="leave(true)"
    />
    <main v-else class="wrap lobby">
      <section v-if="mode === 'home'" class="hero">
        <div class="hero-copy">
          <h1>
            {{ theme === "letter" ? "给你留了" : "今晚，" }}<br />{{
              theme === "letter" ? "一个座位。" : "一起看电影。"
            }}
          </h1>
          <form @submit.prevent="lookup()">
            <div class="code-label">
              <label for="code">朋友的房间码</label
              ><small>{{ cleaned.length }} / 16</small>
            </div>
            <input
              id="code"
              :value="code"
              class="code-input"
              autocomplete="off"
              spellcheck="false"
              placeholder="····　····　····　····"
              aria-describedby="code-hint"
              :aria-invalid="!!codeError"
              @input="formatCode"
              @compositionend="formatCode"
              @paste="pasteInvite"
            />
            <small id="code-hint">可粘贴房间码或邀请链接</small>
            <p v-if="codeError" role="alert" class="error">{{ codeError }}</p>
            <div class="actions">
              <button class="primary" :disabled="busy">
                {{ busy ? "正在连接…" : "加入房间　→" }}</button
              ><button type="button" :disabled="busy" @click="create">
                ＋ 创建房间
              </button>
            </div>
          </form>
        </div>
      </section>
      <div v-if="mode !== 'home'" class="actions directory-tabs">
        <button :aria-pressed="mode === 'mine'" @click="mode = 'mine'">
          我的房间</button
        ><button :aria-pressed="mode === 'public'" @click="mode = 'public'">
          公开房间
        </button>
      </div>
      <p v-if="codeError && mode !== 'home'" role="alert" class="error">
        {{ codeError }}
      </p>
      <section v-if="mode !== 'public'" class="shelf">
        <div class="section-head">
          <h2>我的房间</h2>
          <button
            v-if="mode === 'home' && recent.length > 2"
            @click="mode = 'mine'"
          >
            查看全部 →
          </button>
        </div>
        <div v-if="recent.length" class="cards">
          <button
            v-for="r in mode === 'home' ? recent.slice(0, 2) : recent"
            :key="r.invite"
            class="card"
            :disabled="busy"
            @click="lookup(r.invite)"
          >
            <i class="thumb"></i
            ><span
              ><strong>{{ r.title }}</strong
              ><small>{{
                r.owner ? "我创建的房间" : "我加入的房间"
              }}</small></span
            ><b>›</b>
          </button>
        </div>
        <p v-else class="muted">还没有加入过房间。</p>
      </section>
      <section v-if="mode !== 'mine'" class="shelf">
        <div class="section-head">
          <h2>公开房间</h2>
          <button
            v-if="mode === 'home' && rooms.length > 4"
            @click="mode = 'public'"
          >
            查看全部 →
          </button>
        </div>
        <input
          v-if="mode === 'public'"
          v-model="search"
          aria-label="搜索公开房间"
          placeholder="按名称或房间码搜索"
        />
        <p v-if="directoryError" role="status">
          {{ directoryError }} <button @click="reload++">重试</button>
        </p>
        <p v-else-if="listing" class="muted">正在获取房间…</p>
        <p v-else-if="!rooms.length" class="muted">
          {{
            search && mode === "public"
              ? "没有找到匹配的公开房间。"
              : "暂无公开房间。"
          }}
        </p>
        <div v-else class="cards">
          <button
            class="card"
            v-for="r in mode === 'home' ? rooms.slice(0, 4) : rooms"
            :key="r.invite"
            :disabled="busy"
            @click="lookup(r.invite)"
          >
            <i class="avatar">{{ r.creator.slice(0, 1) }}</i
            ><span
              ><strong>{{ r.title }}</strong
              ><small>创建人 · {{ r.creator }}</small></span
            ><b>→</b>
          </button>
        </div>
      </section>
    </main>
    <DialogPanel
      v-if="modal"
      :title="
        modal === 'settings'
          ? '个人与连接设置'
          : modal === 'create'
            ? '创建房间'
            : '加入房间'
      "
      @close="close"
    >
      <form v-if="modal === 'settings'" @submit.prevent="saveSettings">
        <label>放映室昵称<input v-model="draftNick" maxlength="40" /></label>
        <label
          >外观<select v-model="draftTheme">
            <option value="phase">月相</option>
            <option value="letter">银幕来信</option>
          </select></label
        >
        <label v-if="configurable"
          >月映服务地址<input v-model="serverInput" type="url" required
        /></label>
        <p v-if="error" role="alert" class="error">{{ error }}</p>
        <button class="primary">保存</button>
      </form>
      <form v-else @submit.prevent="submit">
        <div v-if="modal === 'join'" class="ticket">
          <small>即将加入</small><strong>{{ preview?.title }}</strong
          ><small v-if="preview?.creator">创建人 · {{ preview.creator }}</small>
        </div>
        <label v-else
          >房间名称<input
            v-model="title"
            maxlength="60"
            placeholder="给放映室起个名字"
            required
        /></label>
        <label
          >你的昵称<input
            v-model="nick"
            maxlength="40"
            required
            placeholder="朋友怎么称呼你"
        /></label>
        <label v-if="modal === 'create'" class="check"
          ><input type="checkbox" v-model="listed" />在公开房间列表展示</label
        >
        <p v-if="error" role="alert" class="error">{{ error }}</p>
        <button
          class="primary"
          :disabled="
            busy || !nick.trim() || (modal === 'create' && !title.trim())
          "
        >
          {{
            busy
              ? "正在进入…"
              : modal === "create"
                ? "创建并进入"
                : "进入放映室"
          }}
          →
        </button>
      </form>
    </DialogPanel>
  </div>
</template>
