import { test, expect } from "bun:test";
import { OmniAIPlugin } from "../index.mjs";
import { ensureOmniKey } from "../core/keys.mjs";
import { listModels } from "../core/models.mjs";

test("登录：2FA 只回 temp_token 时提示改用 API key", async () => {
  const orig = globalThis.fetch;
  try {
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.endsWith("/auth/login")) return Response.json({ code: 0, message: "ok", data: { temp_token: "tmp-123" } });
      return Response.json({ code: 0, data: {} });
    };
    const plugin = await OmniAIPlugin({ client: {} }, {});
    const method = plugin.auth.methods[0];
    const r = await method.authorize({ email: "a@test.com", password: "pw" });
    expect(r.type).toBe("failed");
    expect(r.error).toContain("两步验证");
  } finally { globalThis.fetch = orig; }
});
test("登录成功：复用任意可用 key，真探过滤 GROUP_DELETED", async () => {
  const orig = globalThis.fetch;
  try {
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (u.endsWith("/auth/login")) return Response.json({ code: 0, data: { access_token: "jwt", refresh_token: "r1", user: { id: 1 } } });
      if (u.endsWith("/auth/me")) return Response.json({ code: 0, data: { id: 1, balance: 10, concurrency: 5 } });
      if (new URL(u).pathname.endsWith("/keys")) return Response.json({ code: 0, data: { items: [
        { id: 1, name: "mine", status: "active", key: "sk-deleted" },
        { id: 2, name: "other", status: "active", key: "sk-good" },
      ] } });
      if (u.endsWith("/models")) {
        const auth = new Headers(init?.headers).get("authorization") ?? "";
        if (auth.includes("sk-deleted")) return new Response(JSON.stringify({ code: 403, message: "GROUP_DELETED" }), { status: 403 });
        return Response.json({ code: 0, data: [{ id: "gpt-6.1-sol" }] });
      }
      return Response.json({ code: 0, data: {} });
    };
    const plugin = await OmniAIPlugin({ client: {} }, {});
    const r = await plugin.auth.methods[0].authorize({ email: "a@test.com", password: "pw" });
    expect(r.type).toBe("success");
    expect(r.key).toBe("sk-good");
    expect(r.accountId).toBe("a@test.com");
    expect(r.metadata.accessToken).toBe("jwt");
  } finally { globalThis.fetch = orig; }
});
test("ensureOmniKey：一把没有才新建 magpie-1", async () => {
  const orig = globalThis.fetch;
  try {
    let createdBody = null;
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (new URL(u).pathname.endsWith("/keys")) {
        if ((init?.method ?? "GET") === "POST") { createdBody = JSON.parse(String(init.body)); return Response.json({ code: 0, data: { key: "sk-new" } }); }
        return Response.json({ code: 0, data: { items: [] } });
      }
      if (u.endsWith("/groups/available")) return Response.json({ code: 0, data: [{ id: 3, status: "active" }] });
      if (u.endsWith("/models")) return Response.json({ code: 0, data: [{ id: "gpt-6.1-sol" }] });
      return Response.json({ code: 0, data: {} });
    };
    const info = await ensureOmniKey("https://sub.omniai.cc", "https://sub.omniai.cc/v1", "jwt", (b, k) => listModels(b, k));
    expect(info.key).toBe("sk-new");
    expect(info.created).toBe(true);
    expect(createdBody.name).toBe("magpie-1");
    expect(createdBody.group_id).toBe(3);
  } finally { globalThis.fetch = orig; }
});
test("模型清单：OmniAI 默认不限额（由 Magpie 自己识别），id 不带分组后缀", async () => {
  const orig = globalThis.fetch;
  try {
    globalThis.fetch = async (url) => {
      if (String(url).endsWith("/models")) return Response.json({ code: 0, data: [{ id: "gpt-6.1-sol" }, { id: "claude-opus-5" }] });
      return Response.json({ code: 0, data: {} });
    };
    const plugin = await OmniAIPlugin({ client: {} }, {});
    const models = await plugin.provider.models({ models: {} }, { auth: { type: "api", key: "sk-x" } });
    expect(models["gpt-6.1-sol"].limit).toBeUndefined();
    expect(models["claude-opus-5"].api.npm).toBe("@ai-sdk/anthropic");
    expect(models["gpt-6.1-sol"].api.npm).toBe("@ai-sdk/openai");
  } finally { globalThis.fetch = orig; }
});
test("签到：/api/checkin（不在 /api/v1 下），首日规则按状态走", async () => {
  const orig = globalThis.fetch;
  const seen = [];
  try {
    globalThis.fetch = async (url, init) => {
      seen.push(String(url));
      if (String(url).includes("/api/checkin/status")) return Response.json({ code: 0, data: { enabled: true, checked_in: false, can_checkin: true, streak: 0, amount: 288 } });
      if (String(url).includes("/api/checkin") && (init?.method ?? "GET") === "POST") return Response.json({ code: 0, data: { amount: 288 } });
      return Response.json({ code: 0, data: {} });
    };
    const plugin = await OmniAIPlugin({ client: {} }, {});
    const r = await plugin.auth.checkin(async () => ({ type: "api", key: "sk-x", metadata: { accessToken: "jwt" } }));
    expect(r.outcome).toBe("claimed");
    expect(r.credit).toBe(288);
    expect(seen.some((u) => u.includes("/api/checkin/status"))).toBe(true);
    expect(seen.some((u) => u.includes("/api/v1/checkin"))).toBe(false);
  } finally { globalThis.fetch = orig; }
});
test("签到：今天已签 -> done", async () => {
  const orig = globalThis.fetch;
  try {
    globalThis.fetch = async (url) => {
      if (String(url).includes("/api/checkin/status")) return Response.json({ code: 0, data: { enabled: true, checked_in: true, streak: 3, amount: 318 } });
      return Response.json({ code: 0, data: {} });
    };
    const plugin = await OmniAIPlugin({ client: {} }, {});
    const r = await plugin.auth.checkin(async () => ({ type: "api", key: "sk-x", metadata: { accessToken: "jwt" } }));
    expect(r.outcome).toBe("done");
  } finally { globalThis.fetch = orig; }
});
test("余额：读 /api/v1/auth/me", async () => {
  const orig = globalThis.fetch;
  try {
    globalThis.fetch = async (url) => {
      if (String(url).endsWith("/auth/me")) return Response.json({ code: 0, data: { id: 1, balance: 12.5, concurrency: 3 } });
      return Response.json({ code: 0, data: {} });
    };
    const plugin = await OmniAIPlugin({ client: {} }, {});
    const u = await plugin.auth.usage(async () => ({ type: "api", key: "sk-x", metadata: { accessToken: "jwt" } }));
    expect(u.balance).toBe("12.50 USD");
    expect(u.windows.find((w) => w.name === "并发上限")?.display).toBe("3");
  } finally { globalThis.fetch = orig; }
});
test("直接贴 API key 登录：无余额显示，usage 返回空窗口", async () => {
  const plugin = await OmniAIPlugin({ client: {} }, {});
  const u = await plugin.auth.usage(async () => ({ type: "api", key: "sk-x" }));
  expect(u.windows).toEqual([]);
});
test("登录走 /api/v1/auth/login 和 /api/v1/auth/me（不是裸 /auth/…）", async () => {
  const orig = globalThis.fetch;
  const seen = [];
  try {
    globalThis.fetch = async (url, init) => {
      seen.push(String(url));
      const u = String(url);
      if (u.endsWith("/api/v1/auth/login")) return Response.json({ code: 0, data: { access_token: "jwt", refresh_token: "r1", user: { id: 1 } } });
      if (u.endsWith("/api/v1/auth/me")) return Response.json({ code: 0, data: { id: 1, balance: 10, concurrency: 5 } });
      if (new URL(u).pathname.endsWith("/keys")) return Response.json({ code: 0, data: { items: [{ id: 1, name: "mine", status: "active", key: "sk-good" }] } });
      if (u.endsWith("/models")) return Response.json({ code: 0, data: [{ id: "gpt-6.1-sol" }] });
      if (u.endsWith("/groups/available")) return Response.json({ code: 0, data: [] });
      return Response.json({ code: 0, data: {} });
    };
    const plugin = await OmniAIPlugin({ client: {} }, {});
    const r = await plugin.auth.methods[0].authorize({ email: "a@test.com", password: "pw" });
    expect(r.type).toBe("success");
    expect(seen.some((u) => u === "https://sub.omniai.cc/auth/login")).toBe(false);
    expect(seen.some((u) => u === "https://sub.omniai.cc/auth/me")).toBe(false);
    expect(seen.some((u) => u.endsWith("/api/v1/auth/login"))).toBe(true);
    expect(seen.some((u) => u.endsWith("/api/v1/auth/me"))).toBe(true);
  } finally { globalThis.fetch = orig; }
});
test("loader：Responses 改写 + Claude 身份补句默认开启 + 100/95 历史封装", async () => {
  const orig = globalThis.fetch;
  let seenBody = null;
  try {
    globalThis.fetch = async (input, init) => {
      seenBody = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ output: [] }), { status: 200 });
    };
    const plugin = await OmniAIPlugin({ client: {} }, {});
    const loader = await plugin.auth.loader(async () => ({ type: "api", key: "sk-x" }));
    await loader.fetch("https://sub.omniai.cc/v1/responses", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "claude-opus-5", previous_response_id: "r1", store: true, input: [{ role: "system", content: "hi" }, { role: "user", content: "hello" }] }),
    });
    expect(seenBody.previous_response_id).toBeUndefined();
    expect(seenBody.store).toBe(false);
    expect(seenBody.instructions).toContain("You are Claude Code");
    expect(seenBody.input[0].role).toBe("user");
    // 101 条 user 消息：打包后保留最近 95 条原生
    const input = [];
    for (let i = 0; i < 101; i++) {
      input.push({ role: "user", content: [{ type: "input_text", text: `user ${i}` }] });
      input.push({ role: "assistant", content: [{ type: "output_text", text: `reply ${i}` }] });
    }
    await loader.fetch("https://sub.omniai.cc/v1/responses", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-6.1-sol", input }),
    });
    const nativeUsers = seenBody.input.slice(1).filter((x) => x.role === "user");
    expect(nativeUsers.length).toBe(95);
    expect(nativeUsers[0].content[0].text).toBe("user 6");
  } finally { globalThis.fetch = orig; }
});
test("loader：historyPacking=false 时不打包（omniai 选项）", async () => {
  const orig = globalThis.fetch;
  let seenBody = null;
  try {
    globalThis.fetch = async (input, init) => {
      seenBody = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ output: [] }), { status: 200 });
    };
    const plugin = await OmniAIPlugin({ client: {} }, { omniai: { historyPacking: false } });
    const loader = await plugin.auth.loader(async () => ({ type: "api", key: "sk-x" }));
    const input = [];
    for (let i = 0; i < 101; i++) input.push({ role: "user", content: [{ type: "input_text", text: `user ${i}` }] });
    await loader.fetch("https://sub.omniai.cc/v1/responses", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-6.1-sol", input }),
    });
    expect(seenBody.input.length).toBe(101);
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
    const plugin = await OmniAIPlugin({ client: {} }, {});
    const loader = await plugin.auth.loader(async () => ({ type: "api", key: "sk-x" }));
    const messages = [];
    for (let i = 0; i < 101; i++) {
      messages.push({ role: "user", content: `user ${i}` });
      messages.push({ role: "assistant", content: `reply ${i}` });
    }
    await loader.fetch("https://sub.omniai.cc/v1/chat/completions", {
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
    expect(nativeUsers.at(-1).content).toBe("user 100");
  } finally { globalThis.fetch = orig; }
});
test("loader：Chat 100 条 user 不打包；historyPacking=false 时 101 条也不打包", async () => {
  const orig = globalThis.fetch;
  let seenBody = null;
  try {
    globalThis.fetch = async (input, init) => {
      seenBody = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ choices: [] }), { status: 200 });
    };
    const plugin = await OmniAIPlugin({ client: {} }, {});
    const loader = await plugin.auth.loader(async () => ({ type: "api", key: "sk-x" }));
    const messages100 = [];
    for (let i = 0; i < 100; i++) messages100.push({ role: "user", content: `user ${i}` });
    await loader.fetch("https://sub.omniai.cc/v1/chat/completions", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-6.1-sol", messages: messages100 }),
    });
    expect(seenBody.messages).toEqual(messages100);
    const pluginOff = await OmniAIPlugin({ client: {} }, { omniai: { historyPacking: false } });
    const loaderOff = await pluginOff.auth.loader(async () => ({ type: "api", key: "sk-x" }));
    const messages101 = [];
    for (let i = 0; i < 101; i++) messages101.push({ role: "user", content: `user ${i}` });
    await loaderOff.fetch("https://sub.omniai.cc/v1/chat/completions", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-6.1-sol", messages: messages101 }),
    });
    expect(seenBody.messages.length).toBe(101);
  } finally { globalThis.fetch = orig; }
});
test("loader：按 modelGroups 换分组 key，缺 key 时 503；UA 403 client_not_allowed 时用默认 UA 重试", async () => {
  const orig = globalThis.fetch;
  let seenAuth = null, calls = 0;
  try {
    globalThis.fetch = async (input, init) => {
      calls++;
      seenAuth = new Headers(init.headers).get("authorization");
      if (calls === 1) return new Response(JSON.stringify({ error: { message: "client_not_allowed" } }), { status: 403 });
      return new Response(JSON.stringify({ output: [] }), { status: 200 });
    };
    const plugin = await OmniAIPlugin({ client: {} }, {});
    const loader = await plugin.auth.loader(async () => ({
      type: "api", key: "sk-primary",
      metadata: { groupKeys: { 3: "sk-om-g3" }, modelGroups: { "gpt-6.1-sol": 3 } },
    }));
    const res = await loader.fetch("https://sub.omniai.cc/v1/responses", {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": "claude-cli/2.1.0" },
      body: JSON.stringify({ model: "gpt-6.1-sol", input: [{ role: "user", content: "hi" }] }),
    });
    expect(res.status).toBe(200);
    expect(seenAuth).toBe("Bearer sk-om-g3");
    expect(calls).toBe(2);
    // 缺 key 的分组：503
    const loader2 = await plugin.auth.loader(async () => ({
      type: "api", key: "sk-primary",
      metadata: { groupKeys: {}, modelGroups: { "gpt-6.1-sol": 9 } },
    }));
    const bad = await loader2.fetch("https://sub.omniai.cc/v1/responses", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-6.1-sol", input: [{ role: "user", content: "hi" }] }),
    });
    expect(bad.status).toBe(503);
  } finally { globalThis.fetch = orig; }
});
test("模型清单：多分组，每组一把 key，名字带倍率，id 不带 -g 后缀，带工具探测", async () => {
  const orig = globalThis.fetch;
  const saved = [];
  try {
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (u.endsWith("/groups/available")) return Response.json({ code: 0, data: [{ id: 3, name: "A组", rate_multiplier: 0.5 }, { id: 4, name: "B组", rate_multiplier: 1 }] });
      if (new URL(u).pathname.endsWith("/keys")) return Response.json({ code: 0, data: { page: 1, page_size: 100, total: 2, pages: 1, items: [{ id: 1, group_id: 3, status: "active", key: "sk-om-g3" }, { id: 2, group_id: 4, status: "active", key: "sk-om-g4" }] } });
      if (u.endsWith("/user/profile")) return Response.json({ code: 0, data: { balance: 10, dedicated_balance: 5 } });
      if (u.endsWith("/models")) {
        const key = new Headers(init?.headers).get("authorization") ?? "";
        if (key.includes("sk-om-g3")) return Response.json({ code: 0, data: [{ id: "gpt-6.1-sol", display_name: "GPT-6.1 Sol" }] });
        return Response.json({ code: 0, data: [{ id: "gpt-6.1-sol" }, { id: "gpt-6.2-sol" }, { id: "gpt-image-1" }] });
      }
      if (u.endsWith("/responses")) return new Response(JSON.stringify({ output: [] }), { status: 200 });
      return Response.json({ code: 0, data: {} });
    };
    const plugin = await OmniAIPlugin({ client: { auth: { set: async (args) => { saved.push(args); } } } }, {});
    const models = await plugin.provider.models({ models: {} }, { auth: { type: "api", key: "sk-om-g3", metadata: { accessToken: "jwt", primaryGroup: 3 } } });
    expect(Object.keys(models)).toContain("gpt-6.1-sol");
    expect(Object.keys(models)).toContain("gpt-6.2-sol");
    expect(Object.keys(models).some((id) => /-g\d+$/.test(id))).toBe(false);
    expect(Object.keys(models).some((id) => id.startsWith("gpt-image"))).toBe(false);
    expect(models["gpt-6.1-sol"].name).toBe("GPT-6.1 Sol · 0.5x");
    expect(models["gpt-6.1-sol"].limit).toBeUndefined();
    expect(models["gpt-6.1-sol"].tool_call).toBe(true);
    const persisted = saved[0]?.body?.metadata;
    expect(persisted?.modelGroups?.["gpt-6.1-sol"]).toBe(3);
    expect(persisted?.groupKeys?.["4"]).toBe("sk-om-g4");
  } finally { globalThis.fetch = orig; }
});
test("工具探测：明确不支持=false，5xx=null 保留原值", async () => {
  const orig = globalThis.fetch;
  try {
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (u.endsWith("/models")) return Response.json({ code: 0, data: [{ id: "gpt-6.1-sol" }, { id: "gpt-6.2-sol" }] });
      if (u.endsWith("/responses")) {
        const body = JSON.parse(String(init.body));
        if (body.model === "gpt-6.1-sol") return new Response(JSON.stringify({ error: { message: "model does not support tool calls" } }), { status: 400 });
        return new Response("boom", { status: 500 });
      }
      return Response.json({ code: 0, data: {} });
    };
    const plugin = await OmniAIPlugin({ client: {} }, {});
    const models = await plugin.provider.models({ models: {} }, { auth: { type: "api", key: "sk-probe-x" } });
    expect(models["gpt-6.1-sol"].tool_call).toBe(false);
    expect(models["gpt-6.2-sol"].tool_call).toBe(true);
  } finally { globalThis.fetch = orig; }
});
test("usage：余额 + 并发 + 专属额度 + 签到窗口", async () => {
  const orig = globalThis.fetch;
  try {
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.endsWith("/api/v1/auth/me")) return Response.json({ code: 0, data: { id: 1, balance: 12.5, concurrency: 3, dedicated_balance: 2 } });
      if (u.includes("/api/checkin/status")) return Response.json({ code: 0, data: { enabled: true, checked_in: false, can_checkin: true, streak: 2, amount: 308 } });
      return Response.json({ code: 0, data: {} });
    };
    const plugin = await OmniAIPlugin({ client: {} }, {});
    const out = await plugin.auth.usage(async () => ({ type: "api", key: "sk-x", metadata: { accessToken: "jwt" } }));
    expect(out.balance).toBe("12.50 USD");
    expect(out.windows.find((w) => w.name === "专属额度")?.display).toBe("2.00 额度");
    expect(out.windows.find((w) => w.name === "每日签到")?.display).toContain("今日可签到");
  } finally { globalThis.fetch = orig; }
});

