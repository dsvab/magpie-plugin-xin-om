// sites/omniai/adapter.mjs — OmniAI 适配器：声明本站点的全部差异。
// Sub2API 架构，面板 https://sub.omniai.cc/api/v1，网关 https://sub.omniai.cc/v1，
// 签到在 /api/checkin（不在 /api/v1 下）。无验证码，可纯 HTTP 登录。
// 功能与星驰适配器对齐：自定义 loader（Responses 改写、Claude 身份补句默认开启、
// 固定 100/95 历史封装、UA 白名单、按分组换 key）、工具能力探测、多分组、
// 签到 + 余额窗口。Codex 自动续接不做：那是星驰 Responses 会话的续接脚本，
// 与 OmniAI 无关，故不加 codexAutoHandoff/codexAutoOpen 这两个死选项。
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";
import { httpJson, unwrap } from "../../core/http.mjs";
import { refreshSession, refreshPanelSession, persistRefreshed, ensureFreshPanelAuth, isPanelTokenExpired } from "../../core/panel.mjs";
import { panelRequest } from "../../core/panel.mjs";
import { ensureOmniKey, listGroups, collectGroupKeys, ensureGroupKeys, isActiveKey } from "../../core/keys.mjs";
import { modelEntry, listModels, isClaudeId, resolveModelLimits, withFallback } from "../../core/models.mjs";
import { classifyCheckin, runCheckin } from "../../core/checkin.mjs";
import { checkinWindow } from "../../core/usage.mjs";
import { probeToolSupport, cachedProbe, rememberProbe, mapWithLimit } from "../../core/probe.mjs";
import { DEFAULT_UA, pickUserAgent } from "../../core/ua.mjs";
import { normalizeResponsesBody as coreNormalize, withClaudeCodeIdentity as coreWithIdentity, CLAUDE_CODE_IDENTITY } from "../../core/responses.mjs";
import { packChatMessages } from "../../core/history.mjs";
import { FALLBACK_MODELS } from "./models.mjs";

export const PROVIDER = "omniai";
export const ICON = "https://raw.githubusercontent.com/KerwinZheung/magpie-plugin-omniai/main/icon.svg";
export const DEFAULT_BASE = "https://sub.omniai.cc";
const GROUPS_FILE = "omniai-groups.json";

export function apiKeyOf(auth) { return auth?.key ?? auth?.access ?? auth?.metadata?.apiKey ?? ""; }
export function panelTokenOf(auth) { return auth?.metadata?.accessToken ?? auth?.metadata?.panelToken ?? auth?.panelToken ?? ""; }
export function refreshTokenOf(auth) { return auth?.metadata?.refreshToken ?? auth?.refresh ?? ""; }
export function rateLabel(rate) { const n = Number(rate); return Number.isFinite(n) ? `${n}x` : "1x"; }
function groupUsable(group, balances) {
  if (!balances) return true;
  const pool = group.source === "dedicated" ? balances.dedicated : balances.balance;
  return Number.isFinite(pool) ? pool > 0 : true;
}
function withClaudeCodeIdentity(body) { return coreWithIdentity(body); }
// Responses 改写在共用核心 core/responses.mjs，Claude 判定用 core/models 的 isClaudeId
//（比星驰的 startsWith("claude-") 更宽，覆盖 OmniAI 清单里可能出现的 claude 系名字）。
export function normalizeResponsesBody(text, { historyPacking = true } = {}) {
  return coreNormalize(text, { historyPacking, isClaude: isClaudeId });
}
function sameOriginAsBase(input, baseUrl) {
  try {
    const target = new URL(input?.url ?? String(input), String(baseUrl));
    return target.origin === new URL(String(baseUrl)).origin;
  } catch { return false; }
}
async function readGroupCache(ctx) {
  if (!ctx.magpieDir) return null;
  const paths = [joinPath(ctx.magpieDir, GROUPS_FILE), joinPath(dirname(fileURLToPath(import.meta.url)), GROUPS_FILE)];
  for (const p of paths) {
    try { const data = JSON.parse(await readFile(p, "utf8")); if (data && typeof data === "object") return data; } catch {}
  }
  return null;
}
async function writeGroupCache(ctx, data) {
  if (!ctx.magpieDir) return;
  try { await writeFile(joinPath(ctx.magpieDir, GROUPS_FILE), JSON.stringify(data), "utf8"); } catch {}
}
async function readPanelBalances(panelBase, token, ua) {
  try {
    const res = await panelRequest(panelBase, "/user/profile", { token, ua });
    if (!res.ok) return null;
    return { balance: Number(res.data?.balance), dedicated: Number(res.data?.dedicated_balance) };
  } catch { return null; }
}

