import { test, expect } from "bun:test";
import { XingchiPlugin, _internal } from "../index.mjs";
import { resolvePanelApiKey, ensureGroupKeys, listGroups } from "../core/keys.mjs";

function mockFetch(handler) {
  const orig = globalThis.fetch;
  globalThis.fetch = handler;
  return () => { globalThis.fetch = orig; };
}
test("令牌输入支持裸 token 和 JSON 块", () => {
  const parse = _internal.xingchi.parseTokenInput;
  expect(parse("jwt-abc")).toEqual({ accessToken: "jwt-abc", refreshToken: "" });
  expect(parse("")).toEqual({ accessToken: "", refreshToken: "" });
  expect(parse('{"access_token":"a","refresh_token":"r"}')).toEqual({ accessToken: "a", refreshToken: "r" });
  expect(parse("{oops").accessToken).toBe("{oops");
});
test("三种登录形态的凭据都能读出来", () => {
  const { apiKeyOf, panelTokenOf, refreshTokenOf, emailOf } = _internal.xingchi;
  expect(apiKeyOf({ type: "api", key: "sk-1" })).toBe("sk-1");
  expect(panelTokenOf({ type: "api", key: "sk-1" })).toBe("");
  const pasted = { type: "api", key: "sk-2", accountId: "a@example.com", metadata: { accessToken: "jwt-2", refreshToken: "r-2" } };
  expect(panelTokenOf(pasted)).toBe("jwt-2"); expect(refreshTokenOf(pasted)).toBe("r-2"); expect(emailOf(pasted)).toBe("a@example.com");
  const browser = { type: "oauth", access: "sk-3", refresh: "r-3", panelToken: "jwt-3", accountId: "b@example.com" };
  expect(apiKeyOf(browser)).toBe("sk-3"); expect(panelTokenOf(browser)).toBe("jwt-3");
});
test("resolvePanelApiKey：已绑分组优先，不新建", async () => {
  const restore = mockFetch(async (url, init) => {
    if (new URL(url).pathname.endsWith("/keys")) {
      return new Response(JSON.stringify({ code: 0, data: { items: [{ key: "sk-old", status: "active", group_id: 3 }] } }), { status: 200 });
    }
    return new Response("{}", { status: 200 });
  });
  try { expect(await resolvePanelApiKey("https://api.xingchiapi.com", "tok", "omp/1")).toBe("sk-old"); } finally { restore(); }
});
test("resolvePanelApiKey：没有就新建并带 group_id", async () => {
  let body = null;
  const restore = mockFetch(async (url, init) => {
    const u = String(url);
    if (u.endsWith("/groups/available")) return new Response(JSON.stringify({ code: 0, data: [{ id: 7, name: "G", status: "active" }] }), { status: 200 });
    if (new URL(u).pathname.endsWith("/keys")) {
      if ((init?.method ?? "GET") === "POST") { body = JSON.parse(String(init.body)); return new Response(JSON.stringify({ code: 0, data: { key: "sk-new", group_id: 7 } }), { status: 200 }); }
      return new Response(JSON.stringify({ code: 0, data: { items: [] } }), { status: 200 });
    }
    return new Response("{}", { status: 200 });
  });
  try {
    expect(await resolvePanelApiKey("https://api.xingchiapi.com", "tok", "omp/1")).toBe("sk-new");
    expect(body.group_id).toBe(7);
  } finally { restore(); }
});
test("resolvePanelApiKey：分页不完整时不建不改", async () => {
  const writes = [];
  const restore = mockFetch(async (url, init) => {
    const target = new URL(url);
    if (target.pathname.endsWith("/groups/available")) return Response.json({ code: 0, data: [{ id: 6 }] });
    if (init.method !== "GET") { writes.push(init.method); return Response.json({ code: 0, data: { key: "fixture-new" } }); }
    if (target.searchParams.get("page") === "2") return new Response(null, { status: 503 });
    return Response.json({ code: 0, data: { page: 1, page_size: 1, total: 2, pages: 2, items: [{ id: 1, name: "magpie", group_id: null, status: "active", key: "fixture-orphan" }] } });
  });
  try {
    expect(await resolvePanelApiKey("https://api.xingchiapi.com", "tok", "omp/1")).toBe("");
    expect(writes).toEqual([]);
  } finally { restore(); }
});
test("ensureGroupKeys：现成的优先，没有就建 magpie-g<id>", async () => {
  const created = [];
  const restore = mockFetch(async (url, init) => {
    const u = String(url);
    if (u.endsWith("/groups/available")) return new Response(JSON.stringify({ code: 0, data: [{ id: 3, name: "A", rate_multiplier: 0.5 }, { id: 4, name: "B", rate_multiplier: 1 }] }), { status: 200 });
    if (new URL(u).pathname.endsWith("/keys")) {
      if (init?.method === "POST") { const b = JSON.parse(String(init.body)); created.push(b); return new Response(JSON.stringify({ code: 0, data: { id: 99, key: `sk-new-${b.group_id}`, group_id: b.group_id } }), { status: 200 }); }
      return new Response(JSON.stringify({ code: 0, data: { items: [{ id: 1, name: "mine", status: "active", group_id: 3, key: "sk-old" }] } }), { status: 200 });
    }
    return new Response("{}", { status: 200 });
  });
  try {
    const { groupKeys } = await ensureGroupKeys("https://api.xingchiapi.com", "tok", "omp/1");
    expect(groupKeys["3"]).toBe("sk-old");
    expect(groupKeys["4"]).toBe("sk-new-4");
    expect(created[0].group_id).toBe(4);
  } finally { restore(); }
});
test("checkin：无面板令牌 -> ineligible；已签 -> done；领取成功 -> claimed", async () => {
  const plugin = await XingchiPlugin({}, {});
  expect((await plugin.auth.checkin(async () => ({ type: "api", key: "sk-x" })) ).outcome).toBe("ineligible");
  const orig = globalThis.fetch;
  try {
    globalThis.fetch = async (url, init) => {
      if ((init?.method ?? "GET") === "POST") return new Response(JSON.stringify({ code: 0, data: { status: { total_count: 2 }, amount: 300 } }), { status: 200 });
      return new Response(JSON.stringify({ code: 0, data: { enabled: true, claimed_today: false, amount: 300, total_count: 1 } }), { status: 200 });
    };
    const r = await plugin.auth.checkin(async () => ({ type: "api", key: "sk-x", metadata: { accessToken: "jwt" } }));
    expect(r.outcome).toBe("claimed"); expect(r.credit).toBe(300); expect(r.streak).toBe(2);
    globalThis.fetch = async () => new Response(JSON.stringify({ code: 0, data: { enabled: true, claimed_today: true, amount: 300, total_count: 7 } }), { status: 200 });
    const d = await plugin.auth.checkin(async () => ({ type: "api", key: "sk-x", metadata: { accessToken: "jwt" } }));
    expect(d.outcome).toBe("done"); expect(d.streak).toBe(7);
  } finally { globalThis.fetch = orig; }
});
test("usage：新版 /v1/usage，额度窗口剩余=余额", async () => {
  const orig = globalThis.fetch;
  try {
    globalThis.fetch = async (url) => {
      if (String(url).endsWith("/v1/usage")) return new Response(JSON.stringify({ balance: 297.45, remaining: 297.45, unit: "USD", mode: "unrestricted", planName: "钱包余额", usage: { today: { actual_cost: 5.1, requests: 98, total_tokens: 2330799 }, total: { actual_cost: 42.5 } } }), { status: 200 });
      return new Response(JSON.stringify({ code: 0, data: { enabled: true, claimed_today: true, amount: 300, total_count: 1 } }), { status: 200 });
    };
    const plugin = await XingchiPlugin({}, {});
    const usage = await plugin.auth.usage(async () => ({ type: "api", key: "sk-x", metadata: { accessToken: "jwt" } }));
    expect(usage.balance).toBe("297.45 USD");
    const quota = usage.windows.find((w) => w.name === "额度");
    expect(quota.amount).toBe(42.5); expect(quota.limit).toBe(339.95);
    expect(quota.limit - quota.amount).toBe(297.45);
  } finally { globalThis.fetch = orig; }
});
test("模型清单：同名模型只留一条，id 不带 -g 后缀，名字带倍率", async () => {
  const orig = globalThis.fetch;
  try {
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (u.endsWith("/groups/available")) return new Response(JSON.stringify({ code: 0, data: [{ id: 3, name: "GPT公益", rate_multiplier: 0.5 }, { id: 4, name: "Astra", rate_multiplier: 1 }] }), { status: 200 });
      if (new URL(u).pathname.endsWith("/keys")) return Response.json({ code: 0, data: { items: [{ id: 1, group_id: 3, status: "active", key: "sk-g3" }, { id: 2, group_id: 4, status: "active", key: "sk-g4" }] } });
      if (u.endsWith("/models")) {
        const key = init?.headers?.authorization ?? "";
        if (key.includes("sk-g3")) return new Response(JSON.stringify({ data: [{ id: "gpt-6.1-sol", display_name: "GPT-6.1 Sol" }] }), { status: 200 });
        return new Response(JSON.stringify({ data: [{ id: "gpt-6.1-sol" }, { id: "gpt-5.6-sol" }, { id: "gpt-image-1" }] }), { status: 200 });
      }
      if (u.endsWith("/responses")) return new Response(JSON.stringify({ output: [] }), { status: 200 });
      return new Response("{}", { status: 200 });
    };
    const plugin = await XingchiPlugin({ client: { auth: { set: async () => {} } } }, {});
    const models = await plugin.provider.models({ models: {} }, { auth: { type: "api", key: "sk-g3", metadata: { accessToken: "jwt", primaryGroup: 3 } } });
    expect(Object.keys(models)).toContain("gpt-6.1-sol");
    expect(Object.keys(models).some((id) => /-g\d+$/.test(id))).toBe(false);
    expect(Object.keys(models).some((id) => id.startsWith("gpt-image"))).toBe(false);
    expect(models["gpt-6.1-sol"].name).toBe("GPT-6.1 Sol · 0.5x");
    expect(models["gpt-6.1-sol"].limit).toEqual({ context: 1050000, output: 128000 });
    expect(models["gpt-6.1-sol"].api.id).toBe("gpt-6.1-sol");
  } finally { globalThis.fetch = orig; }
});
test("loader：Responses 改写 + Claude 身份补句默认开启", async () => {
  const orig = globalThis.fetch;
  let seenBody = null, seenUA = null;
  try {
    globalThis.fetch = async (input, init) => {
      seenBody = JSON.parse(String(init.body));
      seenUA = new Headers(init.headers).get("user-agent");
      return new Response(JSON.stringify({ output: [] }), { status: 200 });
    };
    const plugin = await XingchiPlugin({ client: {} }, {});
    const loader = await plugin.auth.loader(async () => ({ type: "api", key: "sk-x" }));
    await loader.fetch("https://api.xingchiapi.com/v1/responses", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "claude-opus-5", previous_response_id: "r1", store: true, input: [{ role: "system", content: "hi" }, { role: "user", content: "hello" }] }),
    });
    expect(seenBody.previous_response_id).toBeUndefined();
    expect(seenBody.store).toBe(false);
    expect(seenBody.instructions).toContain("You are Claude Code");
    // Claude 请求不走 UA 预设：上游 UA 应原样保留（这里没有上游 UA，loader 不强制改）
    expect(seenBody.input[0].role).toBe("user");
  } finally { globalThis.fetch = orig; }
});
test("loader：Chat Completions 101 条 user 消息也打包成 95 条原生 + 1 条归档", async () => {
  const orig = globalThis.fetch;
  let seenBody = null;
  try {
    globalThis.fetch = async (input, init) => {
      seenBody = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ choices: [] }), { status: 200 });
    };
    const plugin = await XingchiPlugin({ client: {} }, {});
    const loader = await plugin.auth.loader(async () => ({ type: "api", key: "sk-x" }));
    const messages = [];
    for (let i = 0; i < 101; i++) {
      messages.push({ role: "user", content: `user ${i}` });
      messages.push({ role: "assistant", content: `reply ${i}` });
    }
    await loader.fetch("https://api.xingchiapi.com/v1/chat/completions", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-6.1-sol", messages }),
    });
    expect(seenBody.messages[0].role).toBe("user");
    expect(seenBody.messages[0].content).toContain("EARLIER CONVERSATION");
    const archived = JSON.parse(seenBody.messages[0].content.split("\n\n").slice(-1)[0]);
    expect(JSON.stringify(archived)).toContain("user 0");
    const nativeUsers = seenBody.messages.slice(1).filter((x) => x.role === "user");
    expect(nativeUsers.length).toBe(95);
    expect(nativeUsers[0].content).toBe("user 6");
  } finally { globalThis.fetch = orig; }
});

