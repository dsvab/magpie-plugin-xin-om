// core/models.mjs — /v1/models 实时同步 + 模型条目构造（宿主内部形状）。
import { httpJson, unwrap } from "./http.mjs";

export function isClaudeId(id) {
  return /claude|sonnet|opus|haiku|fable/i.test(String(id ?? ""));
}

// 宿主内部形状：能力放 capabilities，上游模型名放 api.id。
export function modelEntry(id, {
  name, context = 200000, output = 32000, reasoning = true, toolCall = true,
  variants = {}, apiUrl, rate,
} = {}) {
  const claude = isClaudeId(id);
  const entry = {
    id,
    name: name ?? id,
    limit: { context, output },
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
  if (apiUrl) entry.api.url = apiUrl;
  if (typeof rate === "number") entry.rate = rate;
  return entry;
}

export function buildModelMap(ids, builder) {
  const out = {};
  for (const id of ids) out[id] = builder(id);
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
