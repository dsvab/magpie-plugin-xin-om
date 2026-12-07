import { test, expect } from "bun:test";
import { packResponsesHistory, HISTORY_HEADER, MAX_USER_TURNS, KEEP_USER_TURNS } from "../sites/xingchi/history.mjs";
import { _internal } from "../index.mjs";

function userInput(n) {
  const input = [];
  for (let i = 0; i < n; i++) {
    input.push({ role: "user", content: [{ type: "input_text", text: `user ${i}` }] });
    input.push({ role: "assistant", content: [{ type: "output_text", text: `reply ${i}` }] });
  }
  return input;
}
test("固定值：100/95", () => { expect(MAX_USER_TURNS).toBe(100); expect(KEEP_USER_TURNS).toBe(95); });
test("100 条 user 不打包", () => {
  const input = userInput(100);
  expect(packResponsesHistory(input)).toBe(input);
});
test("101 条 user：保留最近 95 条原生，更早的打包成一条", () => {
  const input = userInput(101);
  const out = packResponsesHistory(input);
  expect(out[0].role).toBe("user");
  expect(out[0].content[0].text).toBe(HISTORY_HEADER);
  const archived = JSON.parse(out[0].content[1].text);
  expect(Array.isArray(archived)).toBe(true);
  // 最近 95 条 user 原生保留：out 除去打包消息后，user 数应为 95
  const nativeUsers = out.slice(1).filter((x) => x.role === "user");
  expect(nativeUsers.length).toBe(95);
  expect(nativeUsers[0].content[0].text).toBe("user 6");
  expect(nativeUsers.at(-1).content[0].text).toBe("user 100");
  // 归档里是原文，不是摘要
  expect(JSON.stringify(archived)).toContain("user 0");
  expect(JSON.stringify(archived)).toContain("reply 5");
});
test("再次打包不嵌套", () => {
  const once = packResponsesHistory(userInput(101));
  // 在已打包的基础上再加 10 轮，重新打包应仍只有一层归档容器
  const more = [...once];
  for (let i = 101; i < 111; i++) { more.push({ role: "user", content: [{ type: "input_text", text: `user ${i}` }] }); }
  const twice = packResponsesHistory(more);
  expect(twice[0].content[0].text).toBe(HISTORY_HEADER);
  const archived = JSON.parse(twice[0].content[1].text);
  expect(JSON.stringify(archived)).toContain("user 0");
  expect(JSON.stringify(archived)).not.toContain(HISTORY_HEADER);
});
test("normalizeResponsesBody：删 previous_response_id、store:false、system 提升", () => {
  const out = JSON.parse(_internal.normalizeResponsesBody(JSON.stringify({
    model: "gpt-6.1-sol", previous_response_id: "resp_1", store: true,
    input: [
      { role: "system", content: [{ type: "input_text", text: "sys" }] },
      { role: "user", content: [{ type: "input_text", text: "hi" }] },
    ],
  })));
  expect(out.previous_response_id).toBeUndefined();
  expect(out.store).toBe(false);
  expect(out.instructions).toBe("sys");
  expect(out.input).toEqual([{ role: "user", content: [{ type: "input_text", text: "hi" }] }]);
});
test("normalizeResponsesBody：只有 system 时降级为 user", () => {
  const out = JSON.parse(_internal.normalizeResponsesBody(JSON.stringify({ model: "gpt-6.1-sol", input: [{ role: "system", content: "only" }] })));
  expect(out.input).toEqual([{ role: "user", content: [{ type: "input_text", text: "only" }] }]);
});
test("normalizeResponsesBody：GPT max 落到 xhigh，Claude 保留 max", () => {
  const gpt = JSON.parse(_internal.normalizeResponsesBody(JSON.stringify({ model: "gpt-6.1-sol", input: "hi", reasoning: { effort: "max" } })));
  expect(gpt.reasoning.effort).toBe("xhigh"); expect(gpt.reasoning.summary).toBe("auto");
  const claude = JSON.parse(_internal.normalizeResponsesBody(JSON.stringify({ model: "claude-opus-5", input: "hi", reasoning: { effort: "max" } })));
  expect(claude.reasoning.effort).toBe("max");
});
test("historyPacking=false 时不打包", () => {
  const out = JSON.parse(_internal.normalizeResponsesBody(JSON.stringify({ model: "gpt-6.1-sol", input: userInput(101) }), { historyPacking: false }));
  expect(out.input.length).toBe(202);
});
