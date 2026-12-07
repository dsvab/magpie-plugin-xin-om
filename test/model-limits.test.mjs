import { test, expect } from "bun:test";
import { OmniAIPlugin } from "../index.mjs";
import { resolveModelLimits, parseModelLimits } from "../core/models.mjs";

test("modelLimits：数字只定 context，不补 output", () => {
  expect(resolveModelLimits("gpt-6.1-sol", { modelLimits: { "gpt-6.1-sol": 1000000 } }))
    .toEqual({ context: 1000000 });
});

test("modelLimits：对象同时定 context 和 output", () => {
  expect(resolveModelLimits("gpt-6.2-sol", { modelLimits: { "gpt-6.2-sol": { context: 1000000, output: 64000 } } }))
    .toEqual({ context: 1000000, output: 64000 });
});

test("modelLimits：\"*\" 通配只对未单独指定的模型生效", () => {
  const opts = { modelLimits: { "*": 400000, "gpt-6.1-sol": 1000000 } };
  expect(resolveModelLimits("gpt-6.1-sol", opts)).toEqual({ context: 1000000 });
  expect(resolveModelLimits("gpt-6.2-sol", opts)).toEqual({ context: 400000 });
  expect(resolveModelLimits("gpt-6.2-sol", { modelLimits: { "*": { context: 400000, output: 64000 } } }))
    .toEqual({ context: 400000, output: 64000 });
});

test("modelLimits：字符串 JSON 能解析，解析失败回落不限额", () => {
  expect(resolveModelLimits("gpt-6.1-sol", { modelLimits: '{"gpt-6.1-sol":1000000}' }))
    .toEqual({ context: 1000000 });
  expect(resolveModelLimits("gpt-6.1-sol", { modelLimits: "{not json" }))
    .toEqual({});
  expect(parseModelLimits(null)).toEqual({});
  expect(parseModelLimits(42)).toEqual({});
});

test("modelLimits：什么都没配就不填（交给 Magpie 自己识别）", () => {
  expect(resolveModelLimits("gpt-6.1-sol", {})).toEqual({});
  expect(resolveModelLimits("gpt-6.1-sol")).toEqual({});
  expect(resolveModelLimits("gpt-6.1-sol", { modelLimits: {} })).toEqual({});
});

test("modelLimits：非法值忽略并回落（负数、0、NaN、非数字、空对象）", () => {
  const opts = {
    modelLimits: {
      "gpt-6.1-sol": -5,
      "gpt-6-astra": 0,
      "gpt-6.2-sol": NaN,
      "gpt-6.2-astra": "abc",
      "claude-opus-5": {},
      "gpt-6.1-sol-x": { context: -1, output: 0 },
    },
  };
  for (const id of ["gpt-6.1-sol", "gpt-6-astra", "gpt-6.2-sol", "gpt-6.2-astra", "claude-opus-5"]) {
    expect(resolveModelLimits(id, opts)).toEqual({});
  }
  // 对象里单个字段非法时只丢该字段，合法字段保留
  expect(resolveModelLimits("gpt-6.1-sol-x", opts)).toEqual({});
  expect(resolveModelLimits("gpt-6.1-sol", { modelLimits: { "gpt-6.1-sol": { context: 1000000, output: -1 } } }))
    .toEqual({ context: 1000000 });
});

test("modelLimits：优先级 单模型 > \"*\" > defaultContext/defaultOutput，不再补内置默认", () => {
  const base = { defaultContext: 500000, defaultOutput: 48000 };
  expect(resolveModelLimits("unknown-model", base)).toEqual({ context: 500000, output: 48000 });
  expect(resolveModelLimits("unknown-model", { ...base, modelLimits: { "*": 400000 } }))
    .toEqual({ context: 400000, output: 48000 });
  expect(resolveModelLimits("unknown-model", { ...base, modelLimits: { "*": 400000, "unknown-model": 1000000 } }))
    .toEqual({ context: 1000000, output: 48000 });
  // 非法的全局默认也回落不限额
  expect(resolveModelLimits("unknown-model", { defaultContext: 0, defaultOutput: -1 }))
    .toEqual({});
});

test("兜底模型：declareProvider 走配置的 modelLimits，没配的不填 limit", async () => {
  const plugin = await OmniAIPlugin({ client: {} }, { omniai: { modelLimits: { "gpt-6.1-sol": 1000000, "gpt-6.2-sol": { context: 800000, output: 64000 } } } });
  const cfg = {};
  await plugin.config(cfg);
  const models = cfg.provider.omniai.models;
  expect(models["gpt-6.1-sol"].limit).toEqual({ context: 1000000 });
  expect(models["gpt-6.2-sol"].limit).toEqual({ context: 800000, output: 64000 });
  // 没配的兜底模型不限额
  expect(models["gpt-6-astra"].limit).toBeUndefined();
  expect(models["gpt-6.2-astra"].limit).toBeUndefined();
});

test("模型清单（单 key 路径）：listModels 走配置的 modelLimits", async () => {
  const orig = globalThis.fetch;
  try {
    globalThis.fetch = async (url) => {
      if (String(url).endsWith("/models")) return Response.json({ code: 0, data: [{ id: "gpt-6.1-sol" }, { id: "gpt-6.2-sol" }] });
      if (String(url).endsWith("/responses")) return new Response(JSON.stringify({ output: [] }), { status: 200 });
      return Response.json({ code: 0, data: {} });
    };
    const plugin = await OmniAIPlugin({ client: {} }, { omniai: { modelLimits: { "gpt-6.1-sol": 1000000, "*": 400000 } } });
    const models = await plugin.provider.models({ models: {} }, { auth: { type: "api", key: "sk-x" } });
    expect(models["gpt-6.1-sol"].limit).toEqual({ context: 1000000 });
    expect(models["gpt-6.2-sol"].limit).toEqual({ context: 400000 });
  } finally { globalThis.fetch = orig; }
});

test("模型清单（多分组路径）：listModels 走配置的 modelLimits", async () => {
  const orig = globalThis.fetch;
  try {
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (u.endsWith("/groups/available")) return Response.json({ code: 0, data: [{ id: 3, name: "A组", rate_multiplier: 1 }] });
      if (new URL(u).pathname.endsWith("/keys")) return Response.json({ code: 0, data: { page: 1, page_size: 100, total: 1, pages: 1, items: [{ id: 1, group_id: 3, status: "active", key: "sk-om-g3" }] } });
      if (u.endsWith("/user/profile")) return Response.json({ code: 0, data: { balance: 10, dedicated_balance: 5 } });
      if (u.endsWith("/models")) return Response.json({ code: 0, data: [{ id: "gpt-6.1-sol", display_name: "GPT-6.1 Sol" }] });
      if (u.endsWith("/responses")) return new Response(JSON.stringify({ output: [] }), { status: 200 });
      return Response.json({ code: 0, data: {} });
    };
    const plugin = await OmniAIPlugin({ client: { auth: { set: async () => {} } } }, { omniai: { modelLimits: '{"gpt-6.1-sol":{"context":1000000,"output":64000}}' } });
    const models = await plugin.provider.models({ models: {} }, { auth: { type: "api", key: "sk-om-g3", metadata: { accessToken: "jwt", primaryGroup: 3 } } });
    expect(models["gpt-6.1-sol"].limit).toEqual({ context: 1000000, output: 64000 });
  } finally { globalThis.fetch = orig; }
});
