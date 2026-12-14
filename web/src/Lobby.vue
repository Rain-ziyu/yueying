<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from "vue";
import {
  ArrowRight,
  GripVertical,
  Plus,
  Settings,
} from "@lucide/vue";
import { api, endpoint, configureEndpoint, type Member } from "./api";
import AccountMenu from "./AccountMenu.vue";
import { accountApi, accountJoin, session, readSession } from "./account";
import { saved, remember, forget, guestRooms, type Saved } from "./rooms";
import { restoreRoomOrder, vRoomOrder } from "./roomOrder";
import DialogPanel from "./DialogPanel.vue";
import { useAppearance } from "./appearance";
import ThemeToggle from "./ThemeToggle.vue";
const emit = defineEmits<{ enter: [member: Member] }>();

type Card = { invite: string; title: string; creator: string; cover?: string };
type Recent = {
  invite: string;
  title: string;
  owner: boolean;
  name: string;
  guest?: Saved;
};
const initialInvite = new URL(location.href).searchParams.get("room") || "";
const code = ref(initialInvite),
  nick = ref(localStorage.getItem("nickname") || "");
const title = ref(""),
  listed = ref(false),
  mode = ref<"home" | "mine" | "public">("home");
const modal = ref<"join" | "create" | "settings" | null>(null),
  preview = ref<Card>();
const busy = ref(false),
  error = ref(""),
  codeError = ref("");
const search = ref(""),
  rooms = ref<Card[]>([]),
  listing = ref(false),
  directoryError = ref("");
const service = ref(endpoint),
  serverInput = ref(endpoint),
  configurable = !import.meta.env.VITE_API_URL;
const recent = ref<Recent[]>([]);
const { shell, dark, theme, appearance, setTheme } = useAppearance();
const draftNick = ref(""),
  draftTheme = ref(theme.value);

const orderKey = computed(
  () => `yueying-room-order:${service.value}:${session.value?.id ?? "guest"}`,
);
const sortStatus = ref("");
function moveRoom(from: number, to: number) {
  if (from === to || !recent.value[from] || !recent.value[to]) return;
  const [room] = recent.value.splice(from, 1);
  recent.value.splice(to, 0, room);
  sortStatus.value = `「${room.title}」已排到第 ${to + 1} 位`;
  try {
    localStorage.setItem(
      orderKey.value,
      JSON.stringify(recent.value.map((r) => r.invite)),
    );
  } catch {
    sortStatus.value += "，当前浏览器无法保存排序";
  }
}
async function moveWithKey(event: KeyboardEvent, index: number) {
  const handle = event.currentTarget as HTMLButtonElement;
  const list = handle.closest<HTMLElement>(".cards")!;
  const columns = getComputedStyle(list).gridTemplateColumns.split(" ").length;
  const steps: Record<string, number> = {
    ArrowLeft: -1,
    ArrowRight: 1,
    ArrowUp: -columns,
    ArrowDown: columns,
  };
  if (!(event.key in steps)) return;
  event.preventDefault();
  const next = index + steps[event.key];
  if (next < 0 || next >= list.children.length) return;
  moveRoom(index, next);
  await nextTick();
  handle.focus({ preventScroll: true });
}
const coverSrc = (r: Card) =>
  `${endpoint}/api/v1/rooms/${r.invite}/cover?v=${r.cover}`;
