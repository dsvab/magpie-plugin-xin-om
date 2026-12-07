// core/errors.mjs — 统一中文错误提示与日志脱敏。核心不知道站点名。
export function redactSecrets(text) {
  if (typeof text !== "string") return text;
  return text
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, "sk-…")
    .replace(/(Bearer\s+)[A-Za-z0-9._-]{8,}/gi, "$1…")
    .replace(/("access_token"\s*:\s*")[^"]+(")/g, "$1…$2")
    .replace(/("refresh_token"\s*:\s*")[^"]+(")/g, "$1…$2")
    .replace(/("api_key"\s*:\s*")[^"]+(")/g, "$1…$2");
}

export function safeMessage(err) {
  const msg = String(err?.message ?? err ?? "未知错误");
  return redactSecrets(msg).slice(0, 500);
}

export function errText(r) {
  const j = r?.json;
  const msg =
    j?.message ||
    j?.error?.message ||
    j?.error ||
    (r?.text ? String(r.text).slice(0, 160) : `HTTP ${r?.status ?? "?"}`);
  return redactSecrets(String(msg));
}

export const ZH = {
  needLogin: "账号未登录，请先登录",
  noPanelToken: "该账号没有网页会话令牌，无法自动签到，请用浏览器登录或网页令牌方式登录",
  sessionExpired: "登录已过期，请重新登录",
  network: "无法访问站点，请检查网络后重试",
  noKey: "未能确认可用的 API key，请重试登录或使用面板中已绑定分组的 key",
  twoFactor: "该账号开启了两步验证（2FA），本插件暂不支持，请改用 API key 方式登录",
};