test("M7 refresh：OmniAI 补齐顶层 access/refresh/expires，API key 用 key 字段带回", async () => {
  const orig = globalThis.fetch;
  try {
    globalThis.fetch = async (url) => {
      if (String(url).endsWith("/api/v1/auth/refresh")) return Response.json({ code: 0, data: { access_token: "jwt-new", refresh_token: "r-new", expires_in: 7200 } });
      return Response.json({ code: 0, data: {} });
    };
    const plugin = await OmniAIPlugin({ client: {} }, {});
    const r = await plugin.auth.refresh({ type: "api", key: "sk-old", metadata: { accessToken: "jwt-old", refreshToken: "r-old" } });
    expect(r.access).toBe("jwt-new");
    expect(r.key).toBe("sk-old");
    expect(r.panelToken).toBe("jwt-new");
    expect(r.refresh).toBe("r-new");
    expect(r.expires).toBeGreaterThan(Date.now());
    expect(r.metadata.accessToken).toBe("jwt-new");
  } finally { globalThis.fetch = orig; }
});
test("M7 refresh：OmniAI 无 refresh token 时抛登录过期", async () => {
  const plugin = await OmniAIPlugin({ client: {} }, {});
  await expect(plugin.auth.refresh({ type: "api", key: "sk-old", metadata: {} })).rejects.toMatchObject({ signIn: "expired" });
});
test("M4 listModels：OmniAI 多分组全失败返回兜底并打 fellBack，不清空", async () => {
  const orig = globalThis.fetch;
  try {
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes("/groups/available")) return Response.json({ code: 0, data: [{ id: 3, name: "A", rate_multiplier: 1 }] });
      if (new URL(u).pathname.includes("/keys")) return Response.json({ code: 0, data: { items: [{ id: 1, group_id: 3, status: "active", key: "sk-g3" }] } });
      if (u.endsWith("/models")) return Response.json({ code: 0, data: [] });
      if (u.includes("/user/profile")) return Response.json({ code: 0, data: { balance: 10, dedicated_balance: 0 } });
      return Response.json({ code: 0, data: {} });
    };
    const plugin = await OmniAIPlugin({ client: { auth: { set: async () => {} } } }, {});
    const fallback = { "gpt-6.1-sol": { id: "gpt-6.1-sol", name: "GPT-6.1 Sol" } };
    const out = await plugin.provider.models({ models: fallback }, { auth: { type: "api", key: "sk-g3", metadata: { accessToken: "jwt", primaryGroup: 3 } } });
    expect(Object.keys(out)).toEqual(["gpt-6.1-sol"]);
    expect(out[Symbol.for("magpie.fellBack")]).toBe(true);
    expect(out[Symbol.for("magpie.fellBackWhy")]).toContain("已保留上次的列表");
  } finally { globalThis.fetch = orig; }
});
