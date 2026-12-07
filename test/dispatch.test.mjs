import { test, expect } from "bun:test";
import { XingchiPlugin, OmniAIPlugin, _internal } from "../index.mjs";

test("入口只导出两个插件函数 + _internal 对象，没有默认导出", async () => {
  const mod = await import("../index.mjs");
  expect(typeof mod.XingchiPlugin).toBe("function");
  expect(typeof mod.OmniAIPlugin).toBe("function");
  expect(mod.default).toBe(undefined);
  expect(typeof mod._internal).toBe("object");
  // _internal 里没有可被宿主当插件调用的顶层函数以外的东西？_internal 本身是对象
  expect(Object.values(mod).filter((v) => typeof v === "function").length).toBe(2);
});
test("两个 provider 互不串：config 各自声明", async () => {
  const x = await XingchiPlugin({ client: {} }, {});
  const o = await OmniAIPlugin({ client: {} }, {});
  const cx = {}; await x.config(cx);
  const co = {}; await o.config(co);
  expect(cx.provider.xingchi).toBeDefined();
  expect(cx.provider.omniai).toBe(undefined);
  expect(co.provider.omniai).toBeDefined();
  expect(co.provider.xingchi).toBe(undefined);
  expect(x.auth.provider).toBe("xingchi");
  expect(o.auth.provider).toBe("omniai");
  expect(x.provider.id).toBe("xingchi");
  expect(o.provider.id).toBe("omniai");
  expect(Object.keys(cx.provider.xingchi.models).length).toBe(16);
  expect(Object.keys(co.provider.omniai.models).length).toBe(4);
});
test("登录方法互不串", async () => {
  const x = await XingchiPlugin({ client: {} }, {});
  const o = await OmniAIPlugin({ client: {} }, {});
  expect(x.auth.methods.length).toBe(3);
  expect(x.auth.methods[0].type).toBe("oauth");
  expect(o.auth.methods.length).toBe(2);
  expect(o.auth.methods[0].label).toContain("邮箱");
});
test("选项按站点分组，不互相覆盖", async () => {
  const x = await XingchiPlugin({ client: {} }, { xingchi: { userAgent: "claude", historyPacking: false }, omniai: { baseUrl: "https://example.test" } });
  const o = await OmniAIPlugin({ client: {} }, { xingchi: { userAgent: "claude", historyPacking: false }, omniai: { baseUrl: "https://example.test" } });
  const cx = {}; await x.config(cx);
  const co = {}; await o.config(co);
  // OmniAI 的 baseUrl 应为自定义值，星驰不受影响
  expect(co.provider.omniai.api).toBe("https://example.test/v1");
  expect(cx.provider.xingchi.api).toBe("https://api.xingchiapi.com/v1");
});
test("账号隔离：星驰的 groupRoutes 不会出现在 OmniAI 实例里", async () => {
  const x = await XingchiPlugin({ client: {} }, {});
  const o = await OmniAIPlugin({ client: {} }, {});
  // 两个实例的 loader 各自独立调用，不共享 auth
  const xl = await x.auth.loader(async () => ({ type: "api", key: "sk-xingchi" }));
  const ol = await o.auth.loader(async () => ({ type: "api", key: "sk-omniai" }));
  expect(xl.apiKey).toBe("sk-xingchi");
  expect(ol.apiKey).toBe("sk-omniai");
  expect(xl.baseURL).toContain("xingchiapi.com");
  expect(ol.baseURL).toContain("omniai.cc");
});
test("两个 provider 各有自己的图标，互不相同", async () => {
  const x = await XingchiPlugin({ client: {} }, {});
  const o = await OmniAIPlugin({ client: {} }, {});
  expect(typeof x.auth.icon).toBe("string");
  expect(typeof o.auth.icon).toBe("string");
  expect(x.auth.icon.length).toBeGreaterThan(0);
  expect(o.auth.icon.length).toBeGreaterThan(0);
  expect(x.auth.icon.startsWith("https://") || x.auth.icon.startsWith("data:")).toBe(true);
  expect(o.auth.icon.startsWith("https://") || o.auth.icon.startsWith("data:")).toBe(true);
  expect(x.auth.icon).not.toBe(o.auth.icon);
  expect(x.auth.icon).toContain("xingchi");
  expect(o.auth.icon).toContain("omniai");
});
test("缓存文件名带站点前缀", async () => {
  const { readFile } = await import("node:fs/promises");
  const adapter = await readFile(new URL("../sites/xingchi/adapter.mjs", import.meta.url), "utf8");
  expect(adapter).toContain("xingchi-groups.json");
  const plugin = await readFile(new URL("../core/plugin.mjs", import.meta.url), "utf8");
  expect(plugin).not.toContain("if (site ===");
  expect(plugin).not.toContain('site === "xingchi"');
});
