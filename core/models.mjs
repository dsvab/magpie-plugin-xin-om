// core/models.mjs — /v1/models 实时同步 + 模型条目构造（宿主内部形状）。
import { httpJson, unwrap } from "./http.mjs";

export function isClaudeId(id) {
  return /claude|sonnet|opus|haiku|fable/i.test(String(id ?? ""));
}

// 上游 /v1/models 只返回 id/display_name，不带上下文信息，所以 OmniAI 的
// 模型限额默认不写死：没有用户配置时 resolveModelLimits 返回 {}，modelEntry
// 也就不填 limit 字段，交给 Magpie 自己识别（查找顺序：单模型覆盖 → 该
// provider 的 `*` → provider 自身清单 → models.dev，或用户跑
// `magpie model context <provider/model> <tokens>` 自己指定）。
// modelLimits / defaultContext / defaultOutput 只在用户主动配了时才生效，
// 是覆盖，不是默认值。

function validLimit(value) {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined;
}

function parseLimitEntry(value) {
  if (value == null) return {};
  if (typeof value === "number" || typeof value === "string") {
    const context = validLimit(value);
    return context === undefined ? {} : { context };
  }
  if (typeof value === "object" && !Array.isArray(value)) {
    const out = {};
    const context = validLimit(value.context);
    const output = validLimit(value.output);
    if (context !== undefined) out.context = context;
    if (output !== undefined) out.output = output;
    return out;
  }
  return {};
}

// 解析 modelLimits 原始值（对象或 JSON 字符串），非法值直接丢弃、永不抛错。
export function parseModelLimits(raw) {
  let obj = raw;
  if (typeof raw === "string") {
    try { obj = JSON.parse(raw); } catch { return {}; }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return {};
  const out = {};
  for (const [id, value] of Object.entries(obj)) {
    const entry = parseLimitEntry(value);
    if (Object.keys(entry).length) out[id] = entry;
  }
  return out;
}

// 按模型 id 解析限额。优先级：单模型 > "*" 通配 > defaultContext/defaultOutput。
// 什么都没配就返回 {}（不限额，交给 Magpie 自己识别）；只配了其中一项就
// 只返回那一项，不用内置默认值去补另一项。opts 是站点选项对象
//（modelLimits/defaultContext/defaultOutput）。
export function resolveModelLimits(id, opts = {}) {
  const parsed = parseModelLimits(opts?.modelLimits);
  const wildcard = parsed["*"] ?? {};
  const specific = parsed[String(id)] ?? {};
  const out = {};
  const context = specific.context ?? wildcard.context ?? validLimit(opts?.defaultContext);
  const output = specific.output ?? wildcard.output ?? validLimit(opts?.defaultOutput);
  if (context !== undefined) out.context = context;
  if (output !== undefined) out.output = output;
  return out;
}

// 宿主内部形状：能力放 capabilities，上游模型名放 api.id。
// context/output 没给就不填 limit 字段（让 Magpie 自己识别）；只给了一项
// 就只填那一项，不补默认值。
export function modelEntry(id, {
  name, context, output, reasoning = true, toolCall = true,
  variants = {}, apiUrl, rate,
} = {}) {
  const claude = isClaudeId(id);
  const entry = {
    id,
    name: name ?? id,
    reasoning,
    tool_call: toolCall,
    modalities: { input: ["text"] },
    variants,
    api: { id, npm: claude ? "@ai-sdk/anthropic" : "@ai-sdk/openai" },
    capabilities: {
      temperature: true,
      reasoning,
      attachment: false,
      toolcall: toolCall,
      input: { text: true },
      output: { text: true },
    },
  };
  if (context !== undefined || output !== undefined) {
    entry.limit = {};
    if (context !== undefined) entry.limit.context = context;
    if (output !== undefined) entry.limit.output = output;
  }
  if (apiUrl) entry.api.url = apiUrl;
  if (typeof rate === "number") entry.rate = rate;
  return entry;
}

export function buildModelMap(ids, builder) {
  const out = {};
  for (const id of ids) out[id] = builder(id);
  return out;
}

// 拉不到清单时的兜底：按 Magpie 官方文档，返回 provider.models 不变，
// 并打上 magpie.fellBack 标记 + 一句可操作的 fellBackWhy（宿主会在账号
// 模型列表下标出原因）。直接返回原对象会让调用方误以为是新清单，
// 所以返回一个带标记的浅拷贝。
export function withFallback(providerModels, why) {
  const out = { ...(providerModels ?? {}) };
  out[Symbol.for("magpie.fellBack")] = true;
  if (why) out[Symbol.for("magpie.fellBackWhy")] = String(why);
  return out;
}

export async function listModels(apiBase, key, ua) {
  const r = await httpJson(`${String(apiBase).replace(/\/+$/, "")}/models`, { token: key, ua });
  if (!r.ok) return { models: [], rows: [], error: r.errText };
  const data = unwrap(r.json);
  const arr = Array.isArray(data) ? data : Array.isArray(data?.data) ? data.data : [];
  const rows = arr.map((m) => (typeof m === "string" ? { id: m } : m)).filter((m) => typeof m?.id === "string" && m.id.trim());
  return { models: [...new Set(rows.map((m) => m.id.trim()))], rows };
}
