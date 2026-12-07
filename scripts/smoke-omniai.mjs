// scripts/smoke-omniai.mjs — OmniAI 真网关冒烟：模拟 Magpie 宿主调用插件钩子。
// 用法：OMNIAI_API_KEY=sk-... bun run scripts/smoke-omniai.mjs
// 模型不写死：先拉实时清单，再挑一个当前可用的模型来测。需要真实 key，未提供时退出 2。
import { OmniAIPlugin } from "../index.mjs";

const KEY = process.env.OMNIAI_API_KEY;
if (!KEY) { console.error("缺少 OMNIAI_API_KEY"); process.exit(2); }
const BASE = "https://sub.omniai.cc/v1";
const hooks = await OmniAIPlugin({ client: {} }, {});
const cfg = {};
await hooks.config(cfg);
const provider = cfg.provider.omniai;
console.log("provider:", provider.name, provider.npm, provider.api);
console.log("兜底清单:", Object.keys(provider.models).length, "个");
const loader = await hooks.auth.loader(async () => ({ type: "api", key: KEY }));
console.log("loader baseURL:", loader.baseURL, "apiKey present:", Boolean(loader.apiKey));
const live = await hooks.provider.models(provider, { auth: { type: "api", key: KEY } });
console.log("实时清单:", Object.keys(live).length, "->", Object.keys(live).join(","));
const usage = await hooks.auth.usage(async () => ({ type: "api", key: KEY }));
console.log("usage (API-key 账号无面板 token，预期 windows 为空):", JSON.stringify(usage));
const ids = Object.keys(live);
if (!ids.length) { console.error("网关没有可用模型，跳过请求测试"); process.exit(1); }
const MODEL = ids[0];
console.log("本次测试用的模型:", MODEL);
let failed = false;
const ok = (s) => s >= 200 && s < 300;
// 走插件自己的 loader.fetch（Responses 改写、Claude 身份、UA、分组换 key 都在里面），
// 验证 key 与模型可用；再补一个 Chat Completions 请求，验证 messages 体也能走 loader。
const res = await loader.fetch(`${BASE}/responses`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ model: MODEL, input: [{ role: "user", content: "say hi" }], max_output_tokens: 20 }),
});
console.log("responses status:", res.status, "|", (await res.text()).slice(0, 200));
if (!ok(res.status)) failed = true;
const res2 = await loader.fetch(`${BASE}/chat/completions`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ model: MODEL, messages: [{ role: "user", content: "say hi" }], max_tokens: 20 }),
});
console.log("chat status:", res2.status, "|", (await res2.text()).slice(0, 200));
if (!ok(res2.status)) failed = true;
console.log(failed ? "SMOKE FAILED" : "SMOKE OK");
process.exit(failed ? 1 : 0);
