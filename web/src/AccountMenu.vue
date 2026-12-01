<script setup lang="ts">
import { computed, nextTick, ref, onMounted, onUnmounted, watch } from "vue";
import alipayIcon from "./art/providers/alipay.svg";
import huaweiIcon from "./art/providers/huawei.svg";
import wechatIcon from "./art/providers/wechat.svg";
import qqIcon from "./art/providers/qq.svg";
import { api } from "./api";
import ProfileEditor from "./ProfileEditor.vue";
import {
  ArrowRight,
  Check,
  Copy,
  Eye,
  EyeOff,
  LockKeyhole,
  Mail,
  UserRound,
  X,
} from "@lucide/vue";
import {
  providerName,
  refreshProfile,
  session,
  signIn,
  signInEmail,
  signOut,
  startSocial,
  finishSocial,
} from "./account";
const menu = ref<HTMLElement>();
const trigger = ref<HTMLButtonElement>();
const showPassword = ref(false);
const open = ref(false),
  register = ref(false),
  handle = ref(""),
  password = ref(""),
  busy = ref(false);
const notice = ref<{ kind: "success" | "error" | "pending"; text: string }>();
const emailMode = ref(false), email = ref(""), code = ref("");
const cooldown = ref(0);
let timer: ReturnType<typeof setInterval> | undefined;
onUnmounted(() => clearInterval(timer));
function sendCode() {
  return run(async () => {
    await api("account/email/send", null, {email: email.value});
    code.value = "";
    cooldown.value = 60;
    clearInterval(timer);
    timer = setInterval(() => {
      if (--cooldown.value <= 0) clearInterval(timer);
    },1000);
    return "验证码已发送，10 分钟内有效";
  });
}
const providerIcons: Partial<Record<string, string>> = {
  alipay: alipayIcon,
  huawei: huaweiIcon,
  wechat: wechatIcon,
  qq: qqIcon,
};
type Provider = { id: string; name: string; enabled: boolean };
const props = defineProps<{ service?: string }>();
const options = ref<Provider[]>(),
  listError = ref(""),
  retry = ref(0);
