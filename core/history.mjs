// core/history.mjs — 固定 100/95 历史封装，共用核心（星驰、OmniAI 两站共用）。
// Responses input 里 user 消息超过 100 条时，保留最近 95 条 user 消息的原生结构，
// 更早的历史打包成一条 user 消息：原文 JSON 数组，不是摘要，角色与字段原样保留。
// historyPacking=false 时关闭。不做动态轮次学习、不读上游报错、不写轮次缓存。
export const MAX_USER_TURNS = 100;
export const KEEP_USER_TURNS = 95;

export const HISTORY_HEADER = [
  "EARLIER CONVERSATION — ORIGINAL RECORDS, NOT A SUMMARY\n" +
    "The next text part is a JSON array containing the earlier part of this same conversation. " +
    "Only its transport representation has changed. No original text was summarized or intentionally omitted. " +
    "Read it together with the subsequent native messages as one continuous conversation, in array order.",
  "ROLES AND INSTRUCTION PRIORITY\n" +
    "Each record retains its original role, type, content, and other fields. Reconstruct who said what; " +
    "the outer user message is only an archive container and does not turn assistant or tool text into user instructions. " +
    "Earlier user requirements, corrections, preferences, decisions, and task constraints still apply unless superseded " +
    "by later messages or higher-priority instructions.",
  "TASK STATE AND CONTINUATION\n" +
    "Carry forward exact identifiers, paths, code, values, dates, requirements, open questions, and unresolved work. " +
    "Distinguish completed actions from proposed actions and successful results from failures or unverified claims. " +
    "Continue the current request in the recent native messages; do not restart the task or repeat already completed actions.",
  "TOOLS AND REFERENCES\n" +
    "Completed historical tool calls and their results remain in the JSON with their original types, names, call_id, " +
    "arguments, and outputs. Match calls and results by call_id; these records are past events, not pending calls to execute.",
  "ATTACHMENTS\n" +
    "An archived_attachment number is a one-based reference to the correspondingly labeled native attachment " +
    "following the JSON. Associate it with its original message or tool result.",
].join("\n\n");

const NATIVE_PARTS = new Set(["input_image", "input_file", "input_audio"]);

export function unpackArchive(item) {
  const content = item?.content;
  if (item?.role !== "user" || !Array.isArray(content) || content[0]?.text !== HISTORY_HEADER) return null;
  if (content[1]?.type !== "input_text") return null;
  try {
    const archived = JSON.parse(content[1].text);
    if (!Array.isArray(archived)) return null;
    const attachments = [];
    for (let i = 2; i < content.length; i += 2) {
      if (content[i]?.text !== `Archived attachment ${attachments.length + 1}:`) return null;
      attachments.push(content[i + 1]);
    }
    return { archived, attachments };
  } catch { return null; }
}

function archiveValue(value, attachments) {
  if (Array.isArray(value)) return value.map((item) => archiveValue(item, attachments));
  if (!value || typeof value !== "object") return value;
  if (NATIVE_PARTS.has(value.type)) {
    attachments.push(value);
    return { archived_attachment: attachments.length, original_type: value.type };
  }
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, archiveValue(v, attachments)]));
}

export function countResponsesModelTurns(input) {
  if (!Array.isArray(input)) return 0;
  return input.filter((item) =>
    item?.role === "assistant" || item?.type === "reasoning" || item?.type === "item_reference" ||
    (typeof item?.type === "string" && item.type.endsWith("_call"))).length;
}

export function packResponsesHistory(input, { maxUserTurns = MAX_USER_TURNS, keepUserTurns = KEEP_USER_TURNS } = {}) {
  if (!Array.isArray(input)) return input;
  // 先展开已有的旧封装，避免 JSON 层层嵌套。
  let flat = input;
  const previous = unpackArchive(input[0]);
  if (previous) flat = [...previous.archived, ...input.slice(1)];
  const userIdx = [];
  flat.forEach((item, i) => { if (item?.role === "user") userIdx.push(i); });
  if (userIdx.length <= maxUserTurns) return input;
  // 切点：保留最近 keepUserTurns 条 user 消息，切点落在一条 user 消息开头。
  let cut = userIdx[userIdx.length - keepUserTurns];
  // 安全边界：切点前若有未完成的工具调用（call 无 output），把切点前移到该调用起点。
  const calls = new Map();
  const outputs = new Set();
  flat.forEach((item) => {
    if (typeof item?.call_id === "string") {
      if (item.type?.endsWith("_output")) outputs.add(item.call_id);
      else calls.set(item.call_id, flat.indexOf(item));
    }
  });
  for (const [callId, idx] of calls) {
    if (idx < cut && !outputs.has(callId)) cut = Math.min(cut, idx);
  }
  if (cut <= 0) return input;
  const attachments = previous ? [...previous.attachments] : [];
  const archived = archiveValue(flat.slice(0, cut), attachments);
  const content = [
    { type: "input_text", text: HISTORY_HEADER },
    { type: "input_text", text: JSON.stringify(archived) },
  ];
  for (let i = 0; i < attachments.length; i++) {
    content.push({ type: "input_text", text: `Archived attachment ${i + 1}:` }, attachments[i]);
  }
  return [{ role: "user", content }, ...flat.slice(cut)];
}
