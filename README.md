# magpie-plugin-xin-om

一个包，两个 Magpie provider：星驰（`api.xingchiapi.com`）和 OmniAI（`sub.omniai.cc`），共用一套核心，各自一个适配器。

由这两个 MIT 项目合并而来，版权见 `LICENSE`：

- https://github.com/2228293026/magpie-plugin-xingchi
- https://github.com/KerwinZheung/magpie-plugin-omniai

## 安装

```sh
magpie plugin add github:dsvab/magpie-plugin-xin-om
magpie plugin login xingchi
magpie plugin login omniai
```

provider id 是 `xingchi` 和 `omniai`，模型显示为 `xingchi/<模型>`、`omniai/<模型>`。本地加载也行：`magpie plugin add ./magpie-plugin-xin-om`。

## 登录

| | 星驰 xingchi | OmniAI omniai |
|---|---|---|
| 浏览器登录 | 推荐。独立 Chrome/Edge 窗口，登录后自动接手，可自动签到 | 没有 |
| 邮箱密码 | 没有。面板有 Turnstile，程序化登录会被拒 | 有。`POST /api/v1/auth/login`，可自动签到 |
| API key | 有，`sk-…`，不能自动签到 | 有，`sk-…`，不显示余额 |
| 网页令牌 | 有。浏览器里复制 `localStorage` 的 `auth_token`（`refresh_token` 可选），可自动签到 | 没有 |

OmniAI 开了两步验证（2FA）的账号不能用邮箱密码登录，改用 API key。

## 签到

Magpie 每天给每个已登录账号调一次签到，结果在账号卡片上看。

- 星驰：面板 JWT 调 `GET /api/v1/user/checkin` 查状态，`POST /api/v1/user/checkin` 领取。只用 API key 登录的账号签不了，因为签到要网页 JWT。
- OmniAI：调 `GET /api/checkin/status` 和 `POST /api/checkin`，注意这两个接口不在 `/api/v1` 下面。规则是首日 $288，连续每天多 $10，漏签重置，每月 1 日重置。

## 几个定下来的行为

- 历史封装固定 100/95：user 消息超过 100 条时，保留最近 95 条原样，更早的打包成一条 user 消息，内容是原文 JSON，不是摘要。`xingchi.historyPacking=false` 可以关掉。
- 模型 id 不加 `-g` 后缀，保持上游原名。分组路由记在账号 metadata 里，插件按分组换 key。
- OmniAI 选 key 时复用任意一把能用的 key，每把都用 `/v1/models` 真探一遍，`403 GROUP_DELETED` 的扔掉，都没有才新建 `magpie-1`。
- 星驰的 Claude 请求默认会在前面补一句 `You are Claude Code, Anthropic's official CLI for Claude.`，因为网关只放行带这句的 Claude 请求。这可能违反星驰的使用规则，自己评估。

## 选项

按站点分组，不会互相覆盖：

| 选项 | 默认值 |
|---|---|
| `xingchi.historyPacking` | `true` |
| `xingchi.userAgent` | 保留上游自带 UA |
| `xingchi.baseUrl` | `https://api.xingchiapi.com/v1` |
| `omniai.baseUrl` | `https://sub.omniai.cc`，自建 Sub2API 时改成自己的域名 |

## 迁移

provider id 还是 `xingchi` 和 `omniai`，旧 `plugin-auth.json` 里的账号可以直接沿用。先卸载旧的两个插件，再装这个合并包，不要让旧插件和合并包并存，同一个 provider id 抢起来账号会乱。

两个 provider 各有自己的图标（`auth.icon`）。就地升级的话，图标要跑一次 `magpie plugin login <provider>` 才会刷新，不用真输账号密码。

## 已知限制

- 星驰面板有 Turnstile，只能浏览器登录或手抄令牌；只用 API key 登录的账号不能自动签到。
- OmniAI 开了 2FA 的账号只能用 API key 登录；直接贴 API key 登录时没有余额显示。

## 测试

```sh
bun test
XINGCHI_API_KEY=sk-… bun run scripts/smoke-xingchi.mjs
OMNIAI_API_KEY=sk-… bun run scripts/smoke-omniai.mjs
```

`bun test` 是离线的。冒烟脚本的 key 一律走环境变量，不写进代码和日志。
