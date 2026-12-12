# 2026-12-13 本地 OAuth 插件适配

## 任务与基线

L-GO `737378d5`，freshness 通过，保留并行 LSP 修改。工具链按 mise.toml 使用 Node 24.21.0 与 pnpm 10.34.6。范围为本地目录接入与用户提供的独立插件，不更新上游版本。两个相邻 main 检出干净，沿用[上轮审阅点](upstream-absorption-2026-12-11-provider-batches.md)，Magpie `92ea86ed8` 与 plugins `b54c504c` 均无新增本地提交，本轮未 fetch。内置包逐包 pin、兼容补丁和许可沿用 [manifest](../packages/provider-node/src/provider-auth/vendor/manifest.json)。

## 完整审阅与候选处置

| 候选              | 对照范围                                                             | 处置与依据                                                                                             |
| ----------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| P0 本地供应商目录 | Magpie internal/plugin 目录识别与 internal/gui/plugins.go            | 采用版本、独立安装和删除。LCode 原生授权生命周期承接，不安装市场包、运行安装脚本或引入 Magpie 运行时。 |
| P0 外部协议       | 用户提供的 magpie-codex-aeon 0.1.0，MIT，index、lib、server 和控制台 | 单独适配为外部 LCode 目录，仓库只提供通用接口。授权由 Host 持有，避免后台扫描其他应用账号。            |
| P1 产品界面       | OAuth 添加供应商及原有账号管理                                       | 导入与删除只开放给桌面本地，已有账号沿用请求桥、远端投影和清理。                                       |

## 实施边界、插件和补丁

[领域契约及事件顺序](oauth-local-plugins.md) 规定安装代次、取消和重载。无内置插件版本、依赖或 Worker 驱动清单变更。上一轮独立搜索、新供应商、账单和标题模板继续按原记录单独评估，本轮未引入。

## 验证和交付

- 初始回归因缺少 `oauthPluginPackage` 与 `createLocalOAuthDriver` 失败。补齐接口后，`node --import tsx --test` 的 `providerAccount*.test.ts`、本地插件与驱动回归共 542 项通过。另补跨窗口通知与无管理权限 Host 的回归，本地插件与驱动 4 项复跑通过。
- `pnpm test:remote-providers` 首次在 Windows 测试目录回收遇到 `ENOTEMPTY`，原命令复跑 45 项通过。`provider-accounts.test.mjs` 与 `provider-oauth-plugins.test.mjs` 使用独立 Chromium 跑通 13 项，覆盖导入、删除确认、授权、Host 切换、320px Web 与 API 保留。
- 外部目录 `node --test` 22 项通过。用真实插件快照、内存账号和模拟厂商响应走 Host 的模型目录、额度、请求票据、流式正文和删除，单次用户消息派发。目录主协议为 Responses，另外两种协议在插件和独立测试台验证。仅使用浏览器或设备码主动授权，测试台手动启动。未运行真实厂商登录或付费模型调用。
- `pnpm typecheck`、`pnpm lint`、变更文件格式及 `pnpm architecture:check --changed` 通过，既有与新增违规均为 0。并行 LSP 实施过程曾有类型错误，完成后复跑通过。隔离快照的桌面 `tsup` 构建通过。原生选择器使用模拟对话框，preload 运行于独立 Electron 沙箱，连同 `scripts/desktop-agent-sync.test.mjs` 共 14 项通过。未制作安装包。
- 本次变更涉及 shared、provider-node、services、desktop、client、ui 和 web。`node scripts/build-auth-plugin-worker.mjs` 在当前基线上无内容变化，`node scripts/licenses.mjs notices` 更新原生授权文件的校验记录，`node scripts/licenses.mjs check` 通过，保留 18 项已登记材料缺口。发布输入按 Git index 和 HEAD 核验，未推送或发布。
