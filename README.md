# magpie-plugin-xin-om

星驰 Xingchi + OmniAI 合并 Magpie provider 插件：**一个包，同时支持两个站点，共用同一套核心代码**。

- 星驰：`api.xingchiapi.com` / `xingchiapi.com`，OpenAI Responses 兼容网关
- OmniAI：`sub.omniai.cc`，基于 Sub2API 的 AI 网关

## 安装

```sh
magpie plugin add github:dsvab/magpie-plugin-xin-om
magpie plugin login xingchi
magpie plugin login omniai
magpie provider test xingchi
magpie provider test omniai
magpie quota
```

也可以本地加载：

```sh
magpie plugin add ./magpie-plugin-xin-om
```

模型以 `xingchi/gpt-6.1-sol`、`omniai/gpt-6.1-sol` 这样的 id 出现。两个 provider 的 id 分别是 `xingchi` 和 `omniai`，与旧插件完全一致。每个 provider 各有自己的图标（`auth.icon`），不会再共用同一个图标。

## 架构：共享核心 + 站点适配器

```
index.mjs                  只导出 XingchiPlugin / OmniAIPlugin + _internal（测试用对象）
core/                      共用核心，不含任何 if (site === ...) 分支
  http.mjs                 fetch + 超时 + Sub2API unwrap({code,message,data})，成功 = HTTP 2xx 且 code===0
  panel.mjs                面板 JWT 刷新、写回（重试 3 次）、JWT exp 预判、401 重试一次
  keys.mjs                 key 选取/创建，必须绑定分组；分页读全才建/改；写操作串行
  models.mjs               /v1/models 实时同步；模型条目按宿主内部形状构造
  checkin.mjs              签到映射 inactive / done / claimed / failed，重复领取按 done
  usage.mjs                余额/额度/签到窗口 -> 账号卡片
  errors.mjs               统一中文错误；日志里不出现密码、令牌、API key
  probe.mjs                工具能力探测：强制 tool_choice，缓存 6 小时，并发 ≤4
  ua.mjs                   UA 白名单
  history.mjs              固定 100/95 历史封装
  responses.mjs            Responses 改写 + Claude 身份补句
  plugin.mjs               createPlugin(input, options, adapter)：钩子分发
sites/xingchi/             星驰适配器：登录、签到、分组、Responses 改写、UA、历史封装
sites/omniai/              OmniAI 适配器：登录、签到、分组、Responses 改写、UA、历史封装（与星驰一样）
```

宿主规则（Magpie 官方文档）：一个插件可以导出多个函数来返回多个 provider，每个的钩子互相独立；入口文件不得导出辅助函数，只能导出插件函数和 `_internal` 对象。本包正是这样做的。

## 登录方式对比

|  | 星驰 xingchi | OmniAI omniai |
|---|---|---|
| 浏览器登录 | ✅ 推荐。独立 Chrome/Edge 窗口，CDP 读 `localStorage.auth_token / refresh_token`，可自动签到 | —（不需要，见下） |
| 邮箱密码 | ❌ 面板被 Cloudflare Turnstile 守着，程序化登录会被拒 | ✅ 直接调 `POST /api/v1/auth/login` 换 JWT，可自动签到 |
| API key | ✅ `sk-…`，无签到 | ✅ `sk-…`，无余额显示 |
| 网页令牌 | ✅ 浏览器里复制 `auth_token`（+ `refresh_token` 可选），可自动签到 | — |

### 星驰浏览器登录

选「Xingchi 浏览器登录」后，插件起一个独立的 Chrome / Edge 窗口并打开 `https://xingchiapi.com/login`。你在窗口里正常登录，登录完插件自动接手，不用复制任何东西。每次登录都用全新的临时 profile，存放在 `~/.config/magpie/xingchi-browser/login-*`（Windows 为 `%LOCALAPPDATA%\magpie\xingchi-browser`），窗口关闭后尝试删除本次 profile。

环境变量：`XINGCHI_BROWSER`（指定浏览器可执行文件）、`XINGCHI_PROFILE`（指定临时 profile 的父目录）。

### 星驰网页令牌

先在浏览器登录 `https://xingchiapi.com/dashboard`，在控制台执行：

```js
copy(JSON.stringify({
  access_token: localStorage.getItem("auth_token"),
  refresh_token: localStorage.getItem("refresh_token"),
}))
```

把复制到的 JSON 整块粘进「网页 access_token」一栏即可；API key 一栏可留空，插件会用会话去面板的 `/api/v1/keys` 里自动挑一把现成的，没有就建一把。

### 为什么签到不能只靠 API key（星驰）

签到接口在面板的 `/api/v1/user/checkin` 下，鉴权走网页登录的 JWT，不是 API key（拿 API key 去调会被判 `INVALID_TOKEN`）。

### API key 必须绑定分组（两站一样）