// 没有上传封面时沿用大厅画作；按邀请码错开取景，避免每张一模一样
function coverPos(invite: string) {
  let n = 0;
  for (const c of invite) n = (n * 31 + c.codePointAt(0)!) % 360;
  return 22 + (n % 60) + "%";
}
function lightCard(event: PointerEvent) {
  if (event.pointerType === "touch") return;
  const card = (event.target as HTMLElement).closest<HTMLElement>(".card");
  if (!card) return;
  const rect = card.getBoundingClientRect();
  card.style.setProperty("--spot-x", `${event.clientX - rect.left}px`);
  card.style.setProperty("--spot-y", `${event.clientY - rect.top}px`);
}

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
function enter(m: Member) {
  localStorage.setItem("nickname", m.name);
  emit("enter", m);
}
async function openRecent(r: Recent) {
  if (busy.value) return;
  busy.value = true;
  codeError.value = "";
  try {
    if (r.guest && session.value) {
      await accountApi("account/claim", { guest: r.guest.member.token });
      forget(r.invite);
    }
    const m = session.value
      ? await accountJoin(r.invite, r.name)
      : saved(r.invite)?.member;
    if (m) enter(m);
  } catch (e) {
    codeError.value = message(e);
  } finally {
    busy.value = false;
  }
}
function close() {
  if (!busy.value) {
    modal.value = null;
    error.value = "";
  }
}
let previewRequest: AbortController | undefined;
function cancelLookup() {
  if (!previewRequest) return;
  previewRequest.abort();
  previewRequest = undefined;
  busy.value = false;
}
watch([mode, service], cancelLookup, { flush: "sync" });
onBeforeUnmount(cancelLookup);
async function lookup(invite = cleaned.value) {
  if (busy.value) return;
  if (!/^[0-9a-f]{16}$/.test(invite)) {
    codeError.value = "请输入 16 位十六进制房间码，或粘贴邀请链接";
    return;
  }
  code.value = invite.match(/.{4}/g)!.join(" ");
  codeError.value = "";
  error.value = "";
  busy.value = true;
  const ctrl = new AbortController();
  previewRequest = ctrl;
  try {
    const profile = saved(invite);
    if (profile && !session.value) nick.value = profile.member.name;
    const card = await api<Card>(
      "rooms/" + invite,
      null,
      undefined,
      ctrl.signal,
    );
    if (ctrl.signal.aborted) return;
    preview.value = card;
    modal.value = "join";
  } catch (e) {
    if (!ctrl.signal.aborted) codeError.value = message(e);
  } finally {
    if (previewRequest === ctrl) {
      previewRequest = undefined;
      busy.value = false;
    }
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
    const invite = preview.value?.invite || "";
    const existing = !create && saved(invite);
    if (session.value && existing)
      throw Error("请在「我的房间」绑定已有的访客身份");
    const data = {
      name: nick.value.trim(),
      title: title.value.trim(),
      listed: listed.value,
      invite: create ? "" : invite,
    };
    const path = create ? "rooms" : "join";
    const account = session.value;
    const m = account
      ? await accountApi<Member>(path, data)
      : existing
        ? existing.member
        : await api<Member>(path, null, data);
    if (account) {
      if (session.value?.id !== account.id)
        throw Error("登录账号已变更，请重新加入");
      m.accountId = account.id;
    } else if (!existing)
      remember(m, {
        title: create ? data.title : preview.value!.title,
        listed: create && data.listed,
        self: { id: "", role: create ? "owner" : "member", permissions: {} },
      });
    enter(m);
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
function saveSettings(event: SubmitEvent) {
  try {
    if (configurable) configureEndpoint(serverInput.value.trim());
    if (service.value !== endpoint) {
      service.value = endpoint;
      session.value = readSession();
    }
    nick.value = draftNick.value.trim();
    const next = draftTheme.value;
    if (theme.value !== next) {
      const button =
        event.submitter ??
        (event.currentTarget as HTMLFormElement).querySelector(
          "button.primary",
        )!;
      setTheme(next, button);
    }
    localStorage.setItem("nickname", nick.value.trim());
    close();
  } catch (e) {
    error.value = message(e);
  }
}
const reload = ref(0),
  more = ref(false);
let directoryRequest: AbortController | undefined;
async function fetchDirectory(append: boolean, signal: AbortSignal) {
  const params = new URLSearchParams();
  if (mode.value === "public" && search.value.trim())
    params.set("q", search.value.trim());
  if (append) params.set("after", rooms.value.at(-1)!.invite);
  listing.value = true;
  directoryError.value = "";
  try {
    const result = await api<{ rooms: Card[]; more: boolean }>(
      "rooms?" + params,
      null,
      undefined,
      signal,
    );
    if (signal.aborted) return;
    rooms.value = append ? [...rooms.value, ...result.rooms] : result.rooms;
    more.value = result.more;
  } catch (e) {
    if (!signal.aborted) directoryError.value = message(e);
  } finally {
    if (!signal.aborted) listing.value = false;
  }
}
function loadMore() {
  if (!listing.value && more.value && directoryRequest)
    void fetchDirectory(true, directoryRequest.signal);
}
watch(
  [service, search, mode, reload],
  (_, __, cleanup) => {
    rooms.value = [];
    more.value = false;
    directoryError.value = "";
    if (mode.value === "mine") return;
    const ctrl = new AbortController();
    directoryRequest = ctrl;
    listing.value = true;
    const timer = setTimeout(
      () => fetchDirectory(false, ctrl.signal),
      mode.value === "public" && search.value ? 180 : 0,
    );
    cleanup(() => {
      clearTimeout(timer);
      ctrl.abort();
    });
  },
  { immediate: true },
);
const mineLoading = ref(false),
  mineError = ref(""),
  mineReload = ref(0);
// 部署/数据库冷启动偶尔会回 5xx：静默重试一次，再把错误交给界面
async function accountRooms(signal: AbortSignal) {
  try {
    return await accountApi<Recent[]>("account/rooms", undefined, signal);
  } catch (e) {
    if (signal.aborted) throw e;
    await new Promise((resolve) => setTimeout(resolve, 700));
    if (signal.aborted) throw e;
    return accountApi<Recent[]>("account/rooms", undefined, signal);
  }
}
watch(
  [service, session, mode, mineReload],
  async (_, __, cleanup) => {
    recent.value = [];
    mineError.value = "";
    if (mode.value === "public") return;
    const ctrl = new AbortController();
    cleanup(() => ctrl.abort());
    mineLoading.value = true;
    try {
      const cloud = session.value ? await accountRooms(ctrl.signal) : [];
      const guests = guestRooms();
      const verified: Recent[] = [];
      for (let i = 0; i < guests.length; i += 100) {
        const batch = guests.slice(i, i + 100);
        const rows = await api<Card[]>(
          "account/guests",
          null,
          { tokens: batch.map((g) => g.member.token) },
          ctrl.signal,
        );
        if (ctrl.signal.aborted) return;
        for (const guest of batch) {
          const card = rows.find((r) => r.invite === guest.member.invite);
          if (card)
            verified.push({
              ...card,
              owner: guest.role === "owner",
              name: guest.member.name,
              guest,
            });
          else forget(guest.member.invite);
        }
      }
      if (!ctrl.signal.aborted)
        recent.value = restoreRoomOrder(
          [
            ...verified,
            ...cloud.filter(
              (r) => !verified.some((g) => g.invite === r.invite),
            ),
          ],
          orderKey.value,
        );
    } catch (e) {
      if (!ctrl.signal.aborted) mineError.value = message(e);
    } finally {
      if (!ctrl.signal.aborted) mineLoading.value = false;
    }
  },
  { immediate: true },
);
watch(session, () => {
  nick.value = session.value?.name || localStorage.getItem("nickname") || "";
  const restored = new URL(location.href).searchParams.get("room");
  if (restored && !code.value) {
    code.value = restored;
    void lookup();
  }
});
onMounted(() => {
  nick.value = session.value?.name || nick.value;
  if (initialInvite && !new URL(location.href).searchParams.has("state"))
    void lookup();
});
</script>
<template>
  <div
    ref="shell"
    class="app-shell lobby-view"
    :class="[theme, { dark, directory: mode !== 'home' }]"
  >
    <header class="wrap top">
      <button
        class="brand"
        aria-label="月映，返回观影大厅"
        @click="mode = 'home'"
      >
        <i class="brand-mark" aria-hidden="true"></i>月映 <em>Yueying</em>
      </button>
      <nav aria-label="主导航">
        <button
          :aria-current="mode === 'home' ? 'page' : undefined"
          @click="mode = 'home'"
        >
          观影大厅</button
        ><button
          :aria-current="mode === 'mine' ? 'page' : undefined"
          @click="mode = 'mine'"
        >
          我的房间
        </button>
        <button
          :aria-current="mode === 'public' ? 'page' : undefined"
          @click="mode = 'public'"
        >
          公开房间
        </button>
      </nav>

      <div class="top-end">
        <ThemeToggle :dark="dark" @click="appearance" />
        <button
          class="icon-btn"
          aria-label="个人与连接设置"
          :disabled="busy"
          @click="settings"
        >
          <Settings aria-hidden="true" />
        </button>
        <AccountMenu :service="service" />
      </div>
    </header>
    <div class="lobby-scene" aria-hidden="true"></div>
    <main class="wrap motion-lobby" @pointermove.passive="lightCard">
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
            <p v-if="codeError" role="alert" class="inline-error">
              {{ codeError }}
            </p>
            <div class="actions">
              <button class="primary" :disabled="busy">
                {{ busy ? "正在连接…" : "加入房间" }}
                <ArrowRight aria-hidden="true" />
              </button>
              <button
                class="secondary"
                type="button"
                :disabled="busy"
                @click="create"
              >
                <Plus aria-hidden="true" />创建房间
              </button>
            </div>
          </form>
        </div>
      </section>
      <p v-if="codeError && mode !== 'home'" role="alert" class="inline-error">
        {{ codeError }}
      </p>
      <span class="sort-status" role="status">{{ sortStatus }}</span>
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
        <div v-if="recent.length" v-room-order="moveRoom" class="cards">
          <div
            v-for="(r, index) in mode === 'home' ? recent.slice(0, 2) : recent"
            :key="r.invite"
            class="room-tile"
          >
            <button
              class="card"
              :class="{ sortable: recent.length > 1 }"
              :disabled="busy"
              @click="openRecent(r)"
            >
              <i class="thumb"></i
              ><span
                ><strong>{{ r.title }}</strong>
                <small>{{
                  r.guest && session
                    ? "绑定到此账号并进入"
                    : r.owner
                      ? "我创建的房间"
                      : "我加入的房间"
                }}</small> </span
              ><b v-if="recent.length === 1" aria-hidden="true">›</b>
            </button>
            <button
              v-if="recent.length > 1"
              type="button"
              class="sort-grip"
              :aria-label="`调整「${r.title}」顺序，方向键移动`"
              title="长按拖动，或用方向键调整顺序"
              @keydown="moveWithKey($event, index)"
            >
              <GripVertical aria-hidden="true" />
            </button>
          </div>
        </div>
        <p v-else-if="mineError" role="status">
          {{ mineError }} <button @click="mineReload++">重试</button>
        </p>
        <p v-else class="muted">
          {{ mineLoading ? "正在读取房间…" : "还没有加入过房间。" }}
        </p>
      </section>
      <section v-if="mode !== 'mine'" class="shelf">
        <div class="section-head">
          <h2>公开房间</h2>
          <button
            v-if="mode === 'home' && (rooms.length > 4 || more)"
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
        <p v-else-if="listing && !rooms.length" class="muted">正在获取房间…</p>
        <p v-else-if="!rooms.length" class="muted">
          {{
            search && mode === "public"
              ? "没有找到匹配的公开房间。"
              : "暂无公开房间。"
          }}
        </p>
        <div v-else class="cards">
          <button
            class="card room-card"
            v-for="r in mode === 'home' ? rooms.slice(0, 4) : rooms"
            :key="r.invite"
            :disabled="busy"
            :style="{ '--cover-x': coverPos(r.invite) }"
            @click="lookup(r.invite)"
          >
            <img
              v-if="r.cover"
              class="thumb"
              :src="coverSrc(r)"
              alt=""
              loading="lazy"
            />
            <i v-else class="thumb" aria-hidden="true"></i>
            <span class="card-main"><strong>{{ r.title }}</strong></span>
            <span v-if="r.creator" class="card-host"
              ><i class="avatar" aria-hidden="true">{{
                (r.creator || "映").slice(0, 1)
              }}</i
              ><span
                ><small>房主</small><strong>{{ r.creator }}</strong></span
              ></span
            >
            <b aria-hidden="true">→</b>
          </button>
        </div>
        <button
          v-if="mode === 'public' && more"
          class="secondary"
          :disabled="listing"
          @click="loadMore"
        >
          加载更多
        </button>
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
        <p v-if="error" role="alert" class="inline-error">{{ error }}</p>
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
        <p v-if="modal === 'create' && !session" class="muted">
          访客房间连续 30 天无人使用后自动清理。
        </p>
        <p v-if="error" role="alert" class="inline-error">{{ error }}</p>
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

<style scoped src="./lobby-motion.css"></style>
