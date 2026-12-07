// core/probe.mjs — 模型工具能力探测，共用核心（星驰、OmniAI 两站共用）。
// 强制 tool_choice 的小请求：2xx=true；明确不支持=false；
// 限流/5xx/模型不在池/网络错=null（没测出来，保留原值，不当成不支持）。
export const PROBE_TTL_MS = 6 * 60 * 60 * 1000;
const probeCache = new Map();
export function probeCacheKey(baseUrl, key, model) { return `${baseUrl}\n${key}\n${model}`; }
export function cachedProbe(baseUrl, key, model) {
  const hit = probeCache.get(probeCacheKey(baseUrl, key, model));
  if (!hit) return undefined;
  if (Date.now() - hit.at > PROBE_TTL_MS) { probeCache.delete(probeCacheKey(baseUrl, key, model)); return undefined; }
  return hit.value;
}
export function rememberProbe(baseUrl, key, model, value) {
  if (value === null) return;
  probeCache.set(probeCacheKey(baseUrl, key, model), { at: Date.now(), value });
}
export function clearProbeCache() { probeCache.clear(); }

export function isClaudeModelId(model) {
  return typeof model === "string" && model.startsWith("claude-");
}

export async function probeToolSupport(baseUrl, key, model, ua) {
  if (isClaudeModelId(model)) return null;
  try {
    const res = await fetch(`${String(baseUrl).replace(/\/+$/, "")}/responses`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json", "user-agent": ua },
      body: JSON.stringify({
        model, input: "probe",
        tools: [{ type: "function", name: "probe_tool", description: "Tool support probe. Never call it.", parameters: { type: "object", properties: {}, additionalProperties: false } }],
        tool_choice: { type: "function", name: "probe_tool" },
        max_output_tokens: 16,
      }),
      signal: AbortSignal.timeout(20000),
    });
    const text = await res.text();
    if (res.ok) return true;
    let message = text;
    try { message = JSON.parse(text)?.error?.message ?? text; } catch {}
    if (/only supports chat completions|does not support (tool|function)|tool[_ ]?call[s]? (is |are )?not (supported|available)|tools? (is |are )?not (supported|available|allowed)/i.test(message)) return false;
    return null;
  } catch { return null; }
}

export async function mapWithLimit(items, limit, fn) {
  let index = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) {
      const item = items[index++];
      await fn(item);
    }
  });
  await Promise.all(workers);
}