面板里的 API key 必须挂在一个分组上，否则网关直接回 403。插件会：先挑已绑定分组的 key；没有就从 `/api/v1/groups/available` 取一个可用分组；只有插件自己建的 `magpie` 名孤儿 key 时给它补分组；都没有就新建一把并带上 `group_id`。登录时还会为每个分组各配一把 key（现成的优先，没有就新建 `magpie-g<分组id>`）；OmniAI 单 key 兜底（没有分组信息时）新建的名字是 `magpie-1`，其余规则与星驰一致。

## 签到原理

Magpie 每个北京日为每个已登录账号调一次 `auth.checkin`，结果显示在账号用量卡片上。

|  | 星驰 | OmniAI |
|---|---|---|
| 接口 | `GET /api/v1/user/checkin` 查状态，`POST /api/v1/user/checkin` 领取 | `GET /api/checkin/status` 查状态，`POST /api/checkin` 领取（**不在 `/api/v1` 下**） |
| 鉴权 | 面板 JWT | 面板 `access_token`（存 `metadata.accessToken`） |
| 已签 | `claimed_today: true` → `done` | `checked_in: true` 或 `can_checkin: false` → `done` |
| 重复领取 | `CHECKIN_ALREADY_CLAIMED` → `done` | 文案含 `已签 / already` → `done` |
| 未开启 | `enabled: false` → `inactive` | `enabled: false` → `inactive` |
| 会话过期 | 用 `refresh_token` 换新再试一次，换不到 → `failed` | 先按 JWT `exp` 预判续期，401 → `failed` |

OmniAI 的签到规则（站方）：首日 $288，连续每天多 $10，漏签重置，每月 1 日重置。星驰的签到金额由面板返回，不写死。

## 选项说明（按站点分组，不会互相覆盖）

```sh
magpie plugin options magpie-plugin-xin-om '{"xingchi":{"userAgent":"claude"},"omniai":{"baseUrl":"https://sub.omniai.cc"}}'
```

| 选项 | 默认值 | 说明 |
|---|---|---|
| `xingchi.historyPacking` | `true` | 历史封装开关。关掉后超轮次时按提示新建会话 |
| `xingchi.codexAutoHandoff` | `false` | Codex 自动续接（见下） |
| `xingchi.codexAutoOpen` | `true` | 续接完成后在 Codex 桌面端打开新会话，仅自动续接开启时作用 |
| `xingchi.userAgent` | （默认保留上游自带 UA） | 预设名 `opencode / claude / cline / cursor / omp / pi / kilo / roo`，或完整 UA 字符串 |
| `xingchi.baseUrl` | `https://api.xingchiapi.com/v1` | 星驰网关地址 |
| `omniai.historyPacking` | `true` | 历史封装开关，与星驰一样 |
| `omniai.userAgent` | （默认保留上游自带 UA） | 预设名与星驰一样，或完整 UA 字符串 |
| `omniai.baseUrl` | `https://sub.omniai.cc` | OmniAI 站点地址，自建 Sub2API 时改成自己的域名 |

## 两站共有的行为（星驰、OmniAI 一样）

### 历史封装：固定 100/95（两站、两种体都一样）

轮次上限是**固定 100/95，不是动态学的**：user 消息超过 **100** 条就触发，保留最近 **95** 条 user 消息的原生结构，更早的历史打包成**一条** user 消息，内容是原文 JSON 数组（带说明头），不是摘要，角色与字段原样保留。再次超限时先展开旧封装再打包，不会层层嵌套。`historyPacking=false` 可关闭（按站点分：`xingchi.historyPacking` / `omniai.historyPacking`）。

这条规则同时适用于两种请求体，两站都一样：

- **Responses 体**（`input` 字段）：归档消息是 content 数组里的两个 `input_text` 块（说明头 + JSON），图片/文件/音频附件会以 `archived_attachment` 编号形式附在后面。
- **Chat Completions 体**（`messages` 字段，OmniAI 主要走这个）：归档消息是 `{ role: "user", content: "说明头\n\nJSON" }`，同样是原文 JSON、不是摘要。开头的 system 消息不进归档、原样保留在最前面；工具调用和它的结果不拆散（调用在切点前、结果在切点后时，切点前移到该次调用起点）。

### Responses 协议改写

网关不支持 `previous_response_id` 与 `store` 链，`input` 里的 system / developer 角色会被丢弃。插件强制 `store:false`、删 `previous_response_id`，把 system/developer 提升为 `instructions`；只剩 system 时降级成一条 user 消息。GPT 的 `max/ultra` 推理档位落到 `xhigh` 并加 `summary:"auto"`，Claude 保留 `max`。

### Claude 身份补句（默认开启，两站一样）

星驰只放行系统提示里带 Claude Code 身份的 Claude 请求，OmniAI 同样默认开启补句：发往两站的 Claude 请求如果没有带，插件会在 `system` 或 `instructions` 最前面补上 `You are Claude Code, Anthropic's official CLI for Claude.`；真 Claude Code 自带这句，原样不动。**这是适配器为应对网关白名单的行为，可能违反站点的使用规则**，请自行评估。

