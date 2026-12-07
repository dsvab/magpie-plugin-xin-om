import { test, expect } from "bun:test";
import { _internal } from "../index.mjs";
import { unwrap, isSuccess } from "../core/http.mjs";
import { classifyCheckin, runCheckin } from "../core/checkin.mjs";
import { modelEntry } from "../core/models.mjs";
import { probeToolSupport, cachedProbe, rememberProbe, clearProbeCache, mapWithLimit } from "../core/probe.mjs";
import { redactSecrets } from "../core/errors.mjs";

test("unwrap 拆 Sub2API 包", () => {
  expect(unwrap({ code: 0, message: "success", data: { a: 1 } })).toEqual({ a: 1 });
  expect(unwrap({ id: "x" })).toEqual({ id: "x" });
  expect(unwrap([1, 2])).toEqual([1, 2]);
});
test("isSuccess：code 非 0 不算成功", () => {
  expect(isSuccess({ ok: true, json: { code: 0 } })).toBe(true);
  expect(isSuccess({ ok: true, json: { code: 401 } })).toBe(false);
  expect(isSuccess({ ok: true, json: null })).toBe(true);
  expect(isSuccess({ ok: false, json: { code: 0 } })).toBe(false);
});
test("签到映射：inactive / done / claimed / failed", () => {
  expect(classifyCheckin({ enabled: false }).outcome).toBe("inactive");
  expect(classifyCheckin({ enabled: true, claimed_today: true, total_count: 3 }).outcome).toBe("done");
  expect(classifyCheckin({ enabled: true, claimed_today: true, total_count: 3 }).streak).toBe(3);
  const c = classifyCheckin({ enabled: true, claimed_today: false, total_count: 0 }, 300);
  expect(c.outcome).toBe("claimed"); expect(c.credit).toBe(300);
  expect(classifyCheckin(null).outcome).toBe("failed");
});
test("runCheckin：已签不重复领，重复领取按 done", async () => {
  const done = await runCheckin({
    getStatus: async () => ({ status: { enabled: true, claimed_today: true, total_count: 7 } }),
    doClaim: async () => { throw new Error("不应调用领取"); },
  });
  expect(done.outcome).toBe("done"); expect(done.streak).toBe(7);
  const dup = await runCheckin({
    getStatus: async () => ({ status: { enabled: true, claimed_today: false, amount: 300 } }),
    doClaim: async () => ({ ok: false, reason: "CHECKIN_ALREADY_CLAIMED", message: "already claimed" }),
  });
  expect(dup.outcome).toBe("done");
  const ok = await runCheckin({
    getStatus: async () => ({ status: { enabled: true, claimed_today: false, amount: 300, total_count: 1 } }),
    doClaim: async () => ({ ok: true, amount: 300, total: 2 }),
  });
  expect(ok.outcome).toBe("claimed"); expect(ok.credit).toBe(300); expect(ok.streak).toBe(2);
});
test("模型条目：能力在 capabilities，上游名在 api.id", () => {
  const m = modelEntry("gpt-6.1-sol", { name: "GPT-6.1 Sol", context: 1050000, output: 128000 });
  expect(m.api.id).toBe("gpt-6.1-sol");
  expect(m.capabilities.reasoning).toBe(true);
  expect(m.capabilities.toolcall).toBe(true);
  expect(m.limit).toEqual({ context: 1050000, output: 128000 });
  const omni = modelEntry("gpt-6.1-sol", {});
  // 没给 context/output 就不填 limit，交给 Magpie 自己识别
  expect(omni.limit).toBeUndefined();
  const partial = modelEntry("gpt-6.1-sol", { context: 1000000 });
  expect(partial.limit).toEqual({ context: 1000000 });
  const claude = modelEntry("claude-opus-5", {});
  expect(claude.api.npm).toBe("@ai-sdk/anthropic");
});
test("UA：白名单内保留，其余换默认", () => {
  expect(_internal.pickUserAgent("claude-cli/2.0.0")).toBe("claude-cli/2.0.0");
  expect(_internal.pickUserAgent("Bun/1.4.2")).toBe(_internal.DEFAULT_UA);
  expect(_internal.pickUserAgent(null)).toBe(_internal.DEFAULT_UA);
  expect(_internal.uaToken("omp/18.22.2")).toBe("omp");
  expect(_internal.uaToken("omp")).toBe(null);
  expect(_internal.resolveUserAgent("claude")).toContain("claude-cli/");
});
test("探测分类：2xx 支持 / 明确不支持 / 其余=null", async () => {
  const orig = globalThis.fetch;
  try {
    const reply = async (status, body) => { globalThis.fetch = async () => new Response(body, { status }); };
    await reply(200, JSON.stringify({ output: [] }));
    expect(await probeToolSupport("https://x/v1", "k", "m", "omp/1")).toBe(true);
    await reply(400, JSON.stringify({ error: { message: "m requires Responses for tool calls; this account only supports Chat Completions" } }));
    expect(await probeToolSupport("https://x/v1", "k", "m", "omp/1")).toBe(false);
    await reply(400, JSON.stringify({ error: { message: 'Model "m" is not supported by any configured account in this group' } }));
    expect(await probeToolSupport("https://x/v1", "k", "m", "omp/1")).toBe(null);
    await reply(429, JSON.stringify({ error: { message: "Upstream rate limit exceeded" } }));
    expect(await probeToolSupport("https://x/v1", "k", "m", "omp/1")).toBe(null);
    await reply(503, JSON.stringify({ error: { message: "Service temporarily unavailable" } }));
    expect(await probeToolSupport("https://x/v1", "k", "m", "omp/1")).toBe(null);
    globalThis.fetch = async () => { throw new Error("boom"); };
    expect(await probeToolSupport("https://x/v1", "k", "m", "omp/1")).toBe(null);
    expect(await probeToolSupport("https://x/v1", "k", "claude-opus-5", "omp/1")).toBe(null);
  } finally { globalThis.fetch = orig; }
});
test("探测缓存：按 (网关,key,模型) 隔离，6h 内命中", () => {
  clearProbeCache();
  expect(cachedProbe("https://a/v1", "k1", "m")).toBe(undefined);
  rememberProbe("https://a/v1", "k1", "m", true);
  expect(cachedProbe("https://a/v1", "k1", "m")).toBe(true);
  expect(cachedProbe("https://a/v1", "k2", "m")).toBe(undefined);
  expect(cachedProbe("https://b/v1", "k1", "m")).toBe(undefined);
  rememberProbe("https://a/v1", "k1", "m", null);
  expect(cachedProbe("https://a/v1", "k1", "m")).toBe(true);
});
test("mapWithLimit 限制并发", async () => {
  let running = 0, peak = 0;
  await mapWithLimit([1, 2, 3, 4, 5, 6, 7], 3, async () => { running++; peak = Math.max(peak, running); await new Promise((r) => setTimeout(r, 5)); running--; });
  expect(peak).toBeLessThanOrEqual(3); expect(peak).toBeGreaterThan(1);
});
test("日志脱敏：不出现 key / token", () => {
  const s = redactSecrets('key sk-abcdefgh12345678 token Bearer abcdefgh.12345678');
  expect(s).not.toContain("sk-abcdefgh");
  expect(s).toContain("sk-…");
});

