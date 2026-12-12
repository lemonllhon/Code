# LCode 第一、二批插件吸收记录

## 来源与交付边界

Magpie 审阅区间 `b3e630da3..92ea86ed8`，plugins 审阅区间 `e4dce39f..b54c504c`。本轮以上游插件候选分析 `20dc2d4e` 的两批清单为范围，实施基于 LCode `f8f8bb23`。Magpie 作为宿主行为参照。新增独立搜索插件、新供应商、账单和标题模板延续到后续轮次。原始源码与选择性移入模块的实际采用点见 [vendor manifest](../packages/provider-node/src/provider-auth/vendor/manifest.json)。

## 实施与验收入口

| 渠道                      | 基线与采用方式                                                | 归属与验收                                                                                                                                           |
| ------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| ZCode、WorkBuddy          | 保留 `0.1.71`、`0.2.38`，按行为适配                           | ZCode 当前 key 的拒绝与恢复，WorkBuddy 视觉目录、模型撤权及冷启动后的账号、企业、会话隔离。[领域契约](provider-adapter-1211-zcode-trae-workbuddy.md) |
| Trae                      | `0.2.61` → `0.2.66`，保留本地计划过滤与 Worker 续期约束       | Builder 目录、禁用与暂空、企业 token 用量、工具参数分片。[领域契约](provider-adapter-1211-zcode-trae-workbuddy.md)                                   |
| Cursor                    | `0.2.62` → `0.2.82`                                           | 账号目录决定 Auto 档位，Host 的一次派发与会话归属约束 Run；图片归位、搜索计数与来源。[领域契约](oauth-cursor-agy-2026-12-11.md)                      |
| Antigravity CLI           | 保留 `0.1.95`，移入适用行为                                   | 额度按安装版本读取，ACP 长工具名往返、压缩历史续接和有能力条件的 Gemini PDF。[领域契约](oauth-cursor-agy-2026-12-11.md)                              |
| Qoder                     | 保留 `0.2.71`，适配全球、国内个人、国内团队                   | 结构化正文、日限额、额外积分、厂商确认的实际扣分与单次派发。[领域契约](qoder-minimax-kiro-account-usage-2026-12-11.md)                               |
| MiniMax、Kiro             | `0.2.11` → `0.2.20`、`0.1.49` → `0.1.55`                      | 套餐、赠额与签到原因；Kiro 共享池、未知余额与图片工具结果。[领域契约](qoder-minimax-kiro-account-usage-2026-12-11.md)                                |
| Devin、Grok、MiMo         | `0.1.50` → `0.1.53`、`0.2.13` → `0.2.16`、`0.1.11` → `0.1.13` | Connect 缺尾帧无法成功结束，工具重放保留调用 ID，5xx 或截断账号响应保留登录。[领域契约](oauth-plugin-replay-and-refresh-2026-12-11.md)               |
| Cline、Factory            | Cline `0.1.16` → `0.1.18`，Factory 保留 `0.1.49`              | 真实 Worker 续期中取消和换号，原 Host 凭据代次负责提交。[领域契约](oauth-plugin-replay-and-refresh-2026-12-11.md)                                    |
| CommandCode、Factory、Zed | 前两者固定新版单模块，Zed `0.1.20` → `0.1.21`                 | Gemini 请求仅在出站副本处理必填引用环，保留无关字段和调用者原始 schema。[领域契约](oauth-plugin-replay-and-refresh-2026-12-11.md)                    |
| Zen Free                  | 保留 `0.1.31` 驱动，单独固定 `0.1.33` 模型目录                | 离线排除退役模型，重复声明工具名在发送前报错。[领域契约](oauth-plugin-replay-and-refresh-2026-12-11.md)                                              |

## 验证环境

真实 Worker 指 LCode 打包的 Worker 进程请求本机 HTTP 或 CLI 夹具。浏览器 E2E 使用 Windows 已安装的 Chrome，通过同一前端覆盖中英文、宽屏和窄屏。此次未使用真实供应商账号、未执行实际扣费、未在 macOS 或 Linux 实机验收。

## 验收结果与保留项

- 最新生产 Worker 为 3,132,691 字节。插件目录共 842 项，841 项通过，1 项 POSIX launcher 在 Windows 跳过。按渠道拆分测试文件后，对应 14 项复跑通过。Host、额度恢复、SDK、SQLite 和搜索相关组合 157 项通过。计数包含交叉场景，未按独立功能相加。
- 浏览器组合 11 项通过，覆盖授权页及远端模型的中英文、宽窄屏发送。最终远端 CJS Server 构建通过，路由、握手与恢复组合 39 项通过。根 typecheck、lint、变更架构检查均通过。全仓 `fmt:check` 报 33 个格式问题，全部在此次提交之外。许可证检查通过，清单保留已有 18 项材料缺口。
- Trae 已吸收账号目录中实际返回的 Builder、席位与模型能力。上游 `8a6241b7` 另以 3.4.x IDE 身份查询专属目录；该身份限定目录未纳入 LCode。ZCode Start Plan 既有正文、工具配对和拒绝保留走 Worker 回归；上游 `c648f641` 的官方客户端环境与身份模拟未采用。两项若有面向第三方客户端的接口，可按原账号与认证契约单独验收。
- ZCode 收到普通项目 403 即停止，短期令牌仍须由同一账号在同一项目上单独获批；缺少可区分的错误信息时保留拒绝。Cursor 搜索支持请求预算与来源，指定域名过滤时返回不支持。
