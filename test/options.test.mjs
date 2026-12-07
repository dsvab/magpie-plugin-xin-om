import { test, expect } from "bun:test";
import { readFile } from "node:fs/promises";
import { OmniAIPlugin, XingchiPlugin, _internal } from "../index.mjs";

const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));

test("package.json 的 magpie.options 暴露全部设置项（两站）", () => {
  for (const site of ["omniai", "xingchi"]) {
    const opts = pkg.magpie.options[site];
    // UA 预设、百轮压缩开关、自动签到开关都要在界面上能看到
    expect(Object.hasOwn(opts, "userAgent")).toBe(true);
    expect(opts.historyPacking).toBe(true);
    expect(opts.checkinEnabled).toBe(true);
  }
  // modelLimits 默认是空对象：不限额，交给 Magpie 自己识别
  expect(pkg.magpie.options.omniai.modelLimits).toEqual({});
});

test("userAgent 默认空串 = 保留上游自带 UA，不改行为", () => {
  expect(pkg.magpie.options.omniai.userAgent).toBe("");
  expect(pkg.magpie.options.xingchi.userAgent).toBe("");
  // 空串解析后是 null（不覆盖），预设名才覆盖
  expect(_internal.resolveUserAgent("")).toBeNull();
  expect(_internal.resolveUserAgent(null)).toBeNull();
  expect(_internal.resolveUserAgent("claude")).toContain("claude-cli/");
});

test("checkinEnabled=false：OmniAI 签到直接 inactive，不发任何请求", async () => {
  const orig = globalThis.fetch;
  try {
    globalThis.fetch = async () => { throw new Error("checkin 已关闭，不应发请求"); };
    const plugin = await OmniAIPlugin({ client: {} }, { omniai: { checkinEnabled: false } });
    const r = await plugin.auth.checkin(async () => ({ type: "api", key: "sk-x", metadata: { accessToken: "jwt" } }));
    expect(r.outcome).toBe("inactive");
  } finally { globalThis.fetch = orig; }
});

test("checkinEnabled=false：星驰签到直接 inactive，不发任何请求", async () => {
  const orig = globalThis.fetch;
  try {
    globalThis.fetch = async () => { throw new Error("checkin 已关闭，不应发请求"); };
    const plugin = await XingchiPlugin({}, { xingchi: { checkinEnabled: false } });
    const r = await plugin.auth.checkin(async () => ({ type: "api", key: "sk-x", metadata: { accessToken: "jwt" } }));
    expect(r.outcome).toBe("inactive");
  } finally { globalThis.fetch = orig; }
});

test("M6/S3：package.json 声明 baseUrl，图标是包内 data URI，files 含 NOTICE/assets", async () => {
  expect(pkg.magpie.options.xingchi.baseUrl).toBe("https://api.xingchiapi.com/v1");
  expect(pkg.magpie.options.omniai.baseUrl).toBe("https://sub.omniai.cc");
  expect(pkg.magpie.icon.startsWith("data:image/svg+xml;base64,")).toBe(true);
  expect(pkg.magpie.icon.length).toBeLessThan(1024 * 1024);
  expect(pkg.files).toContain("NOTICE.md");
  expect(pkg.files).toContain("assets/");
  const lic = await readFile(new URL("../LICENSE", import.meta.url), "utf8");
  // M2：纯 MIT 文本，没有追加的 Source notices 段（GitHub 才能识别为 MIT）
  expect(lic).not.toContain("Source notices");
  expect(lic).toContain("MIT License");
  const notice = await readFile(new URL("../NOTICE.md", import.meta.url), "utf8");
  expect(notice).toContain("magpie-plugin-xingchi");
  const readme = await readFile(new URL("../README.md", import.meta.url), "utf8");
  expect(readme).not.toContain("2228293026");
  expect(readme).not.toContain("KerwinZheung");
});
