// core/panel.mjs — 面板 JWT 管理：刷新、写回、过期预判、401 重试一次。
// 以 OmniAI 的健壮版为基准：refresh token 一次性，续期必须把新 pair 写回，
// 写回重试 3 次；同时保留星驰的 panelRequest（code===0 才算成功）。
import { httpJson, unwrap, isSuccess } from "./http.mjs";

export function panelUrl(panelBase, path) {
  return `${String(panelBase).replace(/\/+$/, "")}/api/v1${path}`;
}

// path 如 "/user/checkin"，自动补 /api/v1 前缀。
export async function panelRequest(panelBase, path, { token, method = "GET", body, ua, signal } = {}) {
  const headers = { accept: "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  if (ua) headers["user-agent"] = ua;
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(panelUrl(panelBase, path), {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: signal ?? AbortSignal.timeout(10000),
  });
  const text = await res.text();
  let parsed;
  try { parsed = JSON.parse(text); } catch { parsed = undefined; }
  const payload = parsed && typeof parsed === "object" && "data" in parsed ? parsed.data : parsed;
  return {
    status: res.status,
    ok: res.ok,
    code: parsed?.code,
    data: payload,
    reason: parsed && typeof parsed === "object" ? parsed.reason : undefined,
    message: parsed && typeof parsed === "object" ? parsed.message : undefined,
  };
}

export function panelSucceeded(r) {
  return r?.ok && (r?.code === undefined || r?.code === 0);
}

export async function refreshPanelSession(panelBase, refreshToken, ua, signal) {
  if (!refreshToken) return null;
  try {
    const res = await panelRequest(panelBase, "/auth/refresh", {
      method: "POST",
      body: { refresh_token: refreshToken },
      ua,
      signal,
    });
    if (!panelSucceeded(res)) return null;
    const data = res.data ?? {};
    if (!data.access_token) return null;
    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token ?? refreshToken,
      expiresAt: data.expires_in ? Date.now() + data.expires_in * 1000 : 0,
    };
  } catch { return null; }
}

// 与 panelRequest 同形的刷新（OmniAI 的 /api/v1/auth/refresh 走 httpJson 拆包版）。
export async function refreshSession(panelBase, refreshToken) {
  if (!refreshToken) return null;
  const r = await httpJson(`${String(panelBase).replace(/\/+$/, "")}/api/v1/auth/refresh`, {
    method: "POST",
    body: { refresh_token: refreshToken },
  });
  if (!isSuccess(r)) return null;
  const data = unwrap(r.json) ?? {};
  return data.access_token ? data : null;
}

export function isPanelTokenExpired(token) {
  try {
    const part = String(token).split(".")[1];
    if (!part) return true;
    const payload = JSON.parse(Buffer.from(part, "base64url").toString());
    return payload.exp ? Date.now() >= payload.exp * 1000 - 60_000 : true;
  } catch { return true; }
}

// 把续期后的新 pair 写回当前账号，重试 3 次（一次性 refresh token 的关键）。
export async function persistRefreshed(input, providerId, auth, next) {
  if (!next?.access_token || !auth) return;
  const updated = {
    ...auth,
    metadata: {
      ...(auth?.metadata ?? {}),
      accessToken: next.access_token,
      refreshToken: next.refresh_token || auth?.metadata?.refreshToken || "",
      panelToken: next.access_token,
    },
  };
  // 顶层字段也要同步（oauth 型账号把 panelToken 放顶层）。
  if (auth?.type === "oauth") updated.panelToken = next.access_token;
  let last;
  for (let i = 0; i < 3; i++) {
    if (i) await new Promise((r) => setTimeout(r, 100 * i));
    try {
      if (typeof input?.client?.auth?.set === "function") {
        await input.client.auth.set({ path: { id: providerId }, body: updated });
        return;
      }
      if (typeof input?.setAuth === "function") { await input.setAuth(updated); return; }
      if (typeof input?.auth?.set === "function") { await input.auth.set({ path: { id: providerId }, body: updated }); return; }
      return; // 没有写回通道：调用方不因此失败
    } catch (e) { last = e; }
  }
  try {
    await input?.client?.app?.log?.({ body: { service: providerId, level: "error", message: `saving renewed panel token: ${last?.message ?? last}` } });
  } catch {}
}

// 若面板 token 已过期且有 refresh token，续一次并返回带新 token 的 auth 副本。
export async function ensureFreshPanelAuth(input, providerId, panelBase, auth) {
  const md = auth?.metadata ?? {};
  const access = String(md.accessToken ?? md.panelToken ?? auth?.panelToken ?? "").trim();
  const refresh = String(md.refreshToken ?? auth?.refresh ?? "").trim();
  if (!access || !refresh || !isPanelTokenExpired(access)) return auth;
  const next = await refreshSession(panelBase, refresh);
  if (!next?.access_token) return auth;
  await persistRefreshed(input, providerId, auth, next);
  return {
    ...auth,
    metadata: { ...md, accessToken: next.access_token, refreshToken: next.refresh_token || refresh, panelToken: next.access_token },
    ...(auth?.type === "oauth" ? { panelToken: next.access_token } : {}),
  };
}
