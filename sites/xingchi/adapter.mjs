// sites/xingchi/adapter.mjs — 星驰适配器：声明本站点的全部差异。
// 核心（core/*）不知道站点名；这里声明登录、签到、分組、Responses 改写、UA、探测。
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";
import { httpJson } from "../../core/http.mjs";
import { panelRequest, panelSucceeded, refreshPanelSession, persistRefreshed } from "../../core/panel.mjs";
import { listGroups, listPanelKeys, resolvePanelApiKey, resolveGroupId, ensureGroupKeys, collectGroupKeys, isActiveKey } from "../../core/keys.mjs";
import { modelEntry, listModels, withFallback } from "../../core/models.mjs";
import { classifyCheckin, runCheckin } from "../../core/checkin.mjs";
import { parseGatewayUsage, checkinWindow } from "../../core/usage.mjs";
import { probeToolSupport, cachedProbe, rememberProbe, mapWithLimit } from "../../core/probe.mjs";
import { ALLOWED_UA_TOKENS, UA_PRESETS, DEFAULT_UA, uaToken, resolveUserAgent, pickUserAgent } from "../../core/ua.mjs";
import { MODELS, CLAUDE_OPUS_MODELS, isClaudeModel, liveModelLimit, modelDisplayName } from "./models.mjs";
import { packResponsesHistory, packChatMessages, countResponsesModelTurns } from "../../core/history.mjs";
import { normalizeResponsesBody as coreNormalize, withClaudeCodeIdentity as coreWithIdentity } from "../../core/responses.mjs";
import { openBrowserSession } from "./browser.mjs";

export const PROVIDER = "xingchi";
export const ICON = "https://raw.githubusercontent.com/2228293026/magpie-plugin-xingchi/main/icon.svg";
export const BASE_URL = "https://api.xingchiapi.com/v1";
export const PANEL_SITE = "https://xingchiapi.com";
export const PANEL_LOGIN = `${PANEL_SITE}/login`;
export const CLAUDE_CODE_IDENTITY = "You are Claude Code, Anthropic's official CLI for Claude.";
const CLAUDE_CODE_IDENTITY_PATTERN = /You are Claude Code, Anthropic's official CLI for Claude|built on Anthropic's Claude Agent SDK/;
const GROUPS_FILE = "xingchi-groups.json";

