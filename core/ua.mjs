// core/ua.mjs — User-Agent 白名单处理，共用核心（星驰、OmniAI 两站共用）。
// 网关按 UA 第一段判定客户端：只看第一段，大小写不敏感，必须是 "<token>/…" 形式。
export const ALLOWED_UA_TOKENS = new Set([
  "claude-cli", "claude-code", "opencode", "omp", "pi", "cline", "cursor", "trae",
  "qoder", "minis", "zcode", "hermes", "hermes-agent", "workbuddy",
  "deepseek-harness", "kilo-code", "roo-code",
]);
export const UA_PRESETS = {
  opencode: "opencode/1.19.6",
  claude: "claude-cli/2.1.327 (external, cli)",
  cline: "Cline/3.0.74",
  cursor: "Cursor/1.0.3",
  omp: "omp/18.22.2",
  pi: "pi/1.5.2 (darwin; node; arm64)",
  kilo: "kilo-code/7.8.27",
  roo: "Roo-Code/3.0.0",
};
export const DEFAULT_UA_KEY = "opencode";
export const DEFAULT_UA = UA_PRESETS[DEFAULT_UA_KEY];

export function uaToken(ua) {
  if (!ua) return null;
  const slash = ua.indexOf("/");
  if (slash <= 0) return null;
  return ua.slice(0, slash).trim().toLowerCase();
}
export function resolveUserAgent(option) {
  if (!option) return null;
  const preset = UA_PRESETS[String(option).trim().toLowerCase()];
  if (preset) return preset;
  return uaToken(option) ? String(option) : null;
}
export function pickUserAgent(current, override) {
  if (override && uaToken(override)) return override;
  const token = uaToken(current);
  if (token && ALLOWED_UA_TOKENS.has(token)) return current;
  return DEFAULT_UA;
}
