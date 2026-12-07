// sites/omniai/adapter.mjs — OmniAI 适配器：声明本站点的全部差异。
// Sub2API 架构，面板 https://sub.omniai.cc/api/v1，网关 https://sub.omniai.cc/v1，
// 签到在 /api/checkin（不在 /api/v1 下）。无验证码，可纯 HTTP 登录。
import { httpJson, unwrap } from "../../core/http.mjs";
import { refreshSession, refreshPanelSession, persistRefreshed, ensureFreshPanelAuth, isPanelTokenExpired } from "../../core/panel.mjs";
import { ensureOmniKey } from "../../core/keys.mjs";
import { modelEntry, listModels } from "../../core/models.mjs";
import { classifyCheckin, runCheckin } from "../../core/checkin.mjs";
import { FALLBACK_MODELS } from "./models.mjs";

export const PROVIDER = "omniai";
export const ICON = "https://raw.githubusercontent.com/KerwinZheung/magpie-plugin-omniai/main/icon.svg";
export const DEFAULT_BASE = "https://sub.omniai.cc";

async function login(panelBase, email, password) {
  const r = await httpJson(`${panelBase}/auth/login`, { method: "POST", body: { email, password } });
  if (!r.ok) return { error: r.errText };
  const data = unwrap(r.json) ?? {};
  if (!data.access_token) {
    if (data.temp_token) return { error: "该账号开启了两步验证（2FA），本插件暂不支持，请改用 API key 方式登录" };
    return { error: "登录响应里没有 access_token" };
  }
  return { accessToken: data.access_token, refreshToken: data.refresh_token ?? "", user: data.user ?? null, expiresIn: data.expires_in ?? null };
}
async function currentUser(panelBase, token) {
  const r = await httpJson(`${panelBase}/auth/me`, { token });
  if (!r.ok) return null;
  return unwrap(r.json) ?? null;
}