export function panelBaseFrom(baseUrl) {
  const t = String(baseUrl ?? "").replace(/\/+$/, "");
  return t.endsWith("/v1") ? t.slice(0, -3) : t;
}
export function apiKeyOf(auth) { return auth?.key ?? auth?.access ?? auth?.metadata?.apiKey ?? ""; }
export function panelTokenOf(auth) { return auth?.panelToken ?? auth?.metadata?.panelToken ?? auth?.metadata?.accessToken ?? ""; }
export function refreshTokenOf(auth) { return auth?.refresh ?? auth?.metadata?.refreshToken ?? ""; }
export function emailOf(auth) { return auth?.accountId ?? auth?.metadata?.email ?? undefined; }
// 面板 /auth/me 不返回 email 时的兜底账号标识：对 access_token 做 SHA-256
// 指纹，只存指纹前 16 位、不存令牌本身。同一令牌重登得到同一 id（不会
// 变成新账号），不同令牌 id 不同（多账号不会撞在一起）。
export function tokenFingerprintId(accessToken) {
  const fp = createHash("sha256").update(String(accessToken ?? "")).digest("hex").slice(0, 16);
  return `token-${fp}`;
}
export function parseTokenInput(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return { accessToken: "", refreshToken: "" };
  if (text.startsWith("{")) {
    try {
      const obj = JSON.parse(text);
      return { accessToken: String(obj.access_token ?? obj.accessToken ?? obj.token ?? "").trim(), refreshToken: String(obj.refresh_token ?? obj.refreshToken ?? "").trim() };
    } catch {}
  }
  return { accessToken: text, refreshToken: "" };
}
export function rateLabel(rate) { const n = Number(rate); return Number.isFinite(n) ? `${n}x` : "1x"; }
function groupUsable(group, balances) {
  if (!balances) return true;
  const pool = group.source === "dedicated" ? balances.dedicated : balances.balance;
  return Number.isFinite(pool) ? pool > 0 : true;
}
function modelInBody(text) {
  try {
    const body = JSON.parse(text);
    const model = typeof body?.model === "string" ? body.model : null;
    if (!model) return null;
    return { raw: model };
  } catch { return null; }
}
function withClaudeCodeIdentity(body) {
  return coreWithIdentity(body);
}
// Responses 改写在共用核心 core/responses.mjs：删 previous_response_id、强制
// store:false、system/developer 提升为 instructions，固定 100/95 历史封装。
export function normalizeResponsesBody(text, { historyPacking = true } = {}) {
  return coreNormalize(text, { historyPacking, isClaude: isClaudeModel });
}
function sameOriginAsBase(input, baseUrl) {
  try {
    const target = new URL(input?.url ?? String(input), String(baseUrl));
    return target.origin === new URL(String(baseUrl)).origin;
  } catch { return false; }
}
async function readPanelBalances(panelBase, token, ua) {
  try {
    const res = await panelRequest(panelBase, "/user/profile", { token, ua });
    if (!res.ok) return null;
    return { balance: Number(res.data?.balance), dedicated: Number(res.data?.dedicated_balance) };
  } catch { return null; }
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
function wireEntry(entry, { apiId, name, rate, reasoning = true } = {}) {
  const claude = isClaudeModel(entry.id);
  const out = {
    ...entry, id: apiId ?? entry.id, name: name ?? entry.name,
    api: { id: apiId ?? entry.id, url: BASE_URL, npm: claude ? "@ai-sdk/anthropic" : "@ai-sdk/openai" },
    capabilities: { temperature: true, reasoning, attachment: false, toolcall: entry.tool_call !== false, input: { text: true }, output: { text: true } },
    variants: entry.variants ?? {},
  };
  if (typeof rate === "number") out.rate = rate;
  return out;
}
function modelEntryFor(spec, id, toolCall = true) {
  const variants = {};
  for (const e of spec.efforts) variants[e] = {};
  // tag 是 Magpie 官方模型字段（≤16 字符，纯文本）：按站方公布的上下文
  // 写，1M/400K/128K；OmniAI 真实值未知，不编 tag。
  return { id, name: spec.name, tag: spec.tag, limit: { context: spec.context, output: spec.output }, reasoning: true, tool_call: toolCall, modalities: { input: ["text"] }, variants };
}

export const xingchiAdapter = {
  id: PROVIDER,
  icon: ICON,
  name: "星驰 Xingchi",
  npm: "@ai-sdk/openai",
  baseUrl: BASE_URL,
  declareProvider(ctx) {
    return {
      name: "星驰 Xingchi", npm: "@ai-sdk/openai", api: ctx.baseUrl,
      models: Object.fromEntries(Object.entries(MODELS).map(([id, spec]) => [id, modelEntryFor(spec, id)])),
    };
  },
  loginMethods(ctx) {
    const panelBase = ctx.panelBase;
    const ua = pickUserAgent(null, ctx.userAgent);
    return [
      {
        type: "oauth", label: "Xingchi 浏览器登录（可自动签到）",
        authorize: async () => {
          const session = await openBrowserSession(PANEL_LOGIN, { targetPrefix: `${PANEL_SITE}/` });
          return {
            // magpie 会打开 url：填真实登录页。插件自己开浏览器时也以此为准，
            // 不要返回空 url，也不要加官方没有的 opened 字段。
            url: PANEL_LOGIN, instructions: "在刚打开的浏览器窗口里登录星驰（xingchiapi.com），登录完插件会自动接手。",
            method: "auto",
            callback: async () => {
              try {
                const found = await session.session(5 * 60 * 1000);
                if (!found?.accessToken) return { type: "failed", error: "登录超时了，请重新发起登录" };
                const key = await resolvePanelApiKey(panelBase, found.accessToken, ua);
                if (!key) return { type: "failed", error: "未能确认可用的 API key，请重试登录或使用面板中已绑定分组的 key" };
                const { groupKeys, keyGroups } = await ensureGroupKeys(panelBase, found.accessToken, ua, key);
                return { type: "success", access: key, refresh: found.refreshToken, expires: found.expiresAt ?? 0, panelToken: found.accessToken, accountId: found.email ?? tokenFingerprintId(found.accessToken), metadata: { email: found.email, panelToken: found.accessToken, refreshToken: found.refreshToken, groupKeys, primaryGroup: keyGroups[key] ?? 0, ...(found.email ? {} : { tokenFingerprint: tokenFingerprintId(found.accessToken) }) } };
              } catch (error) { return { type: "failed", error: String(error?.message ?? error).slice(0, 500) }; }
              finally { await session.close(); }
            },
          };
        },
      },
      { type: "api", label: "Xingchi API key", placeholder: "sk-…" },
      {
        type: "api", label: "Xingchi 网页令牌（可自动签到）",
        prompts: [
          { type: "password", key: "accessToken", message: "网页 access_token", placeholder: "localStorage 的 auth_token" },
          { type: "password", key: "refreshToken", message: "refresh_token（可选，用于自动续期）", placeholder: "localStorage 的 refresh_token" },
          { type: "password", key: "apiKey", message: "API key（留空则自动选取）", placeholder: "sk-…" },
        ],
        async authorize(inputs) {
          const parsed = parseTokenInput(inputs?.accessToken);
          const accessToken = parsed.accessToken;
          const refreshToken = parsed.refreshToken || String(inputs?.refreshToken ?? "").trim();
          const explicitKey = String(inputs?.apiKey ?? "").trim();
          if (!accessToken) return { type: "failed", error: "缺少 access_token" };
          let email;
          try {
            const me = await panelRequest(panelBase, "/auth/me", { token: accessToken, ua });
            if (!me.ok) return { type: "failed", error: `网页令牌无效：${me.message ?? `HTTP ${me.status}`}` };
            email = me.data?.email ?? undefined;
          } catch (err) { return { type: "failed", error: `无法访问面板：${String(err?.message ?? err)}` }; }
          let key = explicitKey;
          if (!key) {
            key = await resolvePanelApiKey(panelBase, accessToken, ua);
            if (!key) return { type: "failed", error: "未能确认可用的 API key，请重试登录或使用面板中已绑定分组的 key" };
          }
          let groupKeys = {}, primaryGroup = 0;
          try {
            const { groups, groupKeys: gk, keyGroups } = await ensureGroupKeys(panelBase, accessToken, ua, key);
            groupKeys = gk; primaryGroup = keyGroups[key] ?? 0;
            ctx.groupCache = { groups: Object.fromEntries(groups.map((g) => [String(g.id), { name: g.name, rate: g.rate, source: g.source }])), models: {}, primary: primaryGroup };
            await writeGroupCache(ctx, ctx.groupCache);
          } catch {}
          return { type: "success", key, accountId: email ?? tokenFingerprintId(accessToken), metadata: { email, accessToken, refreshToken, groupKeys, primaryGroup, ...(email ? {} : { tokenFingerprint: tokenFingerprintId(accessToken) }) } };
        },
      },
    ];
  },
  async loader(ctx, getAuth) {
    const auth = await getAuth();
    const key = apiKeyOf(auth);
    if (!key) return {};
    const baseUrl = ctx.baseUrl;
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
        let replayable = false, serialized = null, originalText = null, encode = null;
        if (body != null && !multipart) {
          const sourceBody = body;
          const text = typeof sourceBody === "string" ? sourceBody : new TextDecoder().decode(sourceBody);
          let normalized = normalizeResponsesBody(text, { historyPacking: false });
          if (credentialAllowed) {
            try {
              const parsed = JSON.parse(normalized);
              const currentAuth = await getAuth();
              const routing = ctx.groupRoutes.get(apiKeyOf(currentAuth)) ?? currentAuth?.metadata ?? {};
              const group = routing.modelGroups?.[parsed?.model];
              const groupKey = routing.groupKeys?.[group];
              if (group && !groupKey) return Response.json({ error: { code: "group_key_unavailable", message: "The API key for this Xingchi model group is unavailable. Refresh the model list or sign in again." } }, { status: 503 });
              if (groupKey) {
                if (headers.has("x-api-key")) headers.set("x-api-key", groupKey);
                if (headers.has("authorization")) headers.set("authorization", `Bearer ${groupKey}`);
              }
              if (parsed && typeof parsed === "object" && isClaudeModel(parsed.model)) {
                const identified = withClaudeCodeIdentity(parsed);
                if (identified !== parsed) normalized = JSON.stringify(identified);
              }
            } catch {}
          }
          originalText = normalized;
          encode = typeof sourceBody === "string" ? (v) => v : (v) => (v === text ? sourceBody : new TextEncoder().encode(v));
          try {
            const parsed = JSON.parse(originalText);
            claudeRequest = isClaudeModel(parsed?.model);
          } catch {}
          serialized = normalizeResponsesBody(originalText, { historyPacking });
          // Chat Completions 体（messages 字段）：normalizeResponsesBody 只改写
          // Responses 体，这里补上同一条固定 100/95 历史封装，两站、两种体一致。
          if (historyPacking) {
            try {
              const parsed = JSON.parse(serialized);
              if (parsed && typeof parsed === "object" && Array.isArray(parsed.messages)) {
                serialized = JSON.stringify({ ...parsed, messages: packChatMessages(parsed.messages) });
              }
            } catch {}
          }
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
            const { rows } = await listModels(ctx.baseUrl, gkey, ua);
            for (const row of rows) {
              const id = row?.id;
              if (!id || id.startsWith("gpt-image") || Object.hasOwn(out, id)) continue;
              const spec = MODELS[id] ?? CLAUDE_OPUS_MODELS[id];
              const label = rateLabel(g.rate);
              const name = `${modelDisplayName(id, row.display_name)} · ${label}` + (rateSeen.get(label) > 1 && g.name ? `（${g.name}）` : "") + (groupUsable(g, balances) ? "" : "（余额不足）");
              const entry = wireEntry(spec ? modelEntryFor(spec, id) : { id, name: row.display_name ?? id, limit: liveModelLimit(id), reasoning: false, tool_call: true, modalities: { input: ["text"] } }, { apiId: id, name, rate: g.rate, reasoning: spec !== undefined });
              out[id] = entry;
              toolProbes.push({ id, key: gkey, entry });
              if (!modelGroup.has(id)) modelGroup.set(id, g.id);
            }
          }
          if (ctx.groupCache) { ctx.groupCache.models = Object.fromEntries(modelGroup); ctx.groupCache.primary = primary; }
          await writeGroupCache(ctx, ctx.groupCache);
          await mapWithLimit(toolProbes, 4, async ({ id, key: pkey, entry }) => {
            const cached = cachedProbe(ctx.baseUrl, pkey, id);
            const value = cached !== undefined ? cached : await probeToolSupport(ctx.baseUrl, pkey, id, ua);
            if (value === null) return;
            if (cached === undefined) rememberProbe(ctx.baseUrl, pkey, id, value);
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
    const cache = ctx.groupCache ?? (await readGroupCache(ctx));
    const { rows } = await listModels(ctx.baseUrl, key, ua);
    if (!rows.length) return provider.models;
    const out = {};
    const ids = [];
    for (const row of rows) {
      const id = row?.id;
      if (!id || id.startsWith("gpt-image")) continue;
      ids.push(id);
      const spec = MODELS[id] ?? CLAUDE_OPUS_MODELS[id];
      const groupId = cache?.models?.[id] ?? cache?.primary;
      const group = groupId ? cache?.groups?.[String(groupId)] : null;
      const label = group ? rateLabel(group.rate) : "";
      const name = group ? `${modelDisplayName(id, row.display_name)} · ${label}` : modelDisplayName(id, row.display_name);
      out[id] = wireEntry(spec ? modelEntryFor(spec, id) : { id, name: row.display_name ?? id, limit: liveModelLimit(id), reasoning: false, tool_call: true, modalities: { input: ["text"] } }, { apiId: id, name, rate: group?.rate, reasoning: spec !== undefined });
    }
    await mapWithLimit(ids, 4, async (id) => {
      const cached = cachedProbe(ctx.baseUrl, key, id);
      if (cached !== undefined) { out[id].tool_call = cached; out[id].capabilities.toolcall = cached; return; }
      const probed = await probeToolSupport(ctx.baseUrl, key, id, ua);
      if (probed === null) return;
      rememberProbe(ctx.baseUrl, key, id, probed);
      out[id].tool_call = probed; out[id].capabilities.toolcall = probed;
    });
    return out;
  },
  async usage(ctx, getAuth) {
    const auth = await getAuth();
    const key = apiKeyOf(auth);
    if (!key) return { error: "没有登录", windows: [] };
    const ua = pickUserAgent(null, ctx.userAgent);
    try {
      const res = await fetch(`${ctx.baseUrl}/usage`, { headers: { authorization: `Bearer ${key}`, "user-agent": ua }, signal: AbortSignal.timeout(15000) });
      if (!res.ok) return { error: `星驰 answered ${res.status}`, windows: [] };
      const u = await res.json();
      const out = parseGatewayUsage(u);
      // 面板签到 + 专属额度窗口（3 秒内读完，超时不拖垮用量）。
      const token = String(panelTokenOf(auth) ?? "").trim();
      if (token) {
        const signal = AbortSignal.timeout(3000);
        const read = (path, tok) => panelRequest(ctx.panelBase, path, { token: tok, ua, signal }).catch(() => null);
        let [checkin, profile] = await Promise.all([read("/user/checkin", token), read("/user/profile", token)]);
        if (profile?.status === 401 && !signal.aborted) {
          const renewed = await refreshPanelSession(ctx.panelBase, refreshTokenOf(auth), ua, signal);
          if (renewed) {
            await persistRefreshed(ctx.input, PROVIDER, auth, renewed);
            const [nc, np] = await Promise.all([checkin?.ok ? checkin : read("/user/checkin", renewed.accessToken), read("/user/profile", renewed.accessToken)]);
            checkin = nc; profile = np;
          }
        }
        if (checkin?.ok) { const w = checkinWindow(checkin.data ?? {}); if (w) out.windows.push(w); }
        const dedicated = profile?.ok ? Number(profile.data?.dedicated_balance) : NaN;
        if (Number.isFinite(dedicated)) out.windows.push({ name: "专属额度", display: `${dedicated.toFixed(2)} 额度`, aside: true });
      }
      return out;
    } catch (err) { return { error: String(err?.message ?? err), windows: [] }; }
  },
  async checkin(ctx, getAuth) {
    if (ctx.checkinEnabled === false) return { outcome: "inactive", message: "已在插件设置里关闭自动签到（checkinEnabled=false）" };
    const auth = await getAuth();
    if (!apiKeyOf(auth)) return { outcome: "failed", message: "账号未登录" };
    const ua = pickUserAgent(null, ctx.userAgent);
    let token = String(panelTokenOf(auth) ?? "").trim();
    if (!token) return { outcome: "ineligible", message: "该账号没有网页会话令牌，无法自动签到。请用「Xingchi 浏览器登录」或「网页令牌」方式登录。" };
    const panelBase = ctx.panelBase;
    let state;
    try { state = await panelRequest(panelBase, "/user/checkin", { token, ua }); }
    catch (err) { return { outcome: "failed", message: `无法访问面板：${String(err?.message ?? err)}` }; }
    if (state.status === 401) {
      const renewed = await refreshPanelSession(panelBase, refreshTokenOf(auth), ua);
      if (!renewed) return { outcome: "failed", message: "网页会话已过期，请重新登录（magpie plugin login xingchi）" };
      token = renewed.accessToken;
      await persistRefreshed(ctx.input, PROVIDER, auth, renewed);
      try { state = await panelRequest(panelBase, "/user/checkin", { token, ua }); }
      catch (err) { return { outcome: "failed", message: `无法访问面板：${String(err?.message ?? err)}` }; }
    }
    if (!state.ok) return { outcome: "failed", message: `读取签到状态失败：${state.message ?? `HTTP ${state.status}`}` };
    return runCheckin({
      getStatus: async () => ({ status: state.data ?? {} }),
      doClaim: async (status) => {
        const claim = await panelRequest(panelBase, "/user/checkin", { method: "POST", token, ua });
        if (claim.ok) return { ok: true, amount: claim.data?.amount ?? status.amount, total: claim.data?.status?.total_count ?? status.total_count };
        return { ok: false, reason: claim.reason, message: claim.message ?? `HTTP ${claim.status}` };
      },
    }).then((r) => {
      // runCheckin 的 claimed 映射需要 total_count；补上 until。
      const next = typeof state.data?.next_claim_at === "string" ? state.data.next_claim_at : "";
      return next ? { ...r, until: next } : r;
    });
  },
  // 按官方文档：refresh 返回的字段会被合并进已保存的账号（不是替换整个
  // 账号），形状是 {access, refresh, expires}。这里 access 必须是面板的
  // 新 access_token（不是 API key）。但本插件的 oauth 账号此前把 API key
  // 存在 access 里、loader 靠它发网关请求，所以必须同时用 key 字段把
  // API key 原样带回来（apiKeyOf 优先读 key），否则续期一次就会把网关
  // key 换成面板令牌、请求全挂。panelToken 也同步到顶层，供 panelTokenOf
  // 直接读；metadata 同步一份，供直接读 metadata 的代码用。
  // expires 只有续期响应给了 expires_in 才填（expiresAt>0），没给就不
  // 返回该字段、保留旧值；填 0 会让宿主认为该账号永不续期。
  async refresh(ctx, auth) {
    const refreshToken = refreshTokenOf(auth);
    if (!refreshToken) return {};
    const renewed = await refreshPanelSession(ctx.panelBase, refreshToken, pickUserAgent(null, ctx.userAgent));
    if (!renewed) return {};
    const key = apiKeyOf(auth);
    return {
      access: renewed.accessToken,
      refresh: renewed.refreshToken,
      ...(renewed.expiresAt > 0 ? { expires: renewed.expiresAt } : {}),
      panelToken: renewed.accessToken,
      ...(key ? { key } : {}),
      metadata: { ...(auth?.metadata ?? {}), accessToken: renewed.accessToken, panelToken: renewed.accessToken, refreshToken: renewed.refreshToken },
    };
  },
};

export const _xingchiInternal = {
  normalizeResponsesBody, parseTokenInput, apiKeyOf, panelTokenOf, refreshTokenOf, emailOf, tokenFingerprintId,
  panelBaseFrom, rateLabel, withClaudeCodeIdentity, modelInBody,
  ALLOWED_UA_TOKENS, UA_PRESETS, DEFAULT_UA,
};