### UA 处理

网关按 UA 第一段放行客户端。默认保留上游 agent 自带的 UA（在白名单内时），否则换成 `opencode/1.19.6`；被网关 403 `client_not_allowed` 拒绝时用默认 UA 重试一次。Claude 请求不走 UA 预设与重试。

### 多分组

面板按分组划分模型与倍率，一把 key 只属于一个分组。插件为每个分组各配一把 key（现成的优先，没有就新建 `magpie-g<分组id>`），模型 id **不加 `-g<分组id>` 后缀**，保持上游原名；分组路由记在账号 metadata 的 `modelGroups:{模型id:分组id}` 与 `groupKeys:{分组id:key}` 里，loader 按这个换 key。模型显示名带倍率，余额不足的分组标注「（余额不足）」。

### 工具能力探测

网关按模型分上游账号池，池子会变，所以插件登录后逐个实测：发一个带 `tools` 且 `tool_choice` 强制调用的小请求。2xx=支持，明确不支持=不支持，限流/5xx/模型不在池/网络错=没测出来（保留原值）。结果按（网关,key,模型）缓存 6 小时，并发 ≤4。Claude 模型不探测。

### Codex 自动续接（可选，仅星驰）

OmniAI 不做 Codex 自动续接：续接脚本是星驰 Responses 会话用的，与 OmniAI 无关，所以 `omniai` 没有 `codexAutoHandoff` / `codexAutoOpen` 这两个选项。

打开插件选项，把 `xingchi.codexAutoHandoff` 设为 `true`，并把 `examples/codex-handoff.hooks.json` 的 Stop 条目合并进 Codex 的 `hooks.json`（把脚本路径改成实际绝对路径）。固定上限 100 轮，达到 95 个 Codex 用户回合后，在回复结束时创建续接会话，沿用工作目录与 Magpie 模型路由，只读权限启动，标题为 `星驰续接 · YYYY-MM-DD HH:mm:ss`。每个旧会话最多尝试创建一次。

## 模型

登录后插件拉网关实时清单（`/v1/models`），只列当前账号池真能用的文本模型；图片模型（`gpt-image-*`）过滤掉。

- 星驰静态兜底：GPT-5.6/6/6.1 系 1050000/128000，`gpt-5.4-mini / 5.2` 400000/128000，`gpt-5.3-codex-spark` 128000/32000，`codex-auto-review` 128000/32768，Claude Opus 4.8/5/5.5 1000000/128000。
- OmniAI 兜底：`gpt-6.1-sol / gpt-6-astra / gpt-6.2-sol / gpt-6.2-astra`，固定 200000/32000（OmniAI 不返回 limits，这是插件的固定值）。

## 已知限制

1. 星驰：面板登录有 Turnstile，程序化登录不行，必须浏览器登录或手抄令牌；只用 API key 登录的账号无法自动签到、无法读专属额度。
2. 星驰：同一模型在不同分组可能走不同上游账号，工具能力会变，以实时探测为准。
3. OmniAI：开了 TOTP 两步验证的账号不支持邮箱密码自动登录，改用 API key。
4. OmniAI：模型广场已关闭，模型清单走网关 `/v1/models`。
5. OmniAI：直接贴 API key 登录时没有余额显示，也没有签到窗口（余额、签到都要走面板 JWT，邮箱密码登录才有）。
6. 两个站点的账号、缓存、profile 目录互相隔离，缓存文件名前缀分别为 `xingchi-` / `omniai-`（如 `xingchi-groups.json` / `omniai-groups.json`）。

## 从旧的两个插件迁移

**provider id 保持 `xingchi` 与 `omniai` 不变，所以旧 `plugin-auth.json` 里的账号可以沿用。**

迁移步骤：

1. 先卸载旧的两个插件（`magpie-plugin-xingchi` 与 `magpie-plugin-omniai`）。
2. 再安装本合并包。
3. **不要让旧插件与合并包并存。** 两个插件抢同一个 provider id 时，后加载的胜出，账号会乱。
4. 装好后用 `magpie quota` / `magpie provider test xingchi` / `magpie provider test omniai` 核对账号与模型；如遇登录过期，重新登录一次即可。

两个 provider 各有自己的图标（`auth.icon`）。就地升级的话，图标要跑一次 `magpie plugin login <provider>` 才会刷新，不用真输账号密码。

## 自行测试

```sh
bun test                                        # 离线：分发、隔离、签到映射、key 选取、模型构造、100/95 打包、UA、探测分类
XINGCHI_API_KEY=sk-… bun run scripts/smoke-xingchi.mjs   # 打真实星驰网关
OMNIAI_API_KEY=sk-… bun run scripts/smoke-omniai.mjs     # 打真实 OmniAI 网关
```

冒烟脚本的 key 一律经环境变量传入，不写进代码与日志。
