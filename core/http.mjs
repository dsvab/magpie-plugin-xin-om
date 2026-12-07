// core/http.mjs — 带超时的 fetch + Sub2API 响应拆包。核心不知道站点名。
import { errText } from "./errors.mjs";

export async function httpJson(url, { method = "GET", token, body, timeout = 15000, ua } = {}) {
  const headers = { accept: "application/json" };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (token) headers.authorization = `Bearer ${token}`;
  if (ua) headers["user-agent"] = ua;
  const res = await fetch(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });
  const text = await res.text();
  let json = null;
  if (text) {
    try { json = JSON.parse(text); } catch { json = null; }
  }
  return { ok: res.ok, status: res.status, json, text, errText: errText({ ok: res.ok, status: res.status, json, text }) };
}

// Sub2API 统一包一层 {code, message, data}，拆掉它；没有 data 字段时原样返回。
export function unwrap(json) {
  if (json && typeof json === "object" && !Array.isArray(json) && "data" in json) return json.data;
  return json;
}

// 成功判定：HTTP 2xx，且当 code 字段存在时必须为 0。
export function isSuccess(r) {
  if (!r?.ok) return false;
  const code = r?.json?.code;
  return code === undefined || code === null || code === 0;
}

export function extractList(data, missing = []) {
  if (Array.isArray(data)) return data;
  if (!data || typeof data !== "object") return missing;
  for (const field of ["items", "list", "records", "rows", "data"]) {
    const value = data[field];
    if (Array.isArray(value)) return value;
  }
  return missing;
}
