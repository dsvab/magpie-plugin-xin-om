// core/responses.mjs — Responses 协议改写 + Claude 身份补句，共用核心。
// 核心不知道站点名：isClaude 由调用方（适配器）传入，星驰用
// startsWith("claude-")，OmniAI 用 core/models 的 isClaudeId。
// 不做任何 if (site === ...) 分支。
import { packResponsesHistory } from "./history.mjs";

export const CLAUDE_CODE_IDENTITY = "You are Claude Code, Anthropic's official CLI for Claude.";
const CLAUDE_CODE_IDENTITY_PATTERN = /You are Claude Code, Anthropic's official CLI for Claude|built on Anthropic's Claude Agent SDK/;

export function withClaudeCodeIdentity(body, isClaude) {
  const prepend = (value) => {
    if (typeof value === "string" && value) return `${CLAUDE_CODE_IDENTITY}\n\n${value}`;
    if (Array.isArray(value)) return [{ type: "text", text: CLAUDE_CODE_IDENTITY }, ...value];
    return CLAUDE_CODE_IDENTITY;
  };
  const field = "input" in body ? "instructions" : Array.isArray(body.messages) ? "system" : null;
  if (!field || CLAUDE_CODE_IDENTITY_PATTERN.test(JSON.stringify(body[field] ?? ""))) return body;
  return { ...body, [field]: prepend(body[field]) };
}

function itemText(item) {
  const c = item?.content;
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return c.map((p) => (typeof p === "string" ? p : typeof p?.text === "string" ? p.text : "")).filter(Boolean).join("\n");
  return "";
}

// Responses 改写：删 previous_response_id、强制 store:false、system/developer 提升为
// instructions；只剩 system 时降级成一条 user 消息。GPT 的 max/ultra 推理档位落到
// xhigh 并加 summary:"auto"，Claude 保留 max。非 Responses 体（无 input 字段，
// 如 Chat Completions 的 messages 体）原样返回，改写不做。
export function normalizeResponsesBody(text, { historyPacking = true, isClaude = () => false } = {}) {
  let body;
  try { body = JSON.parse(text); } catch { return text; }
  if (!body || typeof body !== "object") return text;
  if (!("input" in body)) return text;
  if ("previous_response_id" in body) delete body.previous_response_id;
  body.store = false;
  if (!isClaude(body.model) && body.reasoning && typeof body.reasoning === "object") {
    const effort = String(body.reasoning.effort ?? "").toLowerCase();
    let next = body.reasoning;
    if (effort === "max" || effort === "ultra") next = { ...next, effort: "xhigh" };
    if (next.summary === undefined) next = { ...next, summary: "auto" };
    body.reasoning = next;
  }
  if (Array.isArray(body.input)) {
    const kept = [], systemParts = [];
    for (const item of body.input) {
      const role = item && typeof item === "object" ? item.role : undefined;
      if (role === "system" || role === "developer") { const t = itemText(item); if (t) systemParts.push(t); continue; }
      kept.push(item);
    }
    if (systemParts.length) {
      if (kept.length) { body.input = kept; body.instructions = [body.instructions, ...systemParts].filter(Boolean).join("\n\n"); }
      else { body.input = [{ role: "user", content: [{ type: "input_text", text: systemParts.join("\n\n") }] }]; delete body.instructions; }
    }
  }
  if (historyPacking) body.input = packResponsesHistory(body.input);
  return JSON.stringify(body);
}