async function login(panelBase, email, password) {
  // 面板接口在 /api/v1 下（panelBase 本身是 https://sub.omniai.cc，不带 /api/v1，
  // 所以这里必须显式补上；之前写成 /auth/login 是错的，真实面板会 404）。
  const r = await httpJson(`${panelBase}/api/v1/auth/login`, { method: "POST", body: { email, password } });
  if (!r.ok) return { error: r.errText };
  const data = unwrap(r.json) ?? {};
  if (!data.access_token) {
    if (data.temp_token) return { error: "该账号开启了两步验证（2FA），本插件暂不支持，请改用 API key 方式登录" };
    return { error: "登录响应里没有 access_token" };
  }
  return { accessToken: data.access_token, refreshToken: data.refresh_token ?? "", user: data.user ?? null, expiresIn: data.expires_in ?? null };
}
async function currentUser(panelBase, token) {
  const r = await httpJson(`${panelBase}/api/v1/auth/me`, { token });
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
      models: Object.fromEntries(FALLBACK_MODELS.map((id) => [id, modelEntry(id, { ...resolveModelLimits(id, ctx.siteOptions), apiUrl: ctx.apiBase })])),
    };
  },
  loginMethods(ctx) {
    const panelBase = ctx.panelBase;
    const apiBase = ctx.apiBase;
    const ua = pickUserAgent(null, ctx.userAgent);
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
          // 多分组：登录时为每个分组配一把 key（现成的优先，没有就新建 magpie-g<id>），
          // 与星驰的登录行为一致；失败不拦登录，分组路由在模型同步时再补。
          let groupKeys = {}, primaryGroup = 0;
          try {
            const { groups, groupKeys: gk, keyGroups } = await ensureGroupKeys(panelBase, accessToken, ua, keyInfo.key);
            groupKeys = gk; primaryGroup = keyGroups[keyInfo.key] ?? 0;
            ctx.groupCache = { groups: Object.fromEntries(groups.map((g) => [String(g.id), { name: g.name, rate: g.rate, source: g.source }])), models: {}, primary: primaryGroup };
            await writeGroupCache(ctx, ctx.groupCache);
          } catch {}
          return {
            type: "success", key: keyInfo.key, accountId: email,
            metadata: { email, accessToken, refreshToken, keyCreated: Boolean(keyInfo.created), userId: me?.id ?? null, groupKeys, primaryGroup, modelGroups: {} },
          };
        },
      },
      { type: "api", label: "OmniAI API key", placeholder: "sk-…" },
    ];
  },
  async loader(ctx, getAuth) {
    const auth = await getAuth();
    const key = apiKeyOf(auth);
    if (!key) return {};
    const baseUrl = ctx.apiBase;
    const historyPacking = ctx.historyPacking;
    return {
      baseURL: baseUrl, apiKey: key,
      async fetch(input, init) {
        const headers = new Headers(init?.headers ?? input?.headers);
        const credentialAllowed = sameOriginAsBase(input, baseUrl);
        if (credentialAllowed) {
          if (!headers.get("authorization") && !headers.has("x-api-key")) headers.set("authorization", `Bearer ${key}`);
        } else { headers.delete("authorization"); headers.delete("x-api-key"); }
        let claudeRequest = false;
        const multipart = headers.get("content-type")?.includes("multipart");
        let body = init?.body;
        if (body == null && !multipart && input instanceof Request && input.body) body = await input.clone().arrayBuffer();
        let replayable = false, originalText = null, encode = null;
        if (body != null && !multipart) {
          const sourceBody = body;
          const text = typeof sourceBody === "string" ? sourceBody : new TextDecoder().decode(sourceBody);
          // 先做一次不打包的改写，拿到模型名做分组路由与 Claude 判定。
          let normalized = normalizeResponsesBody(text, { historyPacking: false });
          if (credentialAllowed) {
            try {
              const parsed = JSON.parse(normalized);
              const currentAuth = await getAuth();
              const routing = ctx.groupRoutes.get(apiKeyOf(currentAuth)) ?? currentAuth?.metadata ?? {};
              const group = routing.modelGroups?.[parsed?.model];
              const groupKey = routing.groupKeys?.[group];
              if (group && !groupKey) return Response.json({ error: { code: "group_key_unavailable", message: "The API key for this OmniAI model group is unavailable. Refresh the model list or sign in again." } }, { status: 503 });
              if (groupKey) {
                if (headers.has("x-api-key")) headers.set("x-api-key", groupKey);
                if (headers.has("authorization")) headers.set("authorization", `Bearer ${groupKey}`);
              }
              if (parsed && typeof parsed === "object" && isClaudeId(parsed.model)) {
                const identified = withClaudeCodeIdentity(parsed);
                if (identified !== parsed) normalized = JSON.stringify(identified);
              }
            } catch {}
          }
          originalText = normalized;
          encode = typeof sourceBody === "string" ? (v) => v : (v) => (v === text ? sourceBody : new TextEncoder().encode(v));
          try {
            const parsed = JSON.parse(originalText);
            claudeRequest = isClaudeId(parsed?.model);
          } catch {}
          // Responses 体走完整改写（含 100/95 历史封装）；Chat Completions 体
          // （messages 字段）不做 Responses 改写，但同样走固定 100/95 历史封装，
          // 再补 Claude 身份。两站、两种体都是一条规则。
          let serialized = originalText;
          try {
            const parsed = JSON.parse(originalText);
            if (parsed && typeof parsed === "object" && "input" in parsed) {
              serialized = normalizeResponsesBody(originalText, { historyPacking });
            } else if (parsed && typeof parsed === "object" && Array.isArray(parsed.messages)) {
              let out = parsed;
              if (historyPacking) out = { ...out, messages: packChatMessages(out.messages) };
              if (claudeRequest) {
                const identified = withClaudeCodeIdentity(out);
                if (identified !== out) out = identified;
              }
              serialized = JSON.stringify(out);
            } else if (claudeRequest && parsed && typeof parsed === "object") {
              const identified = withClaudeCodeIdentity(parsed);
              if (identified !== parsed) serialized = JSON.stringify(identified);
            }
          } catch {}
          body = encode(serialized);
          replayable = true;
        }
        if (!claudeRequest) headers.set("user-agent", pickUserAgent(headers.get("user-agent"), ctx.userAgent));
        const redirect = headers.has("x-api-key") ? "manual" : init?.redirect;
        let uaRetried = false;
        for (;;) {
          const fetched = await fetch(input, { ...init, headers, body, redirect });
          const canFallbackUa = !claudeRequest && fetched.status === 403 && replayable && !uaRetried && headers.get("user-agent") !== DEFAULT_UA;
          if (canFallbackUa) {
            const peek = await fetched.clone().text().catch(() => "");
            if (peek.includes("client_not_allowed")) {
              uaRetried = true;
              headers.set("user-agent", DEFAULT_UA);
              if (fetched.body) await fetched.body.cancel().catch(() => {});
              continue;
            }
          }
          return fetched;
        }
      },
    };
  },
  async listModels(ctx, provider, auth) {
    const key = apiKeyOf(auth);
    if (!key) return provider.models;
    const ua = pickUserAgent(null, ctx.userAgent);
    const token = String(panelTokenOf(auth) ?? "").trim();
    const panelBase = ctx.panelBase;
    if (token) {
      try {
        // 多分组：每组一把 key。新建 key 的命名与星驰一致用 magpie-g<id>；
        // 登录时的单 key 兜底仍是 OmniAI 原来的 magpie-1（没有分组信息时才建）。
        const { groups, groupKeys, keyGroups } = await collectGroupKeys(panelBase, token, ua, key);
        if (Object.keys(groupKeys).length) {
          const savedPrimary = Number(auth?.metadata?.primaryGroup ?? 0);
          const primary = savedPrimary && (!groupKeys[savedPrimary] || groupKeys[savedPrimary] === key) ? savedPrimary : keyGroups[key] ?? 0;
          ctx.groupCache = { groups: Object.fromEntries(groups.map((g) => [String(g.id), { name: g.name, rate: g.rate, source: g.source }])), models: {}, primary };
          await writeGroupCache(ctx, ctx.groupCache);
          const out = {};
          const toolProbes = [];
          const modelGroup = new Map();
          const balances = await readPanelBalances(panelBase, token, ua);
          const rateSeen = new Map();
          for (const g of groups) { const label = rateLabel(g.rate); rateSeen.set(label, (rateSeen.get(label) ?? 0) + 1); }
          const orderedGroups = [...groups].sort((a, b) => Number(groupUsable(b, balances)) - Number(groupUsable(a, balances)) || Number(b.id === primary) - Number(a.id === primary));
          for (const g of orderedGroups) {
            const gkey = groupKeys[g.id];
            if (!gkey) continue;
            const { rows } = await listModels(ctx.apiBase, gkey, ua);
            for (const row of rows) {
              const id = row?.id;
              if (!id || id.startsWith("gpt-image") || Object.hasOwn(out, id)) continue;
              const label = rateLabel(g.rate);
              const baseName = row.display_name ?? id;
              const name = `${baseName} · ${label}` + (rateSeen.get(label) > 1 && g.name ? `（${g.name}）` : "") + (groupUsable(g, balances) ? "" : "（余额不足）");
              const entry = modelEntry(id, { name, ...resolveModelLimits(id, ctx.siteOptions), apiUrl: ctx.apiBase, rate: g.rate });
              out[id] = entry;
              toolProbes.push({ id, key: gkey, entry });
              if (!modelGroup.has(id)) modelGroup.set(id, g.id);
            }
          }
          if (ctx.groupCache) { ctx.groupCache.models = Object.fromEntries(modelGroup); ctx.groupCache.primary = primary; }
          await writeGroupCache(ctx, ctx.groupCache);
          await mapWithLimit(toolProbes, 4, async ({ id, key: pkey, entry }) => {
            const cached = cachedProbe(ctx.apiBase, pkey, id);
            const value = cached !== undefined ? cached : await probeToolSupport(ctx.apiBase, pkey, id, ua);
            if (value === null) return;
            if (cached === undefined) rememberProbe(ctx.apiBase, pkey, id, value);
            entry.tool_call = value; entry.capabilities.toolcall = value;
          });
          const modelGroups = Object.fromEntries(modelGroup);
          ctx.groupRoutes.set(key, { groupKeys, modelGroups });
          try {
            await ctx.input?.client?.auth?.set?.({ path: { id: PROVIDER }, body: { ...auth, metadata: { ...(auth?.metadata ?? {}), groupKeys, primaryGroup: primary, modelGroups } } });
          } catch {}
          // 分组都在但 /v1/models 全失败：out 是空对象，直接返回会把模型
          // 列表清空。按官方规范兜底返回 provider.models 并打 fellBack 标记。
          if (!Object.keys(out).length) return withFallback(provider.models, "网关暂时拉不到清单，已保留上次的列表");
          return out;
        }
      } catch {}
    }
    // 无面板 token（API key 登录）或无分组：单 key 走实时清单 + 工具探测。
    const cache = ctx.groupCache ?? (await readGroupCache(ctx));
    const { models, rows } = await listModels(ctx.apiBase, key, ua);
    if (!models.length) return provider.models;
    const out = {};
    for (const row of rows) {
      const id = row?.id;
      if (!id || id.startsWith("gpt-image")) continue;
      const groupId = cache?.models?.[id] ?? cache?.primary;
      const group = groupId ? cache?.groups?.[String(groupId)] : null;
      const label = group ? rateLabel(group.rate) : "";
      const name = group ? `${row.display_name ?? id} · ${label}` : (row.display_name ?? id);
      out[id] = modelEntry(id, { name, ...resolveModelLimits(id, ctx.siteOptions), apiUrl: ctx.apiBase, rate: group?.rate });
    }
    await mapWithLimit(Object.keys(out), 4, async (id) => {
      const cached = cachedProbe(ctx.apiBase, key, id);
      if (cached !== undefined) { out[id].tool_call = cached; out[id].capabilities.toolcall = cached; return; }
      const probed = await probeToolSupport(ctx.apiBase, key, id, ua);
      if (probed === null) return;
      rememberProbe(ctx.apiBase, key, id, probed);
      out[id].tool_call = probed; out[id].capabilities.toolcall = probed;
    });
    return out;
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
    const dedicated = Number(me.dedicated_balance);
    if (Number.isFinite(dedicated)) windows.push({ name: "专属额度", display: `${dedicated.toFixed(2)} 额度`, aside: true });
    // 签到窗口：与星驰的 usage 一致，有面板 token 时才读，3 秒超时，读不到不拖垮用量。
    try {
      const r = await httpJson(`${ctx.baseUrl}/api/checkin/status`, { token, timeout: 3000 });
      if (r.ok) {
        const status = unwrap(r.json) ?? {};
        const w = checkinWindow(status);
        if (w) windows.push(w);
      }
    } catch {}
    const out = { plan: null, windows };
    if (Number.isFinite(balance)) out.balance = `${balance.toFixed(2)} ${unit}`;
    return out;
  },
  refreshLead: 5 * 60 * 1000,
  // 按官方文档写 refresh：返回 {access, refresh, expires} 顶层字段（宿主
  // 合并进已保存的账号）。access 必须是面板的新 access_token；同时用 key
  // 字段把网关 API key 原样带回来（loader 优先读 key），panelToken 同步
  // 到顶层，metadata 同步一份。expires 只有响应给了 expires_in 才填。
  // 注意：宿主只对带 expires 的账号在过期前调用 refresh；纯 API key
  // 登录的账号没有 expires，宿主不会调这个钩子，面板续期仍靠 usage /
  // checkin 里的 ensureFreshPanelAuth 兜底。
  async refresh(ctx, stored) {
    const refreshToken = String(stored?.metadata?.refreshToken ?? stored?.refresh ?? "").trim();
    const signInExpired = () => { const e = new Error("登录已过期，请重新登录"); e.signIn = "expired"; return e; };
    if (!refreshToken) throw signInExpired();
    const r = await httpJson(`${ctx.panelBase}/api/v1/auth/refresh`, { method: "POST", body: { refresh_token: refreshToken } });
    if (!r.ok) {
      if (r.status === 400 || r.status === 401 || r.status === 403) throw signInExpired();
      return {};
    }
    const data = unwrap(r.json) ?? {};
    if (!data.access_token) return {};
    const nextRefresh = data.refresh_token || refreshToken;
    const expires = typeof data.expires_in === "number" && data.expires_in > 0 ? Date.now() + data.expires_in * 1000 : undefined;
    const key = String(stored?.key ?? "").trim();
    return {
      access: data.access_token,
      refresh: nextRefresh,
      ...(expires ? { expires } : {}),
      panelToken: data.access_token,
      ...(key ? { key } : {}),
      metadata: { ...(stored?.metadata ?? {}), accessToken: data.access_token, refreshToken: nextRefresh, panelToken: data.access_token },
    };
  },
  async checkin(ctx, getAuth) {
    if (ctx.checkinEnabled === false) return { outcome: "inactive", message: "已在插件设置里关闭自动签到（checkinEnabled=false）" };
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

export const _omniaiInternal = { login, currentUser, normalizeResponsesBody, withClaudeCodeIdentity, apiKeyOf, panelTokenOf, refreshTokenOf, rateLabel };