export const omniaiAdapter = {
  id: PROVIDER,
  icon: ICON,
  name: "OmniAI",
  npm: "@ai-sdk/openai",
  baseUrl: DEFAULT_BASE,
  declareProvider(ctx) {
    return {
      name: "OmniAI", npm: "@ai-sdk/openai", api: ctx.apiBase,
      models: Object.fromEntries(FALLBACK_MODELS.map((id) => [id, modelEntry(id, {})])),
    };
  },
  loginMethods(ctx) {
    const panelBase = ctx.panelBase;
    const apiBase = ctx.apiBase;
    return [
      {
        type: "api",
        label: "OmniAI 账号登录（邮箱 + 密码，自动创建 key）",
        prompts: [
          { type: "text", key: "email", message: "OmniAI 登录邮箱（明文输入，方便核对）", placeholder: "you@example.com" },
          { type: "password", key: "password", message: "OmniAI 登录密码", placeholder: "••••••••" },
        ],
        async authorize(inputs) {
          const email = String(inputs?.email ?? "").trim();
          const password = String(inputs?.password ?? "");
          if (!email || !password) return { type: "failed", error: "需要填写邮箱和密码" };
          let session;
          try { session = await login(panelBase, email, password); }
          catch (err) { return { type: "failed", error: `无法连接 OmniAI：${String(err?.message ?? err)}` }; }
          if (session.error) return { type: "failed", error: session.error };
          const accessToken = session.accessToken;
          const refreshToken = session.refreshToken;
          let me = null;
          try { me = await currentUser(panelBase, accessToken); } catch { me = null; }
          if (!me) return { type: "failed", error: "登录成功但令牌校验失败（/auth/me 未通过）" };
          let keyInfo;
          try { keyInfo = await ensureOmniKey(panelBase, apiBase, accessToken, (base, k) => listModels(base, k)); }
          catch (err) { return { type: "failed", error: `获取 API key 失败：${String(err?.message ?? err)}` }; }
          if (keyInfo.error) return { type: "failed", error: `获取 API key 失败：${keyInfo.error}` };
          if (keyInfo.verified === false && keyInfo.warning) return { type: "failed", error: keyInfo.warning };
          return {
            type: "success", key: keyInfo.key, accountId: email,
            metadata: { email, accessToken, refreshToken, keyCreated: Boolean(keyInfo.created), userId: me?.id ?? null },
          };
        },
      },
      { type: "api", label: "OmniAI API key", placeholder: "sk-…" },
    ];
  },
  // 无自定义 loader：走 Magpie 默认 loader（baseURL + 保存的 key），不做请求改写。
  async loader(ctx, getAuth) {
    const auth = await getAuth();
    if (!auth?.key) return {};
    return { baseURL: ctx.apiBase, apiKey: auth.key };
  },
  async listModels(ctx, provider, auth) {
    const key = String(auth?.key ?? auth?.apiKey ?? auth?.metadata?.apiKey ?? "").trim();
    if (!key) return provider.models;
    try {
      const { models } = await listModels(ctx.apiBase, key);
      if (!models.length) return provider.models;
      return Object.fromEntries(models.map((id) => [id, modelEntry(id, {})]));
    } catch { return provider.models; }
  },
  async usage(ctx, getAuth) {
    const auth = await getAuth();
    if (!auth) return { windows: [] };
    const panelBase = ctx.panelBase;
    let token = String(auth?.metadata?.accessToken ?? "").trim();
    if (!token) return { windows: [] };
    let me = null;
    try { me = await currentUser(panelBase, token); } catch { me = null; }
    if (!me && auth?.metadata?.refreshToken) {
      try {
        const next = await refreshSession(panelBase, auth.metadata.refreshToken);
        if (next?.access_token) {
          token = next.access_token;
          me = await currentUser(panelBase, token);
          await persistRefreshed(ctx.input, PROVIDER, auth, next);
        }
      } catch { me = null; }
    }
    if (!me) return { windows: [], error: "登录已过期，请重新登录", signIn: "expired" };
    const windows = [];
    const balance = Number(me.balance ?? me.quota?.remaining ?? me.wallet?.balance);
    const unit = String(me.unit ?? me.quota?.unit ?? "USD");
    if (Number.isFinite(balance)) windows.push({ name: "余额", display: `${balance.toFixed(2)} ${unit}`, aside: true });
    const concurrency = Number(me.concurrency);
    if (Number.isFinite(concurrency) && concurrency > 0) windows.push({ name: "并发上限", display: String(concurrency), aside: true });
    const out = { plan: null, windows };
    if (Number.isFinite(balance)) out.balance = `${balance.toFixed(2)} ${unit}`;
    return out;
  },
  refreshLead: 5 * 60 * 1000,
  async refresh(ctx, stored) {
    const refreshToken = String(stored?.metadata?.refreshToken ?? stored?.refresh ?? "").trim();
    const signInExpired = () => { const e = new Error("登录已过期，请重新登录"); e.signIn = "expired"; return e; };
    if (!refreshToken) throw signInExpired();
    const r = await httpJson(`${ctx.panelBase}/auth/refresh`, { method: "POST", body: { refresh_token: refreshToken } });
    if (!r.ok) {
      if (r.status === 400 || r.status === 401 || r.status === 403) throw signInExpired();
      return {};
    }
    const data = unwrap(r.json) ?? {};
    if (!data.access_token) return {};
    return { ...stored, metadata: { ...(stored?.metadata ?? {}), accessToken: data.access_token, refreshToken: data.refresh_token || refreshToken } };
  },
  async checkin(ctx, getAuth) {
    let auth = await getAuth();
    try { auth = (await ensureFreshPanelAuth(ctx.input, PROVIDER, ctx.panelBase, auth)) || auth; } catch {}
    const token = String(auth?.metadata?.accessToken ?? auth?.access ?? auth?.accessToken ?? "").trim();
    if (!token) return { outcome: "failed", message: "未登录，无法签到（先 magpie plugin login omniai）" };
    const baseUrl = ctx.baseUrl;
    return runCheckin({
      getStatus: async () => {
        const r = await httpJson(`${baseUrl}/api/checkin/status`, { token });
        if (!r.ok) {
          const em = r.errText;
          if (/expired|过期|401|invalid token/i.test(String(em))) return { status: null, error: "登录已过期，请重新登录（magpie plugin login omniai）" };
          return { status: null, error: `读取签到状态失败：${em}` };
        }
        return { status: unwrap(r.json) ?? {} };
      },
      doClaim: async (status) => {
        const r = await httpJson(`${baseUrl}/api/checkin`, { method: "POST", token });
        if (!r.ok) return { ok: false, message: r.errText };
        const claimed = unwrap(r.json) ?? {};
        const amount = Number(claimed.amount);
        return { ok: true, amount: Number.isFinite(amount) ? amount : undefined, total: undefined, message: `签到成功，获得 $${Number.isFinite(amount) ? amount.toFixed(2) : "?"} 额度` };
      },
    });
  },
};

export const _omniaiInternal = { login, currentUser };
