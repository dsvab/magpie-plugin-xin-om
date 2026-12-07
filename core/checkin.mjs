// core/checkin.mjs — 每日签到状态映射：inactive / done / claimed / failed。
// 重复领取一律按 done 处理（上游 2xx 但无可领时也是 done，不是 failed）。
export function classifyCheckin(status, amount) {
  if (!status || typeof status !== "object") {
    return { outcome: "failed", message: "签到状态返回异常" };
  }
  if (status.enabled === false) {
    return { outcome: "inactive", message: "站点当前没有开启每日签到活动" };
  }
  if (status.claimed_today === true || status.checked_in === true || status.can_checkin === false) {
    // can_checkin === false（OmniAI）= 今天已无可领，等同已签：返回 done，
    // 绝不能走到下面的 claimed 分支（否则会报“签到成功，获得 0 额度”）。
    // streak 优先用状态里的 streak（连续天数），没有才拿 total_count（累计次数）充数。
    const streak = typeof status.streak === "number" ? status.streak : typeof status.total_count === "number" ? status.total_count : undefined;
    const total = typeof status.total_count === "number" ? status.total_count : undefined;
    return {
      outcome: "done",
      ...(streak !== undefined ? { streak } : {}),
      message: `今天已签到${total ? `，累计 ${total} 次` : ""}`,
    };
  }
  return {
    outcome: "claimed",
    credit: typeof amount === "number" ? amount : undefined,
    streak: typeof status.streak === "number" ? status.streak : typeof status.total_count === "number" ? status.total_count : undefined,
    message: `签到成功，获得 ${typeof amount === "number" ? amount : 0} 额度`,
  };
}

export function isAlreadyClaimed(message, reason) {
  if (reason === "CHECKIN_ALREADY_CLAIMED") return true;
  return /已签|already/i.test(String(message ?? ""));
}

// 通用签到流程：getStatus() -> {status, raw}，doClaim() -> {ok, amount, total, reason, message}。
// 适配器只提供这两个函数，映射逻辑全部在核心。
export async function runCheckin({ getStatus, doClaim }) {
  const { status, error } = await getStatus();
  if (error) return { outcome: "failed", message: error };
  if (status?.enabled === false) return { outcome: "inactive", message: "站点当前没有开启每日签到活动" };
  if (status?.claimed_today === true || status?.checked_in === true || status?.can_checkin === false) {
    return classifyCheckin(status);
  }
  const claim = await doClaim(status);
  if (claim.error) return { outcome: "failed", message: claim.error };
  if (isAlreadyClaimed(claim.message, claim.reason)) {
    return { outcome: "done", message: "今天已经签过到了" };
  }
  if (claim.ok) {
    return classifyCheckin(
      { ...status, total_count: claim.total ?? status?.total_count },
      claim.amount ?? status?.amount,
    );
  }
  return { outcome: "failed", message: `签到失败：${claim.message ?? "未知错误"}` };
}