test("签到映射 M3：can_checkin=false 是已签（done），不是 claimed/0 额度", () => {
  const r = classifyCheckin({ enabled: true, checked_in: false, can_checkin: false, streak: 5, total_count: 12 });
  expect(r.outcome).toBe("done");
  expect(r.credit).toBeUndefined();
  // streak 优先用状态里的 streak（连续天数），不是 total_count（累计）
  expect(r.streak).toBe(5);
  const noStreak = classifyCheckin({ enabled: true, claimed_today: true, total_count: 3 });
  expect(noStreak.streak).toBe(3);
  const claimed = classifyCheckin({ enabled: true, checked_in: false, can_checkin: true, streak: 2, total_count: 9 }, 300);
  expect(claimed.outcome).toBe("claimed");
  expect(claimed.streak).toBe(2);
});
test("runCheckin M3：can_checkin=false 不调领取，直接 done", async () => {
  const r = await runCheckin({
    getStatus: async () => ({ status: { enabled: true, checked_in: false, can_checkin: false, streak: 4 } }),
    doClaim: async () => { throw new Error("不应调用领取"); },
  });
  expect(r.outcome).toBe("done");
  expect(r.streak).toBe(4);
});
test("withFallback M4：空清单兜底打标记，不清空原列表", () => {
  const { withFallback } = _internal;
  const fallback = { "gpt-6.1-sol": { id: "gpt-6.1-sol", name: "GPT-6.1 Sol" } };
  const out = withFallback(fallback, "网关暂时拉不到清单，已保留上次的列表");
  expect(Object.keys(out)).toEqual(["gpt-6.1-sol"]);
  expect(out[Symbol.for("magpie.fellBack")]).toBe(true);
  expect(out[Symbol.for("magpie.fellBackWhy")]).toContain("已保留上次的列表");
  expect(fallback[Symbol.for("magpie.fellBack")]).toBeUndefined();
});
