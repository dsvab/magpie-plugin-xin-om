// sites/xingchi/models.mjs — 星驰静态模型清单（兜底用，登录后以 /v1/models 实时清单为准）。
export const MODELS = {
  "gpt-5.6": { name: "GPT-5.6", context: 1050000, tag: "1M context", output: 128000, efforts: ["low", "medium", "high", "xhigh", "max"] },
  "gpt-5.6-sol": { name: "GPT-5.6 Sol", context: 1050000, tag: "1M context", output: 128000, efforts: ["low", "medium", "high", "xhigh", "max"] },
  "gpt-5.6-terra": { name: "GPT-5.6 Terra", context: 1050000, tag: "1M context", output: 128000, efforts: ["low", "medium", "high", "xhigh", "max"] },
  "gpt-5.6-luna": { name: "GPT-5.6 Luna", context: 1050000, tag: "1M context", output: 128000, efforts: ["low", "medium", "high", "xhigh", "max"] },
  "gpt-6": { name: "GPT-6", context: 1050000, tag: "1M context", output: 128000, efforts: ["low", "medium", "high", "xhigh", "max"] },
  "gpt-6-sol": { name: "GPT-6 Sol", context: 1050000, tag: "1M context", output: 128000, efforts: ["low", "medium", "high", "xhigh", "max"] },
  "gpt-6-luna": { name: "GPT-6 Luna", context: 1050000, tag: "1M context", output: 128000, efforts: ["low", "medium", "high", "xhigh", "max"] },
  "gpt-6-astra": { name: "GPT-6 Astra", context: 1050000, tag: "1M context", output: 128000, efforts: ["low", "medium", "high", "xhigh", "max"] },
  "gpt-6.1-sol": { name: "GPT-6.1 Sol", context: 1050000, tag: "1M context", output: 128000, efforts: ["low", "medium", "high", "xhigh", "max"] },
  "gpt-6.1-terra": { name: "GPT-6.1 Terra", context: 1050000, tag: "1M context", output: 128000, efforts: ["low", "medium", "high", "xhigh", "max"] },
  "gpt-5.5": { name: "GPT-5.5", context: 1050000, tag: "1M context", output: 128000, efforts: ["low", "medium", "high", "xhigh", "max"] },
  "gpt-5.4": { name: "GPT-5.4", context: 1050000, tag: "1M context", output: 128000, efforts: ["low", "medium", "high", "xhigh", "max"] },
  "gpt-5.4-mini": { name: "GPT-5.4 Mini", context: 400000, tag: "400K context", output: 128000, efforts: ["low", "medium", "high", "xhigh", "max"] },
  "gpt-5.3-codex-spark": { name: "GPT-5.3 Codex Spark", context: 128000, tag: "128K context", output: 32000, efforts: ["low", "medium", "high", "xhigh", "max"] },
  "gpt-5.2": { name: "GPT-5.2", context: 400000, tag: "400K context", output: 128000, efforts: ["low", "medium", "high", "xhigh", "max"] },
  "codex-auto-review": { name: "Codex Auto Review", context: 128000, tag: "128K context", output: 32768, efforts: ["low", "medium", "high", "xhigh", "max"] },
};
export const CLAUDE_OPUS_MODELS = {
  "claude-opus-4-8": { name: "Claude Opus 4.8", context: 1000000, tag: "1M context", output: 128000, efforts: ["low", "medium", "high", "xhigh", "max"] },
  "claude-opus-5": { name: "Claude Opus 5", context: 1000000, tag: "1M context", output: 128000, efforts: ["low", "medium", "high", "xhigh", "max"] },
  "claude-opus-5-5": { name: "Claude Opus 5.5", context: 1000000, tag: "1M context", output: 128000, efforts: ["low", "medium", "high", "xhigh", "max"] },
};
export function isClaudeModel(id) { return typeof id === "string" && id.startsWith("claude-"); }
export function liveModelLimit(id) {
  const spec = CLAUDE_OPUS_MODELS[id];
  return spec ? { context: spec.context, output: spec.output } : { context: 128000, tag: "128K context", output: 32768 };
}
export function modelDisplayName(id, upstreamName) {
  const name = MODELS[id]?.name ?? CLAUDE_OPUS_MODELS[id]?.name ?? upstreamName;
  if (name && name !== id) return name;
  const m = /^claude-(opus|sonnet|haiku)-(\d+)(?:-(\d+))?$/.exec(id);
  if (!m) return id;
  const [, family, major, minor] = m;
  return `Claude ${family[0].toUpperCase()}${family.slice(1)} ${major}${minor ? `.${minor}` : ""}`;
}