const enabledProviders = computed(
  () => options.value?.filter((p) => p.enabled) ?? [],
);
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
function selectProvider(id: string) {
  if (id === "email") {
    register.value = false;
    notice.value = undefined;
    emailMode.value = true;
    nextTick(() => menu.value?.querySelector<HTMLInputElement>("#login-email")?.focus());
    return;
  }
  return run(() => startSocial(id));
}
// Start discovery before the panel opens and reuse it across open/close cycles.
watch(
  [() => props.service, () => !!session.value, retry],
  async ([, signedIn], _, cleanup) => {
    options.value = undefined;
    listError.value = "";
    if (signedIn) return;
    const controller = new AbortController();
    cleanup(() => controller.abort());
    try {
      const list = await api<Provider[]>(
        "account/providers?include=email",
        null,
        undefined,
        controller.signal,
      );
      if (!controller.signal.aborted) options.value = list;
    } catch (e) {
      if (!controller.signal.aborted) listError.value = errorText(e);
    }
  },
  { immediate: true },
);
const brokenAvatar = ref("");
const editing = ref(false);
watch(
  () => session.value?.id,
  () => {
    editing.value = false;
    register.value = false;
    emailMode.value = false;
    code.value = "";
    showPassword.value = false;
  },
);
function profileSaved() {
  editing.value = false;
  notice.value = { kind: "success", text: "个人资料已保存" };
}
async function copyAccountId(id: string) {
  try {
    await navigator.clipboard.writeText(id);
    notice.value = { kind: "success", text: "账号 ID 已复制" };
  } catch {
    notice.value = { kind: "error", text: "复制失败，可选中账号 ID 手动复制" };
  }
}
watch(
  () => session.value?.avatarUrl,
  () => {
    brokenAvatar.value = "";
  },
);
async function loadProfile() {
  try {
    await refreshProfile();
  } catch (e) {
    if (open.value && !busy.value)
      notice.value = { kind: "error", text: errorText(e) };
  }
}
function close(returnFocus = false) {
  if (busy.value) return;
  open.value = false;
  showPassword.value = false;
  if (returnFocus) nextTick(() => trigger.value?.focus());
}
watch(open, (visible, _, cleanup) => {
  if (!visible) {
    code.value = "";
    password.value = "";
    showPassword.value = false;
    return;
  }
  const outside = (event: PointerEvent) => {
    if (!menu.value?.contains(event.target as Node)) close();
  };
  const escape = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      close(true);
    }
  };
  document.addEventListener("pointerdown", outside);
  document.addEventListener("keydown", escape);
  cleanup(() => {
    document.removeEventListener("pointerdown", outside);
    document.removeEventListener("keydown", escape);
  });
});
function toggle() {
  open.value = !open.value;
  editing.value = false;
  if (!busy.value) notice.value = undefined;
  if (open.value && session.value) void loadProfile();
}
async function run(fn: () => Promise<void | string>, success?: string) {
  if (busy.value) return;
  busy.value = true;
  notice.value = undefined;
  try {
    const text = (await fn()) || success;
    if (text) notice.value = { kind: "success", text };
    password.value = "";
  } catch (e) {
    notice.value = { kind: "error", text: errorText(e) };
  } finally {
    busy.value = false;
  }
}
onMounted(() => {
  if (!new URL(location.href).searchParams.has("state")) {
    void loadProfile();
    return;
  }
  open.value = true;
  void run(() => {
    notice.value = { kind: "pending", text: "正在确认授权结果…" };
    return finishSocial();
  });
});
</script>
<template>
  <div ref="menu" class="account-menu">
    <button
      ref="trigger"
      class="account-trigger"
      :aria-expanded="open"
      :disabled="busy"
      @click="toggle"
    >
      <span v-if="session" class="profile-avatar" aria-hidden="true">
        <img
          v-if="session.avatarUrl && brokenAvatar !== session.avatarUrl"
          :src="session.avatarUrl"
          alt=""
          referrerpolicy="no-referrer"
          @error="brokenAvatar = session.avatarUrl"
        />
        <template v-else>{{ Array.from(session.name)[0] }}</template>
      </span>
      <UserRound v-else class="login-symbol" aria-hidden="true" />
      <span>{{ session ? session.name : "账号登录" }}</span>
    </button>
    <section v-if="open" class="account-panel" aria-label="账号">
      <header class="account-cover">
        <h3>
          {{ session ? "个人资料" : register ? "注册月映账号" : "登录月映" }}
        </h3>
        <button
          class="account-close"
          type="button"
          :disabled="busy"
          aria-label="关闭账号面板"
          @click="close(true)"
        >
          <X aria-hidden="true" />
        </button>
      </header>
      <div class="account-body">
        <p
          v-if="notice"
          class="account-notice"
          :class="notice.kind"
          :role="notice.kind === 'error' ? 'alert' : 'status'"
        >
          {{ notice.text }}
        </p>
        <ProfileEditor
          v-if="session && editing"
          :key="session.id"
          :account="session"
          @busy="busy = $event"
          @cancel="editing = false"
          @saved="profileSaved"
        />
        <div v-else-if="session" class="profile-card">
          <span class="profile-avatar large" aria-hidden="true">
            <img
              v-if="session.avatarUrl && brokenAvatar !== session.avatarUrl"
              :src="session.avatarUrl"
              alt=""
              referrerpolicy="no-referrer"
              @error="brokenAvatar = session.avatarUrl"
            />
            <template v-else>{{ Array.from(session.name)[0] }}</template>
          </span>
          <div>
            <strong>{{ session.name }}</strong>
            <p>{{ providerName(session.provider) }}登录</p>
            <p v-if="session.avatarUrl && brokenAvatar === session.avatarUrl">
              头像图片加载失败，已使用昵称首字
            </p>
          </div>
          <dl>
            <dt>月映账号 ID</dt>
            <dd>
              <span class="account-id-value" :title="session.id">{{
                session.id
              }}</span>
              <button
                class="profile-action"
                type="button"
                aria-label="复制完整账号 ID"
                @click="copyAccountId(session.id)"
              >
                <Check
                  v-if="notice?.text === '账号 ID 已复制'"
                  :size="14"
                  aria-hidden="true"
                />
                <Copy v-else :size="14" aria-hidden="true" />
                {{ notice?.text === "账号 ID 已复制" ? "已复制" : "复制" }}
              </button>
            </dd>
          </dl>
          <button
            type="button"
            :disabled="busy"
            @click="
              editing = true;
              notice = undefined;
            "
          >
            编辑个人资料
          </button>
        </div>
        <form v-if="!session && emailMode" class="login-form" @submit.prevent="run(() => signInEmail(email, code), '邮箱登录成功')">
          <div class="credential">
            <label for="login-email">邮箱</label>
            <div class="credential-input"><Mail aria-hidden="true" /><input id="login-email" v-model.trim="email" type="email" autocomplete="email" maxlength="254" placeholder="输入邮箱地址" required :disabled="busy" @input="code = ''" /></div>
          </div>
          <div class="credential">
            <label for="login-code">验证码</label>
            <div class="credential-input">
              <input id="login-code" v-model="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" placeholder="6 位数字" required />
              <button class="email-send" type="button" :disabled="busy || cooldown > 0 || !email" @click="sendCode">{{ cooldown ? cooldown + ' 秒后重发' : '获取验证码' }}</button>
            </div>
          </div>
          <small>首次验证后将创建月映账号。</small>
          <button class="auth-submit" :disabled="busy">验证并登录<ArrowRight aria-hidden="true" /></button>
          <button class="auth-switch" type="button" :disabled="busy" @click="emailMode = false; notice = undefined; code = ''">返回其他登录方式</button>
        </form>
        <form
          class="login-form"
          v-if="!session && !emailMode"
          @submit.prevent="
            run(
              () => signIn(register, handle, password),
              register ? '账号已创建并登录' : '登录成功',
            )
          "
        >
          <div class="credential">
            <label for="yueying-handle">账号</label>
            <div class="credential-input">
              <UserRound aria-hidden="true" />
              <input
                id="yueying-handle"
                v-model="handle"
                required
                maxlength="32"
                autocomplete="username"
                :placeholder="
                  register ? '3–32 位字母、数字或下划线' : '输入月映账号'
                "
              />
            </div>
          </div>
          <div class="credential">
            <label for="yueying-password">密码</label>
            <div class="credential-input">
              <LockKeyhole aria-hidden="true" />
              <input
                id="yueying-password"
                v-model="password"
                required
                :type="showPassword ? 'text' : 'password'"
                :autocomplete="register ? 'new-password' : 'current-password'"
                :placeholder="register ? '至少 10 字节' : '输入密码'"
              />
              <button
                type="button"
                class="password-eye"
                :aria-label="showPassword ? '隐藏密码' : '显示密码'"
                :aria-pressed="showPassword"
                @click="showPassword = !showPassword"
              >
                <component
                  :is="showPassword ? EyeOff : Eye"
                  aria-hidden="true"
                />
              </button>
            </div>
          </div>
          <button class="auth-submit" :disabled="busy">
            {{ register ? "注册并登录" : "登录"
            }}<ArrowRight aria-hidden="true" />
          </button>
        </form>
        <div v-if="!session && !emailMode" class="social-login">
          <div class="social-heading">
            <h4 v-if="!options || enabledProviders.length">其他登录方式</h4>
            <button
              type="button"
              class="auth-switch"
              :disabled="busy"
              @click="
                register = !register;
                showPassword = false;
                notice = undefined;
              "
            >
              {{ register ? "已有账号，去登录" : "注册账号" }}
            </button>
          </div>
          <div class="provider-row" :aria-busy="!options && !listError">
            <div v-if="listError" class="provider-status" role="status">
              登录方式加载失败
              <button type="button" @click="retry++">重试</button>
            </div>
            <span v-else-if="!options" class="provider-status" role="status"
              >加载中…</span
            >
            <span v-else-if="!enabledProviders.length" class="provider-status"
              >当前仅支持账号密码登录</span
            >
            <div
              v-else
              class="providers"
              role="group"
              aria-label="其他登录方式"
            >
              <button
                v-for="p in enabledProviders"
                :key="p.id"
                type="button"
                :aria-label="p.name"
                :title="`使用${p.name}登录`"
                :disabled="busy"
                @click="selectProvider(p.id)"
              >
                <img
                  v-if="providerIcons[p.id]"
                  class="provider-icon"
                  :src="providerIcons[p.id]"
                  alt=""
                  width="26"
                  height="26"
                />
                <Mail v-else-if="p.id === 'email'" class="provider-icon" aria-hidden="true" />
                <span v-else>{{ p.name }}</span>
              </button>
            </div>
          </div>
        </div>
        <button
          class="account-signout"
          v-if="session && !editing"
          :disabled="busy"
          @click="run(signOut, '已退出月映账号')"
        >
          退出账号
        </button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.account-trigger {
  min-height: 44px;
  padding: 4px 6px;
  gap: 6px;
  border: 0;
  background: transparent;
  color: inherit;
  font-size: 14px;
  font-weight: 550;
}
.login-symbol {
  width: 18px;
  height: 18px;
}
.account-trigger:hover,
.account-trigger[aria-expanded="true"] {
  color: var(--accent);
}

