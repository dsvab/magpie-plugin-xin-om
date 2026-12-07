// core/usage.mjs — 余额 / 额度 / 签到状态到账号卡片 windows 的映射。
export function quotaWindow({ used, limit, unit = "USD", name = "额度" }) {
  if (!Number.isFinite(limit) || limit <= 0 || !Number.isFinite(used)) return null;
  const pct = (used / limit) * 100;
  return {
    name, used: pct, amount: used, limit, unit,
    display: `${used.toFixed(2)} / ${limit.toFixed(2)} ${unit} · 剩余 ${(100 - pct).toFixed(1)}%`,
  };
}
export function balanceWindow(balance, unit = "USD") {
  if (!Number.isFinite(balance)) return null;
  return { name: "余额", display: `${balance.toFixed(2)} ${unit}`, aside: true };
}
export function checkinWindow(status) {
  if (!status || status.enabled === false) return null;
  // 星驰：total_count / claimed_today / next_claim_at；OmniAI：streak / checked_in / can_checkin。
  const total = typeof status.total_count === "number" ? status.total_count : typeof status.streak === "number" ? status.streak : 0;
  const amount = typeof status.amount === "number" ? status.amount : 0;
  const next = typeof status.next_claim_at === "string" ? status.next_claim_at : "";
  const claimed = status.claimed_today === true || status.checked_in === true || status.can_checkin === false;
  return {
    name: "每日签到",
    display: claimed
      ? `今日已签到 · 累计 ${total} 次`
      : `今日可签到 · 奖励 ${amount} 额度`,
    ...(next ? { resetsAt: next } : {}),
    aside: true,
  };
}

// 星驰网关 /v1/usage：新版 {balance, remaining, unit, mode, planName, usage} 与旧版 {quota:{limit,used,remaining,unit}} 都认。
export function parseGatewayUsage(u) {
  const quota = u?.quota ?? {};
  const unit = typeof u?.unit === "string" ? u.unit : typeof quota.unit === "string" ? quota.unit : "USD";
  const balance = Number(u?.balance ?? quota.remaining);
  const remaining = Number(u?.remaining ?? quota.remaining);
  const limit = Number(quota.limit);
  const used = Number(quota.used);
  const today = u?.usage?.today ?? {};
  const totalUsage = u?.usage?.total ?? {};
  const days = Array.isArray(u?.daily_usage) ? u.daily_usage : [];
  const sumDays = () => days.reduce((a, d) => a + Number(d?.actual_cost ?? d?.cost ?? 0) || 0, 0);
  let spent = Number(totalUsage.actual_cost ?? totalUsage.cost);
  if (!Number.isFinite(spent)) spent = sumDays();
  let todayCost = Number(today.actual_cost ?? today.cost);
  if (!Number.isFinite(todayCost)) todayCost = sumDays();
  const windows = [];
  if (Number.isFinite(limit) && limit > 0 && Number.isFinite(used)) {
    windows.push(quotaWindow({ used, limit, unit }));
  } else if (Number.isFinite(spent) && Number.isFinite(balance) && spent + balance > 0) {
    const granted = balance + spent;
    windows.push(quotaWindow({ used: spent, limit: granted, unit }));
  }
  const requests = Number(today.requests);
  const tokens = Number(today.total_tokens);
  if (Number.isFinite(todayCost) && todayCost > 0) {
    const bits = [`${todayCost.toFixed(2)} ${unit}`];
    if (Number.isFinite(requests) && requests > 0) bits.push(`${requests} 次请求`);
    if (Number.isFinite(tokens) && tokens > 0) bits.push(`${tokens} tokens`);
    windows.push({ name: "今日消费", display: bits.join(" · "), aside: true });
  }
  const out = { plan: u?.planName ?? u?.mode ?? null, windows };
  const shown = Number.isFinite(balance) ? balance : remaining;
  if (Number.isFinite(shown)) out.balance = `${shown.toFixed(2)} ${unit}`;
  return out;
}