test("M8：网页令牌无 email 时用令牌指纹当 accountId，同一令牌稳定、不同令牌不同", () => {
  const fp = _internal.xingchi.tokenFingerprintId;
  expect(fp("jwt-abc")).toBe(fp("jwt-abc"));
  expect(fp("jwt-abc")).not.toBe(fp("jwt-def"));
  expect(fp("jwt-abc")).toMatch(/^token-[0-9a-f]{16}$/);
  expect(fp("jwt-abc")).not.toContain("jwt-abc");
});
test("S1：星驰静态模型带 tag（≤16 字符），按上下文写", async () => {
  const plugin = await XingchiPlugin({}, {});
  const cfg = {};
  await plugin.config(cfg);
  const models = cfg.provider.xingchi.models;
  expect(models["gpt-6.1-sol"].tag).toBe("1M context");
  expect(models["gpt-5.4-mini"].tag).toBe("400K context");
  expect(models["gpt-5.3-codex-spark"].tag).toBe("128K context");
  for (const m of Object.values(models)) expect(m.tag.length).toBeLessThanOrEqual(16);
});
test("M7 refresh：星驰返回面板新 token 做 access，API key 用 key 字段原样带回", async () => {
  const orig = globalThis.fetch;
  try {
    globalThis.fetch = async (url, init) => {
      if (String(url).includes("/auth/refresh")) {
        return new Response(JSON.stringify({ code: 0, data: { access_token: "jwt-new", refresh_token: "r-new", expires_in: 3600 } }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    };
    const plugin = await XingchiPlugin({}, {});
    const r = await plugin.auth.refresh({ type: "oauth", access: "sk-old", refresh: "r-old", panelToken: "jwt-old", metadata: { accessToken: "jwt-old", refreshToken: "r-old" } });
    expect(r.access).toBe("jwt-new");
    expect(r.key).toBe("sk-old");
    expect(r.panelToken).toBe("jwt-new");
    expect(r.refresh).toBe("r-new");
    expect(r.expires).toBeGreaterThan(Date.now());
    expect(r.metadata.accessToken).toBe("jwt-new");
  } finally { globalThis.fetch = orig; }
});
test("M7 refresh：星驰续期失败返回空对象，不抛错", async () => {
  const orig = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response(JSON.stringify({ code: 401, message: "bad" }), { status: 401 });
    const plugin = await XingchiPlugin({}, {});
    const r = await plugin.auth.refresh({ type: "oauth", access: "sk-old", refresh: "r-old", panelToken: "jwt-old" });
    expect(r).toEqual({});
    expect(await plugin.auth.refresh({ type: "oauth", access: "sk-old" })).toEqual({});
  } finally { globalThis.fetch = orig; }
});
test("M4 listModels：多分组全失败返回兜底并打 fellBack，不清空", async () => {
  const orig = globalThis.fetch;
  try {
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (u.endsWith("/groups/available")) return new Response(JSON.stringify({ code: 0, data: [{ id: 3, name: "A", rate_multiplier: 1 }] }), { status: 200 });
      if (new URL(u).pathname.endsWith("/keys")) return Response.json({ code: 0, data: { items: [{ id: 1, group_id: 3, status: "active", key: "sk-g3" }] } });
      if (u.endsWith("/models")) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      return new Response("{}", { status: 200 });
    };
    const plugin = await XingchiPlugin({ client: { auth: { set: async () => {} } } }, {});
    const fallback = { "gpt-6.1-sol": { id: "gpt-6.1-sol", name: "GPT-6.1 Sol" } };
    const out = await plugin.provider.models({ models: fallback }, { auth: { type: "api", key: "sk-g3", metadata: { accessToken: "jwt", primaryGroup: 3 } } });
    expect(Object.keys(out)).toEqual(["gpt-6.1-sol"]);
    expect(out[Symbol.for("magpie.fellBack")]).toBe(true);
    expect(out[Symbol.for("magpie.fellBackWhy")]).toContain("已保留上次的列表");
  } finally { globalThis.fetch = orig; }
});
