# 桌面跨版本直接升级

## 产品规则与边界

- 当前安装版本与通道最新版本之间不限制主版本、次版本或补丁数量；不要求安装中间版本。
  同架构、同安装格式的完整安装包是升级输入，不依赖任何历史 Release、旧安装器或 blockmap。
  Windows/Linux 显式禁用差分下载；macOS 继续下载并校验完整 DMG，按现有交接流程安装。
- 更新源继续固定为共享 `LCODE_UPDATE_SERVICE_ORIGIN`，按 stable/preview 和平台架构查询
  最新清单。不根据当前客户端版本拼中间版本，不回退旧更新服务，不绕过 size/SHA-512 校验。
  更新地址是长期兼容接口，后续服务迁移必须保留旧地址的兼容转发。
- `update-available` 只表示上一次检查的结果，不能阻止后续检查：后台轮询允许在 idle、
  update-available、update-downloaded 状态进入；手动检查在 update-available 状态重新读取清单。
  checking/downloading 继续互斥，下载中不替换正在下载的目标；下载完成后的显式安装交互不变。
- 版本比较使用完整 SemVer，保留 prerelease 顺序；例如 `4.0.0-preview.9` 可以替代
  `4.0.0-preview.1`，`4.0.0` 可以替代 preview。同版本及旧版本不能重复下载或降级。
- 原生签名、平台安装格式和架构边界保持现有约束。Mac/Windows/Linux 安装器仍需各自原生验收；
  下载测试不代表实际覆盖安装已完成。

## 所有者、接口与事件顺序

- Main `autoUpdater.ts` 继续是检查 generation、通道、下载取消令牌与 ready 状态的唯一所有者。
  复用 `checkForUpdateMenuClick`、现有 IPC、`ManifestUpdateProvider` 和下载状态事件，不增加第二套状态。
- Worker 只返回通道最新清单及不可变资产 URL；安装包和 size/SHA-512 仍来自 GitHub Release。
  Renderer 只消费 Main 的状态，不能自行选择版本或安装包。此流程不改 Host/Agent 或手机恢复语义。
- 检查请求及其异步结果处理由现有 generation 互斥保护；通道切换沿用既有 stale-result 防护。
  重复返回同一清单幂等；已有 ready 版本相同时不重新下载，preview 比较不能抹去 prerelease。
- 旧域名返回 3.16.3 的问题属于既有旧服务的发布兼容边界。本仓库不能修改已安装旧客户端的地址，
  也不控制该旧服务；这批客户端仍需旧入口兼容转发，或手动安装本项目当前发行包后接入长期更新源。

```mermaid
sequenceDiagram
  participant UI as Renderer / 检查菜单
  participant Main as Main 更新状态机
  participant Feed as Worker 最新清单
  participant Release as 不可变完整安装包
  UI->>Main: 再次检查（已有旧 update-available 也允许）
  Main->>Main: 现有 generation / 通道准入
  Main->>Feed: 请求当前通道、平台、架构最新清单
  Feed-->>Main: 最新版本 + URL + size/SHA-512
  Main-->>UI: 最新 update-available
  UI->>Main: 下载
  Main->>Release: 直接下载最新完整包，无历史版本请求
  Release-->>Main: 完整字节流
  Main->>Main: 校验并进入 update-downloaded
  UI->>Main: 显式安装
  Main->>Main: 等待现有退出准备，再由平台安装器接管
```

## 验收

1. 从多个相隔较远的版本直接下载同一最新完整安装包。所有历史版本与 `.blockmap` 请求都不可用，
   仍能完成下载并校验摘要；同版本和更高版本不触发降级。
2. 已有中间版本 update-available 时，连续手动检查与下一次后台轮询都能发现更高的最新版本；
   checking/downloading 时不能并发启动新的检查。
3. preview.1 已 ready 后，preview.9 和正式版均能被识别为更新；相同版本不会重复下载。
4. 原生 Electron E2E：隔离用户数据和更新缓存，真实 Renderer 发起再次检查和下载 IPC；
   清单从中间版本推进到跨多个版本的最新版，只下载最新完整包，不执行真实安装器。
5. 既有安装包格式、摘要校验、取消、退出准备和 Worker 清单测试继续通过；执行根 typecheck、lint
   和 changed 架构检查。原生跨版本覆盖安装未执行时明确报告。

## 验证（2026-10-31）

- 三个新增回归先在原实现失败，分别复现手动检查固定返回中间版本、available 不轮询和
  preview ready 无法替代；修复后通过。
- Node 24.21.0 下，`node --test packages/desktop/scripts/direct-update.test.mjs packages/desktop/scripts/direct-update.e2e.test.mjs`
  共 9 项通过。Electron 用隔离的当前实现模拟起始版本 1.0.0、3.18.6、3.22.9，经过真实
  Renderer、Main、ManifestUpdateProvider 与 electron-updater 直接下载 8.12.3 的完整测试包；
  断言起始版本、最终版本、全部 HTTP 请求及最终文件字节，禁止历史包、blockmap 与 Range 请求。
- `pnpm test:renderer:ui` 10 项通过，包含新升级 E2E 与既有真实 preload/Renderer 回归。
  Main 边界、退出屏障、进度、平台安装格式、摘要校验、缓存清理、六平台发布清单组合检查
  41 项通过、1 项既有 Chromium helper 按平台跳过；发行安装包准入定向回归另 1 项通过。
- 根 `pnpm typecheck`、`pnpm lint`、改动文件格式检查通过（Lint 在其它并行修改的 plugin-store-toggle E2E 中有 1 条 warning）；changed 架构检查 baseline 0、
  新增违规 0。没有新增状态所有者、跨模块接口或依赖。
- 未发布安装包、未改动旧域名服务，也未执行真实历史安装包覆盖安装；Windows 测试包只用于下载，
  macOS/Linux 原生跨版本覆盖安装仍需平台实机验收。
- 本次受控范围净增 390 行，主要为 spec 与回归测试；桌面更新状态仍归 Main 所有，其它并行改动保留。
