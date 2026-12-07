// magpie-plugin-xin-om — 星驰 + OmniAI 合并插件。
// 一个包、两个 provider：导出两个插件函数，各自的钩子互相独立。
// 入口只做导出与分发，不放业务逻辑；辅助函数一律不从入口导出，
// 测试要用的东西放在 _internal 对象里（Magpie 会把入口导出的每个函数都当插件调用）。
import { createPlugin } from "./core/plugin.mjs";
import { xingchiAdapter, _xingchiInternal } from "./sites/xingchi/adapter.mjs";
import { omniaiAdapter, _omniaiInternal } from "./sites/omniai/adapter.mjs";
import { normalizeResponsesBody as xingchiNormalize } from "./sites/xingchi/adapter.mjs";
import { packResponsesHistory, packChatMessages } from "./sites/xingchi/history.mjs";
import { unwrap, isSuccess, extractList } from "./core/http.mjs";
import { classifyCheckin, runCheckin } from "./core/checkin.mjs";
import { modelEntry, resolveModelLimits, parseModelLimits, withFallback } from "./core/models.mjs";
import { uaToken, pickUserAgent, resolveUserAgent, DEFAULT_UA } from "./core/ua.mjs";
import { probeToolSupport, cachedProbe, rememberProbe, mapWithLimit } from "./core/probe.mjs";
import { redactSecrets } from "./core/errors.mjs";

export const XingchiPlugin = async (input, options) => createPlugin(input, options, xingchiAdapter);
export const OmniAIPlugin = async (input, options) => createPlugin(input, options, omniaiAdapter);

export const _internal = {
  XingchiPlugin,
  OmniAIPlugin,
  xingchi: _xingchiInternal,
  omniai: _omniaiInternal,
  normalizeResponsesBody: xingchiNormalize,
  packResponsesHistory,
  packChatMessages,
  unwrap, isSuccess, extractList,
  classifyCheckin, runCheckin,
  modelEntry, resolveModelLimits, parseModelLimits, withFallback,
  uaToken, pickUserAgent, resolveUserAgent, DEFAULT_UA,
  probeToolSupport, cachedProbe, rememberProbe, mapWithLimit,
  redactSecrets,
};