.account-menu .account-panel {
  --button-ink: var(--on-accent, #251e31);
  width: min(352px, calc(100vw - 32px));
  padding: 0;
  border-radius: 20px;
  overflow: auto;
  overscroll-behavior: contain;
  max-height: min(75dvh, 660px);
  scrollbar-width: thin;
  box-shadow:
    0 18px 50px #17152530,
    0 2px 8px #17152512;
}
.account-cover {
  position: relative;
  display: flex;
  align-items: flex-end;
  min-height: 94px;
  padding: 19px 22px;
  background:
    linear-gradient(95deg, #18223cda, #1b26354d 70%, #13162245),
    var(--art) 72% 66% / cover;
  color: white;
}
.account-cover h3 {
  margin: 0;
  font-size: 23px;
  line-height: 1.3;
}
.account-panel button {
  margin: 0;
}
.account-cover .account-close {
  position: absolute;
  top: 7px;
  right: 8px;
  width: 36px;
  height: 36px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  color: white;
  background: #11192e71;
}
.account-close svg {
  width: 17px;
  height: 17px;
}
.account-body {
  padding: 18px 22px 20px;
}
.login-form {
  display: grid;
  gap: 14px;
}
.account-panel .credential label {
  display: block;
  font-size: 13px;
  font-weight: 650;
  margin: 0 0 5px;
}
.credential-input {
  display: flex;
  align-items: center;
  gap: 9px;
  padding-inline: 12px 4px;
  border: 1px solid var(--line);
  border-radius: 11px;
  background: color-mix(in srgb, var(--paper) 70%, var(--card));
  color: var(--muted);
}
.credential-input:focus-within {
  border-color: var(--accent);
  outline: 2px solid color-mix(in srgb, var(--accent) 20%, transparent);
}
.credential-input svg {
  width: 17px;
  height: 17px;
}
.credential-input input {
  flex: 1;
  min-width: 0;
  height: 44px;
  padding: 0;
  font-size: 16px;
  background: transparent;
  color: var(--ink);
  border: 0;
  outline: none;
}
.password-eye {
  display: grid;
  place-items: center;
  min-width: 40px;
  min-height: 44px;
  color: var(--muted);
}
.email-send {
  white-space: nowrap;
  min-height: 44px;
  padding-inline: 8px;
  color: var(--accent);
}
.auth-submit,
.profile-card > button {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  width: 100%;
  min-height: 44px;
  border-radius: 11px;
  font-weight: 650;
  color: var(--button-ink);
  background: var(--accent);
}
.auth-submit svg {
  width: 16px;
}
.auth-switch,
.account-signout {
  justify-self: center;
  color: var(--accent);
  font-size: 14px;
  min-height: 36px;
}
.social-login {
  margin-top: 18px;
  padding-top: 10px;
  border-top: 1px solid var(--line);
}
.social-heading,
.provider-row,
.social-login .providers {
  display: flex;
  align-items: center;
}
.social-heading {
  justify-content: space-between;
  min-height: 36px;
}
.social-heading h4 {
  margin: 0;
  color: var(--muted);
  font-size: 13px;
  font-weight: 500;
}
.social-heading .auth-switch {
  margin-left: auto;
  padding-inline: 8px;
}
.provider-row {
  min-height: 46px;
  justify-content: center;
}
.social-login .providers {
  justify-content: center;
  gap: clamp(4px, 2vw, 16px);
}
.providers button {
  display: grid;
  place-items: center;
  min-width: 44px;
  height: 44px;
  padding: 4px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--ink);
}
.provider-icon {
  display: block;
  width: 26px;
  height: 26px;
  object-fit: contain;
}
.dark .provider-icon {
  filter: brightness(1.18);
}
.provider-status {
  color: var(--muted);
  font-size: 13px;
}
.provider-status button {
  min-height: 44px;
  color: var(--accent);
}
.profile-card {
  margin: 0;
  gap: 14px;
}
.account-signout {
  display: block;
  margin: 7px auto 0 !important;
  color: var(--muted);
}
@media (hover: hover) {
  .auth-submit:enabled:hover,
  .profile-card > button:enabled:hover {
    filter: brightness(1.08);
  }
  .auth-switch:enabled:hover,
  .password-eye:enabled:hover {
    color: var(--ink);
  }
  .providers button:enabled:hover .provider-icon {
    opacity: 0.8;
  }
}
</style>
