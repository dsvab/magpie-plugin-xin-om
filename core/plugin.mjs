// core/plugin.mjs — createPlugin(input, options, adapter)：钩子分发。
// 核心不知道站点名：所有站点差异由 adapter 声明，核心只做分发与兜底。
import { resolveUserAgent } from "./ua.mjs";

export function siteOptions(options, providerId) {
  const namespaced = options?.[providerId];
  if (namespaced && typeof namespaced === "object") return namespaced;
  // 兼容直接传平铺选项的调用（如测试 XingchiPlugin({}, {historyPacking:false})）。
  return options ?? {};
}

export function createPlugin(input, options, adapter) {
  const siteOpts = siteOptions(options, adapter.id);
  const baseUrl = String(siteOpts.baseUrl ?? adapter.baseUrl ?? "").replace(/\/+$/, "");
  const panelBase = String(
    siteOpts.panelBaseUrl ??
    (baseUrl.endsWith("/v1") ? baseUrl.slice(0, -3) : baseUrl),
  ).replace(/\/+$/, "");
  const apiBase = baseUrl.endsWith("/v1") ? baseUrl : `${baseUrl}/v1`;
  const ctx = {
    input,
    siteOptions: siteOpts,
    magpieDir: String(input?.directory ?? input?.worktree ?? "").trim(),
    baseUrl,
    panelBase,
    apiBase,
    userAgent: resolveUserAgent(siteOpts.userAgent),
    historyPacking: siteOpts.historyPacking !== false,
    // 自动签到开关：默认 true（Magpie 每天调一次 auth.checkin）；设 false
    // 时两站 adapter 的 checkin 都直接返回 inactive，不发任何请求。
    checkinEnabled: siteOpts.checkinEnabled !== false,
    codexAutoHandoff: siteOpts.codexAutoHandoff === true,
    codexAutoOpen: siteOpts.codexAutoOpen !== false,
    groupRoutes: new Map(),
    groupCache: null,
  };

  return {
    config: async (cfg) => {
      cfg.provider ??= {};
      cfg.provider[adapter.id] ??= adapter.declareProvider(ctx);
    },
    auth: {
      provider: adapter.id,
      // Per-provider icon wins over package.json magpie.icon (Magpie docs:
      // auth.icon / auth.maxConcurrency on the auth hook win over package.json).
      ...(adapter.icon ? { icon: adapter.icon } : {}),
      methods: adapter.loginMethods(ctx),
      refreshLead: adapter.refreshLead ?? 5 * 60 * 1000,
      async loader(getAuth) {
        if (typeof adapter.loader === "function") return adapter.loader(ctx, getAuth);
        return {};
      },
      async usage(getAuth) {
        if (typeof adapter.usage === "function") return adapter.usage(ctx, getAuth);
        return { windows: [] };
      },
      async refresh(auth) {
        if (typeof adapter.refresh === "function") return adapter.refresh(ctx, auth);
        return {};
      },
      async checkin(getAuth) {
        if (typeof adapter.checkin === "function") return adapter.checkin(ctx, getAuth);
        return { outcome: "failed", message: "该站点不支持每日签到" };
      },
    },
    provider: {
      id: adapter.id,
      async models(provider, { auth } = {}) {
        if (typeof adapter.listModels === "function") return adapter.listModels(ctx, provider, auth);
        return provider.models;
      },
    },
  };
}
