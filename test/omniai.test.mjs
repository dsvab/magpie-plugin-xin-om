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
test("模型清单：OmniAI 固定 200000/32000，id 不带分组后缀", async () => {
  const orig = globalThis.fetch;
  try {
    globalThis.fetch = async (url) => {
      if (String(url).endsWith("/models")) return Response.json({ code: 0, data: [{ id: "gpt-6.1-sol" }, { id: "claude-opus-5" }] });
      return Response.json({ code: 0, data: {} });
    };
    const plugin = await OmniAIPlugin({ client: {} }, {});
    const models = await plugin.provider.models({ models: {} }, { auth: { type: "api", key: "sk-x" } });
    expect(models["gpt-6.1-sol"].limit).toEqual({ context: 200000, output: 32000 });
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
