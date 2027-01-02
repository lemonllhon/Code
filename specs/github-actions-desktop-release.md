# GitHub Actions 桌面全平台发布

## 产品规则

根命令 `pnpm lint` 和 `pnpm typecheck` 同时检查主工作区与嵌套 Agent CLI。CLI 包复用自身配置与 Turbo 依赖图，任何一侧失败都使根命令失败。发行验证各调用根命令一次，根类型检查须在依赖 CLI dist 的远控集成测试之前完成。

架构检查报告公开受管模块数和全部登记模块数。UI 产品代码检查服务实现导入，包括延迟导入。组件从公开的浏览器服务契约取得接口。Node 集成测试可用真实服务建立场景。模块体量与层级限制由架构策略中的迁移状态决定。工作树准备请求与执行范围属于底层类型，Host 与管理接口共享其定义，公开入口重导出已有类型名。

所有已登记的历史模块也执行生产源码 400 行门禁。迁移前已超限的文件在 `.architecture-legacy-file-limits.json` 中逐路径登记原有行数，旧路径不能继续增长，新路径适用统一上限。测试、夹具、声明文件和构建输出不进入历史生产源码基线。Git 备份、项目记忆、Computer Use 与模型选项映射分别登记归属。所有模块声明的公开入口必须存在。报告同时显示完整受管模块数与历史文件限额数。

Release job 在六平台及远程资产校验后，从实际 checkout 的 HEAD 读取完整提交号。草稿说明披露构建 tag、提交和 SHA256SUMS 资产；该清单记录此次上传的全部包和更新元数据的最终字节摘要。跨仓发布同时标明页面自带的 Source code 归档属于目标仓库。此步骤不向镜像写入源码、历史、内部仓库 URL 或凭据。

Windows EXE 和 macOS DMG 的 `.blockmap` 由 staging 从最终发布文件生成，与完整包和架构清单一并上传草稿。
Linux AppImage 使用文件内嵌的 blockmap，staging 从最终文件尾部读取 `blockMapSize`，包括自行生成的 arm64 清单。
保留对应版本的安装包与 blockmap，差量基线缺失时客户端仍能使用最新版的完整包。客户端规则见 [桌面跨版本直接升级](desktop-direct-update.md)。
标签发布同时在 `remote-assets` 作业中构建确定性自建远控网关包 `lcode-remote-relay-v<version>.tar.gz` 与 `lcode-remote-relay-manifest.json`（含 `SHA-256` 校验并纳入 `stage-release-artifacts.mjs --verify-collected` 与 `SHA256SUMS`），供自建 Docker 服务器经 `code.lemon.vin` 免 GitHub 边缘流式更新或由桌面端离线直推升级，规则见 [自建 Docker 远控网关与安全热更新](self-hosted-remote-relay.md)。

### 只读发布核对（2026-11-17）

`pnpm verify:release-state [--tag=vX.Y.Z] [--version=X.Y.Z]` 输出 JSON 阶段报告，复用现有版本及发布输入校验器。它固定 HEAD 对象读取提交版本和材料；指定 tag 时要求 annotated tag 且目标一致，结束前再检查 HEAD 没有变化。每个 Git 检查独立传 argv，失败后跳过依赖阶段，保留退出码。该入口不生成材料、修改版本、创建 tag 或执行网络发布。失败语义与验收见 [长会话后续执行可靠性](session-followup-reliability.md)。

### 补丁 LF 哈希归一化与确定性发版预检（2026-12-10）

- **补丁文本跨平台 LF 摘要一致性**：`scripts/generate-third-party-notices.mjs` 的 `collectWorkspacePatches` 是 `third-party/inventory.json` 中 `patches[].sha256` 的唯一生成所有者。对 `pnpm-workspace.yaml` `patchedDependencies` 声明的 `.patch` 补丁文件统一按 UTF-8 `CRLF -> LF` 归一化后计算 SHA-256，与 `.gitattributes`（`*.patch text eol=lf`）及 `inputs` 字段口径保持一致，避免 Windows `core.autocrlf=true` 历史工作树检出写入 CRLF 摘要。上游原始许可文件、`copied` 源码快照与 `THIRD-PARTY-NOTICES.md` 继续保持字节精确校验。
- **确定性发版准备入口 `pnpm release:prepare`**：`scripts/prepare-release.mjs` 作为本地发版前预检与确定性构建比对的单入口编排器，不新建第二套校验规则，全部复用 `check-workspace-freshness.mjs`、`third-party-notices.mjs`、`generate-third-party-notices.mjs`、`verify-release-inputs.mjs` 与 `build-mobile-web.mjs`：
  - `--version=X.Y.Z`：校验 semver 并更新根 `package.json` 版本号；当除 `package.json` 外的全部 `third-party/inventory.json` 输入与 `THIRD-PARTY-NOTICES.md` 均已通过 `readVerifiedNotices` 校验且未指定 `--full-notices` 时，仅增量同步 `inputs["package.json"]` 的 LF SHA-256，否则调用 `generateThirdPartyNotices` 全量刷新声明与库存。
  - `--files=...` / 默认发行文件集：对修改的发行文件执行 `oxfmt --check`（传 `--format` 时先运行 `oxfmt --write`）；传 `--stage` 时显式 `git add --` 指定发行文件（绝不触碰工作区无关未提交文件）并调用 `verifyReleaseInputs({ source: "index" })` 核验暂存树。
  - `--mobile-web`：在生产态（`LCODE_ENV=production`）下连续执行两次 `build:mobile-web`，对两次 `cfworker-remote/public` 全量文件逐一比对相对路径与 SHA-256（要求 `0` 差异、`0` 个 `.map` sourcemap 文件，并校验产物非空），随后执行 `cfworker-remote` 的 `typecheck` 与 `test`。
  - 输出结构化 JSON 报告，任一阶段失败即以非零退出码终止；该命令不自动创建 `git commit`、不打 tag、不执行远端 `git push`。
- **验收场景**：Windows CRLF `.patch` 工作树字节与 LF Git 对象字节在 `collectWorkspacePatches` 下生成完全一致的 `sha256`；`prepare-release.mjs` 在隔离 Git 夹具中完成版本递增、增量库存同步、无关脏文件保护、`--source=index` 暂存校验及异常阻断。

### 发布中途更换推送目标

用户更新当前推送目标时，Agent 在下一次推送前按最新指令核对目标仓库和原定发布对象。用户只指定新目标时，更新该项推送的远端，保留原定 ref。只有用户明确要求向多个位置发布时，才将旧目标与新目标列为并行目的地。按实际 push URL 核对远端别名。计划应反映更正后的目标，原始步骤及已发生的远端结果留在会话记录。远端拒绝或连接失败时报告其结果，转推其他目的地需要用户指令。

验收场景为标签待推送时用户更新目标。后续 Git 调用沿用该标签的完整 ref，目的地匹配最新指令。目标连接失败时仍保留该结果，发布历史准确记录已经发生的推送。

### 远端服务端部署夹具与能力契约同步（2026-12-04）

- Actions `47246081648`（job `144749744152`）在 `Remote workspace runtimes` 的 `pnpm test:remote-assets` 失败，44 项中 43 项通过。原因在于 `cb15f7ee` 向 `packages/server/src/remote/serverBundleDeployCheck.ts` 的 `REQUIRED_SERVER_BUNDLE_MARKERS` 新增了 `worktree/prepareExecution` 与 `projectExecutionSet`，而 `scripts/remote-runtime-download.test.mjs` 成功部署夹具里的假 `lcode-server.cjs` 仍是手写硬编码列表，缺少这两个标记；本地复跑已复现完全一致的报错。
- `packages/server/src/remote/serverBundleDeployCheck.ts` 导出 `REQUIRED_SERVER_BUNDLE_MARKERS` 作为服务端安装能力要求的唯一所有者。`scripts/remote-runtime-download.test.mjs` 通过既有 `serverRequire` 与 `@lcode/server/remote/serverBundleDeployCheck.js` 公开子路径读取该常量写入假 `lcode-server.cjs`，与假 Agent 复用 `PROJECT_NATIVE_AGENT_MARKERS` 保持同一模式，避免后续扩展服务端能力标记时再次与部署夹具漂移。
- 约束与边界：不放宽生产部署校验，不引入新的运行时状态或写入路径；`packages/server/src/remote/serverBundleDeployCheck.test.ts` 继续保留独立显式的缺失标记反例，确保从生产常量意外删减标记或部署旧包时仍会被拦截。
- 验收场景：原失败定向场景通过、完整 `pnpm test:remote-assets` 全部通过（含 `serverBundleDeployCheck.test.ts` 缺失 `worktree/prepareExecution` / `projectExecutionSet` 等反例）、根 `pnpm typecheck` / `pnpm lint` / `pnpm architecture:check --changed` 及改动文件格式检查通过；仅提交本修复相关文件，保留工作区其余并行改动，不改动既有 tag。

```mermaid
sequenceDiagram
  participant Fixture as 隔离部署夹具
  participant ServerContract as serverBundleDeployCheck
  participant AgentContract as remoteBundleCapabilityCheck
  participant Deploy as deployServer
  Fixture->>ServerContract: 读取 REQUIRED_SERVER_BUNDLE_MARKERS
  Fixture->>AgentContract: 读取 PROJECT_NATIVE_AGENT_MARKERS
  Fixture->>Fixture: 写入假 server/Agent 并打包计算 SHA
  Fixture->>Deploy: 从内置源安装完整远端资源
  Deploy->>ServerContract: 校验已安装 server bundle 标记
  Deploy->>AgentContract: 校验已安装 Agent 能力标记
  Deploy-->>Fixture: 校验通过并写入成功 marker
```

### macOS DMG 卸载占用恢复（2026-12-12）

`v6.2.7` 的 Intel 构建在 `dmgbuild` 卸载可写临时卷时收到 `Resource busy`。此时转换尚未完成，单独卸载成功不能替代重建。x64 和 arm64 使用同一 DMG 执行入口；不改 ZIP、应用签名、更新清单、其他平台或已发布标签。

```mermaid
sequenceDiagram
    participant B as electron-builder
    participant D as DMG 包装器
    participant H as macOS
    B->>D: 原设置、卷名和产物路径
    D->>H: 在独占的同盘临时目录中执行 dmgbuild
    opt 仅卸载报 Resource busy
        D->>H: 查询本次镜像、挂载点、占用进程
        D->>H: 复核归属，有限退避普通卸载
        D->>H: 原卷已释放后仅重建一次 DMG
    end
    D->>H: hdiutil verify 新产物
    D-->>B: 原子移交，继续 blockmap 与更新元数据
```

- 包装器只管理本次尝试的随机目录。仅对 `hdiutil info -plist` 中位于该目录的唯一镜像操作，按路径和设备复核；不按卷名或错误里的磁盘号卸载，不强制卸载、不杀进程。记录设备、挂载点和有限的进程名与 PID，不记录命令参数。已由工具卸载时仍须重建。
- 默认工具沿用 electron-builder 的宿主架构、校验和与镜像下载机制。保留自定义工具入口。每次 `dmgbuild` 自身的卸载退避结束后，若仍占用，清理最多尝试三次，间隔 1、2 秒；再次制盘前等待 5 秒。非占用错误、无法确认清理、再次制盘失败或校验失败均阻断交付，不能走外层下载重试。
- 验收覆盖直接成功、占用后恢复、已卸载、其他卷及设备复用、诊断受限、持续占用、非目标错误和校验失败。跨平台模拟不替代两种 macOS Runner 的真实制盘和更新产物验收。

### v7.1.9 远端部署锁租约与连接诊断（2027-01-02）

- 自 v7.1.8 至 `d557e00b1` 共两个修复提交。部署锁租约由客户端维持，取消时优先释放锁；元数据读取断连保留原错误，等锁竞争和过期回收会实时写入连接日志。
- 内置 OAuth Worker 连续两次重建均无差异，3128 项发行输入核验通过。远控资源测试首次有一项清单请求超时，单独复跑 51/51 通过。移动 Web 从本版源码构建，产物仓库基线为 `63327182c`。

### v7.1.8 渠道冷却与窄屏草稿布局（2027-01-02）

- 从 v7.1.6 跳号至 v7.1.8，包含 `580ca5332` 的 OAuth 与 API Key 渠道冷却及提前重置识别，以及 `47ab0691f` 的窄屏草稿布局与浏览器测试夹具修复。五套草稿测试在该源码基线上共 66 项通过。
- 内置 OAuth Worker 与库存已随源码更新，两次重建无差异；3128 项发行输入核验通过，保留 18 项已登记材料缺口。移动 Web 从本版标签源码构建，在 cfworker 提交 `9f53fd531` 上刷新。

### v7.1.6 工作树执行统一、外部工作树清理与断流恢复（2027-01-02）

- 桌面版本从 `7.1.5` 更新至 `7.1.6`，发行源码基线为 `b78f3250e`（自 v7.1.5 以来 6 个修复提交，108 文件变更，3225 插入/430 删除，本轮无独立前置修复）。`285dc60cb` 让新会话项目菜单按侧栏根级顺序展示全部可选项目，搜索返回全部匹配并可在滚动区选择，重开时清空搜索。`a56258086` 防止任务分支误切换并修复会话发送与工作树删除失败：准入项目上下文、工作树冷激活、Bash Git 结果策略、工作树 discard checkout 与聊天错误横幅同步修正。`c04432349` 与 `981f94c4f` 允许从 LCode 移除目录已缺失的外部工作树登记，并在确认原任务分支与目录后永久删除关联聊天，保留归属校验、占用检查与原有删除语义。`8ec69fccf` 统一执行方式为工作树，移除执行方式菜单内已有工作树分组，更新 `DraftWorkspaceExecutionControls`、i18n 与相关测试。`b78f3250e`（#58–#62）改进模型断流、工具回执与 SSH 部署中断的恢复处理：按断流分类规则识别 HTTP 500 包装的对端断连，最后一项回执未知且观察流为空时有界只读重挂一次，启动阶段选模型失败后允许一次冷启动，上传断线时保留主错误并清理本次资源，重连时保留远端目录互斥。同步更新 `specs/feedback-58-62-recovery.md`、`specs/local-multi-folder-projects.md`、`specs/provider-stream-disconnect-and-unsupported-model-classification.md`、`specs/session-execution-priority.md`、`specs/worktree-*.md` 等规格。
- 内置 OAuth Worker 本版随 `a56258086` 重建：连续两次重建均 `unchanged`，与 HEAD 产物及库存一致（内嵌构建产物 3281055 字节，`worker-source.ts` 文件 3322557 字节，git blob `530d6ace813f372ea54d4233fe187ce381613a25`，SHA-256 `b1dec41b7979bab5c1a5a1b5ea8767ea35d8a07cf7c0e2350e759b4b70aa78f7`），库存同步 40 处哈希引用。发行输入 3128 项，提交前以 `--source=index`、提交后以 `--source=HEAD` 核验，并用附注标签 `v7.1.6` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 产物仓库保留 `21069fea3`（v7.1.5 产物刷新提交），只在其上追加本版 `public/` 刷新提交。按完整三路顺序依次推送 `origin` `main`、`code` 的 `v7.1.6` 附注标签与 `cfworker-remote` `main`，推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致（`code` 与 `origin` 远端均无 `v7.1.6` 冲突，本轮只新增本版标签，不改动 `code` 分支或恢复历史标签）。
- 提交内验证：本轮定向回归中 CLI 测试 20/20、服务与共享测试 35/35、UI 测试 18/18 通过；独立 Chromium 浏览器 E2E 中 `composer-project-menu`、`cold-checkout-recovery`、`session-checkout-branch-isolation`、`session-configuration`、`worktree-external-detach` 与 `workset-branch-reuse`（复跑）通过，5 个工作流草稿套件（`draft-execution-set-selection`、`draft-git-location`、`worktree-draft-settings`、`worktree-existing-chat`、`worktree-ui`）在本机 headless-shell 环境出现 Vite 冷启动、连接超时与布局断言差异，未计入通过，需在标准 Playwright 环境复核。6 项常规发行门禁全部通过（`pnpm fmt:check` 7645 文件通过、`node scripts/licenses.mjs check` 1700 个实装包通过且 18 项已登记材料缺口不阻断、`pnpm verify:pre-push` 含 `--source=HEAD` 3128 输入、`desktop-agent-sync` 8/8、4 项静态门禁 0 新增、lint 0/0、架构检查 7/25 受管模块 / 414 历史限额 / 0 新增违规、`pnpm test:release` 268 项中 265 通过 / 3 跳过 / 0 失败、`pnpm test:remote-assets` 45/45、`pnpm typecheck` 24/24 全缓存命中）；新增 diff 公开内容扫描无凭据、内部地址或真实用户路径（仅含合成工作树路径）。

### v7.1.5 待办检查期间稳定工具目录与小型 MCP 预选回归（2027-01-01）

- 桌面版本从 `7.1.4` 更新至 `7.1.5`，发行源码基线为 `c34ae05c7`（自 v7.1.4 以来 2 个提交，12 文件变更，318 插入/20 删除，本轮无独立前置修复）。`d07fda35e` 补充小型 MCP 服务工具预选的生效时机与跨服务隔离测试，并更新 `specs/on-demand-capability-recall-plan.md`。`c34ae05c7`（#55、#56）修复待办检查期间 Antigravity CLI 客户端工具目录漂移：适配器在 `ModelCapabilityExposure` 中标明有状态工具目录，模型请求保留当前工具声明与任务提示前缀，待办检查步骤继续只允许 `TodoWrite`；下一次普通请求依据当时权限重新提示可用工具，不重播任何工作调用。测试覆盖连续三次检查、混合调用以及 `desktop-continuous` / `web-remote-replayable` 两条交付路径，同步更新 `specs/agent-execution-efficiency.md` 与 `specs/on-demand-capability-recall-plan.md`。
- 内置 OAuth Worker 本版无改动：连续两次重建均 `unchanged`，与 HEAD 产物及库存一致（内嵌构建产物 3280634 字节，`worker-source.ts` 文件 3322136 字节，git blob `b1a081e6923f113f1e3f007b34493e96e6a45d23`，SHA-256 `9e1f0be94d1ad538324416385ce97f4b44248627c25d1479f3af75b4eb75e08c`），无需另提生成物。发行输入 3128 项，提交前以 `--source=index`、提交后以 `--source=HEAD` 核验，并用附注标签 `v7.1.5` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 产物仓库保留 `d63956d58`（v7.1.4 产物刷新提交），只在其上追加本版 `public/` 刷新提交。按完整三路顺序依次推送 `origin` `main`、`code` 的 `v7.1.5` 附注标签与 `cfworker-remote` `main`，推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致（`code` 与 `origin` 远端均无 `v7.1.5` 冲突，本轮只新增本版标签，不改动 `code` 分支或恢复历史标签）。
- 提交内验证：本轮定向回归中工具目录稳定与 MCP 预选测试 37/37 通过；6 项常规发行门禁全部通过（`pnpm fmt:check` 7636 文件通过、`node scripts/licenses.mjs check` 1700 个实装包通过且 18 项已登记材料缺口不阻断、`pnpm verify:pre-push` 含 `--source=HEAD` 3128 输入、`desktop-agent-sync` 8/8、4 项静态门禁 0 新增、lint 0/0、架构检查 7/25 受管模块 / 414 历史限额 / 0 新增违规、`pnpm test:release` 268 项中 265 通过 / 3 跳过 / 0 失败、`pnpm test:remote-assets` 45/45、`pnpm typecheck` 24/24 通过）；新增 diff 公开内容扫描无凭据、内部地址或真实用户路径（仅含合成测试凭据标识）。

### v7.1.4 后台浏览器目标复核、Helper 1.0.13 与反馈回复通知（2027-01-01）

- 桌面版本从 `7.1.3` 更新至 `7.1.4`，发行源码基线为 `49329055b`（自 v7.1.3 以来 3 个提交，57 文件变更，3301 插入/782 删除，本轮无独立前置修复）。`d248a2e92` 复核后台浏览器目标并保留选中标签页：`browser-tabs.mjs` 与 `desktopAssistantBrowserTabs.ts` 维护选中标签页快照，目标窗口清单与预览在后台复核时保持既有标签选择；同步更新 CUA 插件文档、技能、自动路由与模式提交、测试及 `specs/computer-use-browser-window-inventory.md`、`specs/computer-use-context-guard.md`、`specs/computer-use-plugin-identity.md`、`specs/desktop-assistant-v2-fast-copilot.md`。`12551fe36` 将桌面构建的 Computer Use Helper 固定为 `1.0.13`，并同步发布导入、注册表测试与 `specs/cua-helper-decoupled-branch-and-multiplatform-release.md` 等规格。`49329055b` 为帮助菜单增加反馈快捷键与未读回复通知：拆分反馈 HTTP 映射与归一化、票据状态与本地存储，服务轮询同步未读回复与票据状态；帮助菜单显示未读绿点、回复提示并直达「我的反馈」，查看后清除提示，补充中英文文案及反馈中心 E2E。
- 产物仓库 `cfworker-remote` 同步包含反馈网关提交 `df3fae764`（同步 GitHub Issue 状态与维护者回复，新增网关测试），在其上刷新本版 `public/`；保留 `8d6f7d9e6`（v7.1.3 产物刷新提交）为基线。内置 OAuth Worker 本版无改动：连续两次重建均 `unchanged`，与 HEAD 产物及库存一致（内嵌构建产物 3280634 字节，`worker-source.ts` 文件 3322136 字节，git blob `b1a081e6923f113f1e3f007b34493e96e6a45d23`，SHA-256 `9e1f0be94d1ad538324416385ce97f4b44248627c25d1479f3af75b4eb75e08c`），无需另提生成物。发行输入 3128 项，提交前以 `--source=index`、提交后以 `--source=HEAD` 核验，并用附注标签 `v7.1.4` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 按完整三路顺序依次推送 `origin` `main`、`code` 的 `v7.1.4` 附注标签与 `cfworker-remote` `main`，推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致（`code` 与 `origin` 远端均无 `v7.1.4` 冲突，本轮只新增本版标签，不改动 `code` 分支或恢复历史标签）。
- 提交内验证：本轮定向回归中 CUA/反馈与发行测试 120 通过 / 4 跳过 / 0 失败、cfworker 测试 62/62、独立 Chromium 浏览器 E2E 22/22（帮助菜单与反馈中心，使用已安装的 `chromium_headless_shell-1255` 顺序执行）通过；6 项常规发行门禁全部通过（`pnpm fmt:check` 7636 文件通过、`node scripts/licenses.mjs check` 1700 个实装包通过且 18 项已登记材料缺口不阻断、`pnpm verify:pre-push` 含 `--source=HEAD` 3128 输入、`desktop-agent-sync` 8/8、4 项静态门禁 0 新增、lint 0/0、架构检查 7/25 受管模块 / 414 历史限额 / 0 新增违规、`pnpm test:release` 268 项中 265 通过 / 3 跳过 / 0 失败、`pnpm test:remote-assets` 45/45、`pnpm typecheck` 24/24 全缓存命中）；新增 diff 公开内容扫描无凭据、内部地址或真实用户路径（仅含公开 Issue 链接、既有规格中的令牌名称与合成测试值）。

### v7.1.3 空答同轮续写、桌面助手零工具轮伪工具拦截与无 Git 项目对话（2027-01-01）

- 桌面版本从 `7.1.2` 更新至 `7.1.3`，发行源码基线为 `b21889ed8`（自 v7.1.2 以来 3 个修复提交，78 文件变更，3421 插入/498 删除，本轮无独立前置修复）。`8689597b6` 在模型正常停止却未交付内容时，沿用当前轮次与已有工具结果仅追加一次续写；校验停止原因、拒答与工具证据，保留真实用量，连续空答时显示明确提示并允许在原会话继续。`87f83b150` 拦截桌面语音助手零工具轮的伪工具调用：按实际工具表隔离当轮提示，过滤流式与历史正文中的 DSML/XML 伪工具标记并至多要求重答一次，保留原权限、独立确认、否定句与只读窗口边界，同时过滤浮窗旧回复。`b21889ed8` 允许未安装 Git 的普通项目对话与文件编辑：源码检出探测在缺少 Git 元数据时仍可工作，不误判为需要分支保护或阻断编辑。同步更新 `specs/agent-execution-efficiency.md`、`specs/desktop-assistant-v2-fast-copilot.md`、`specs/runtime-reliability-2026-12-18.md` 与 `specs/session-checkout-branch-isolation.md`。
- 内置 OAuth Worker 本版无改动：连续两次重建均 `unchanged`，与 HEAD 产物及库存一致（内嵌构建产物 3280634 字节，`worker-source.ts` 文件 3322136 字节，git blob `b1a081e6923f113f1e3f007b34493e96e6a45d23`，SHA-256 `9e1f0be94d1ad538324416385ce97f4b44248627c25d1479f3af75b4eb75e08c`），无需另提生成物。发行输入 3128 项，提交前以 `--source=index`、提交后以 `--source=HEAD` 核验，并用附注标签 `v7.1.3` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 产物仓库保留 `5cc7a384d`（v7.1.2 产物刷新提交），只在其上追加本版 `public/` 刷新提交。按完整三路顺序依次推送 `origin` `main`、`code` 的 `v7.1.3` 附注标签与 `cfworker-remote` `main`，推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致（`code` 与 `origin` 远端均无 `v7.1.3` 冲突，本轮只新增本版标签，不改动 `code` 分支或恢复历史标签）。
- 提交内验证：本轮定向回归中 CLI/桌面测试 235/235、UI 测试 6/6、独立 Chromium 浏览器 E2E 1/1（空答续写后原会话继续并保留草稿，使用已安装的 `chromium_headless_shell-1255`）通过；6 项常规发行门禁全部通过（`pnpm fmt:check` 7627 文件通过、`node scripts/licenses.mjs check` 1700 个实装包通过且 18 项已登记材料缺口不阻断、`pnpm verify:pre-push` 含 `--source=HEAD` 3128 输入、`desktop-agent-sync` 8/8、4 项静态门禁 0 新增、lint 0/0、架构检查 7/25 受管模块 / 414 历史限额 / 0 新增违规、`pnpm test:release` 268 项中 265 通过 / 3 跳过 / 0 失败、`pnpm test:remote-assets` 45/45、`pnpm typecheck` 24/24 全缓存命中）；新增 diff 公开内容扫描无凭据、内部地址或真实用户路径（仅含合成测试值）。

### v7.1.2 SSH 代理与连接草稿、远控设备路由、折叠视口补齐与 FunASR 令牌鉴权（2027-01-01）

- 桌面版本从 `7.1.1` 更新至 `7.1.2`，发行源码基线为 `7202918e`（自 v7.1.1 以来 5 个修复提交，107 文件变更，6547 插入/1409 删除，本轮无独立前置修复）。`c42825060` 为桌面 SSH 增加 Cloudflare Access 代理（`cloudflareAccessSocket.ts` 与云朵隧道别名解析），暂停代理握手交接并保留 SOCKS5/HTTP CONNECT 首包与顺序，取消时回收握手连接；SSH 别名按 Host 匹配顺序与 Include 作用域解析，对 ProxyJump/非标准 ProxyCommand 仅提示未支持、不执行自定义命令，并同步重建内置 OAuth Worker 与库存。`3a589af03` 修复窄窗执行卡顶栏重叠：标题放不下时整段视觉隐藏、保留状态图标与右侧警告/时刻，次级元信息按容器宽度收起；新增有界视口历史补齐（单会话最多 3 页、窗口至多 760 行）与活跃窗口至少保留 4 个完整轮次、960 行硬上限，`keepWarm` 回收策略不变。`e3c91a6d9` 让 SSH 连接表单以单次流程持有草稿，目标/端口/账号变化时丢弃旧凭据，失败返回保留本次修改；SSHBackend 仅在明确退出码 0 时判定命令成功并保留输出与退出码，HOME 只缓存成功结果，文件/部署/WSL/Docker 探测校验退出状态。`cd8e37ae6` 隔离远控设备路由，按工作区身份合并并发历史记录，成功后再回收未被引用的凭据，同目录已有不同路由连接时不覆盖旧绑定。`7202918e7` 为自建 FunASR WSS 支持令牌鉴权，令牌与接收方/通道/存储分离，保存前校验并保持敏感值不回显；同步更新 `specs/ssh-settings-proxy-mode.md`、`specs/remote-device-management.md`、`specs/conversation-live-activity-and-folded-status.md` 与 `specs/voice-input.md`。
- 内置 OAuth Worker 本版随 `c42825060` 重建：连续两次重建均 `unchanged`（内嵌构建产物 3280634 字节，`worker-source.ts` 文件 3322136 字节，git blob `b1a081e6923f113f1e3f007b34493e96e6a45d23`，SHA-256 `9e1f0be94d1ad538324416385ce97f4b44248627c25d1479f3af75b4eb75e08c`），库存摘要一致；发行输入 3128 项，提交前以 `--source=index`、提交后以 `--source=HEAD` 核验，并用附注标签 `v7.1.2` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 产物仓库保留 `8232cbd81`（v7.1.1 产物刷新提交），只在其上追加本版 `public/` 刷新提交。按完整三路顺序依次推送 `origin` `main`、`code` 的 `v7.1.2` 附注标签与 `cfworker-remote` `main`，推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致（`code` 与 `origin` 远端均无 `v7.1.2` 冲突，本轮只新增本版标签，不改动 `code` 分支或恢复历史标签）。
- 提交内验证：本轮定向回归中非 UI 测试 95/95、UI 测试 70/70、独立 Chromium 浏览器 E2E 41/41（SSH 代理模式、连接草稿、远控设备、语音输入与折叠视口历史补齐，使用已安装的 `chromium_headless_shell-1255` 顺序执行）通过；6 项常规发行门禁全部通过（`pnpm fmt:check` 7624 文件通过、`node scripts/licenses.mjs check` 1700 个实装包通过且 18 项已登记材料缺口不阻断、`pnpm verify:pre-push` 含 `--source=HEAD` 3128 输入、`desktop-agent-sync` 8/8、4 项静态门禁 0 新增、lint 0/0、架构检查 7/25 受管模块 / 414 历史限额 / 0 新增违规、`pnpm test:release` 268 项中 265 通过 / 3 跳过 / 0 失败、`pnpm test:remote-assets` 45/45、`pnpm typecheck` 24/24 全缓存命中）；新增 diff 公开内容扫描无凭据、内部地址或真实用户路径（仅含合成测试凭据）。

### v7.1.1 Dive 桌面助手、电脑控制与会话恢复（2027-01-01）

- 自 v7.1.0 至 `cfa345970` 共 40 个提交。桌面构建接入 Dive 0.4.0 与 Helper 1.0.12；独立助手会话支持取消已被新命令取代的工作。冷恢复时显式处理检出分支变化，不自动重发草稿；从项目树运行本地 Windows 程序前要求确认。
- `c9060eee6` 单独修正四个文件的格式。内置 OAuth Worker 连续两次重建无变化；3128 项发行输入已核验，保留 18 项已登记材料缺口。移动 Web 按本版标签源码构建，以 `3c22cb8c2` 为产物仓库基线。

### v7.1.0 电脑控制目标复核与任务验证提醒（2026-12-30）

- 自 v7.0.8 至 `9718698f` 共 5 个提交。桌面构建接入 Helper 1.0.10；电脑控制在执行前复核目标，执行后验证结果，并在用户纠偏时封闭旧轮。Agent 对限定范围的变更按实际写入回执给出验证提醒。Lemon Codex 更新了模型路由过滤。
- 内置 OAuth Worker 连续两次重建无差异，3128 项发行输入通过核验。移动 Web 以本版标签对应的源码构建，产物仓库基线为 `a04763135`。

### v7.0.8 技能按需加载、工作流验收与电脑控制接管（2026-12-30）

- 自 v7.0.7 至源码基线 `b7c64bbd` 共 16 个提交。技能支持分类、按需搜索和按范围恢复默认模式；工作流交付与评审使用执行证据；任务卡支持停止单个子任务，Computer Use 接入 Helper 1.0.9。Rust 桌面助手相关内容为设计规划，不是本版可用功能。
- 内置 OAuth Worker 连续两次重建均无差异，3128 项发行输入核验通过，18 项已登记材料缺口保留。技能决策、原回合接管、停止子任务及工作流验收的专项测试共 58 项通过。
- 移动 Web 从本版附注标签对应的源码构建，在产物提交 `54c3f0b24` 上刷新；按路径和 SHA-256 比较两次构建，发布后分别核对主分支、标签对象和解引用提交、产物分支。

### v7.0.7 远端部署锁等待诊断与摘要后原回合只读恢复（2026-12-30）

- 桌面版本从 `7.0.6` 更新至 `7.0.7`，发行源码基线为 `74008cc9`（自 v7.0.6 以来 2 个修复提交，7 文件变更，70 插入/9 删除，本轮无独立前置修复）。`1c802a21`（#48）区分远端部署锁竞争与等待者超时：远端脚本观察到已有锁目录时只报告一次，不读取或公开持有者内容；客户端与远端超时均将 token 标为 `waiter=<ownerToken>` 并提示先检查正在进行的远端部署或上传，不延长等待期限、不改变锁归属；锁路径被普通文件占用时立即报路径冲突，不按过期锁移动或删除用户文件。同步更新 `specs/remote-deploy-lock-and-download-failure.md` 与 `packages/server/src/remote/remoteDeployLock.test.ts`。`74008cc9`（#49）修复内置 OAuth `aeon-client.mjs` 摘要后无完成事件直接 EOF、读取异常与流内原线程缺失的观察中断：`summaryInterrupted` 不再要求读失败，仅在已知原回合 ID 时走只读重挂；明确缺失才允许一次 Resume 原线程再 Attach，恢复后以 `skipReplayedSummary` 屏蔽重复摘要，不重发任何工具回执。同步更新 `specs/tool-acknowledgement-progress.md`、`packages/provider-node/bundled-oauth/lemon-codex/test/tool-turn-recovery.test.mjs` 及 `third-party/inventory.json` 中该来源文件的 2 处哈希（SHA-256 `609aa704426b06b0c753b11b73f7caf93b891e32de858132fa9495f645468eee`）。
- 内置 OAuth Worker 本版无改动：连续两次重建均 `unchanged`，与 HEAD 产物及库存一致（内嵌构建产物 3257500 字节，`worker-source.ts` 文件 3298901 字节，git blob `6334d1e628c63ea1b6b8c4324764b37cacb599aa`，SHA-256 `f805bce0e9ee687819e716721bcc22de1db3dc08f20f42f666b9a72742643d13`），无需另提生成物。发行输入 3128 项，提交前以 `--source=index`、提交后以 `--source=HEAD` 核验，并用附注标签 `v7.0.7` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 产物仓库保留 `c0ebf6f02`（v7.0.6 产物刷新提交），只在其上追加本版 `public/` 刷新提交。按完整三路顺序依次推送 `origin` `main`、`code` 的 `v7.0.7` 附注标签与 `cfworker-remote` `main`，推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致（`code` 与 `origin` 远端均无 `v7.0.7` 冲突，本轮只新增本版标签，不改动 `code` 分支或恢复历史标签）。
- 提交内验证：本轮定向回归中 `remoteDeployLock.test.ts` 5/5、`tool-turn-recovery.test.mjs` 33/33 通过；6 项常规发行门禁全部通过（`pnpm fmt:check` 7355 文件通过、`node scripts/licenses.mjs check` 1700 个实装包通过且 18 项已登记材料缺口不阻断、`pnpm verify:pre-push` 含 `--source=HEAD` 3128 输入、`desktop-agent-sync` 8/8、4 项静态门禁 0 新增、lint 0/0、架构检查 7/25 受管模块 / 414 历史限额 / 0 新增违规、`pnpm test:release` 267 项中 264 通过 / 3 跳过 / 0 失败、`pnpm test:remote-assets` 45/45、`pnpm typecheck` 24/24 全缓存命中）；新增 diff 公开内容扫描无凭据、内部地址或真实用户路径。

### v7.0.6 Computer Use Helper 1.0.8 桌面桥接、可中断输入与分项诊断（2026-12-29）

- 桌面版本从 `7.0.5` 更新至 `7.0.6`，发行源码基线为 `ce2cd143`（自 v7.0.5 以来 2 个提交，61 文件变更，2622 插入/453 删除，本轮无独立前置修复）。`ecddc357` 补齐本地桌面 Computer Use 能力：新增 `specs/computer-use-desktop-bridge.md`、`specs/computer-use-diagnostics.md`、`specs/computer-use-interrupt.md`， Broker v1 的 `broker_info` 协商 `helperVersion` 与 `features`（仅声明 `inputProbe`/`interrupt` 才启用探测与超预算按键），每条连接单请求与绝对截止时间预算、取消直达执行者并释放已按下键鼠、未完成原生调用保留 `possibly_sent` 且不可重试；设置诊断按 `reasonCode` 白名单给出分项状态，独立临时会话只观察 LCode 窗口一次并分别报告控件读取与截图，不上传、不落盘、不返回窗口或图像内容；Main 通过系统剪贴板借用/还原支持受限 HTML/Markdown 富文本粘贴，预览窗口由 Helper 可信帧 + 会话/焦点二次校验驱动，结束或断连立即撤下，Web 与远控保持隐藏入口。同步更新 `packages/desktop/electron-builder.config.js`、`tsup.config.ts`、`.github/workflows/desktop-release.yml`、`cua-release-import.mjs`、中英文 i18n 与对应 E2E/单元测试；`ce2cd143` 将 `packages/desktop/resources/cua-helper-release.json` 固定至 Helper `1.0.8`，要求 CI 校验六平台收据并原样导入对应归档，打包进程版本核对与 `specs/cua-helper-decoupled-branch-and-multiplatform-release.md` 同步落地。
- 内置 OAuth Worker 本版有重建（已随 `ecddc357` 提交并同步库存）：连续两次重建均 `unchanged`，与 HEAD 产物及库存一致（内嵌构建产物 3257500 字节，`worker-source.ts` 文件 3298901 字节，git blob `6334d1e628c63ea1b6b8c4324764b37cacb599aa`，SHA-256 `f805bce0e9ee687819e716721bcc22de1db3dc08f20f42f666b9a72742643d13`），连同 `pnpm-lock.yaml` 共 22 处库存哈希引用同步，未混入发行提交。发行输入 3128 项，提交前以 `--source=index`、提交后以 `--source=HEAD` 核验，并用附注标签 `v7.0.6` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 产物仓库保留 `20ab679e`（v7.0.5 产物刷新提交），只在其上追加本版 `public/` 刷新提交。按完整三路顺序依次推送 `origin` `main`、`code` 的 `v7.0.6` 附注标签与 `cfworker-remote` `main`，推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致（`code` 与 `origin` 远端均无 `v7.0.6` 冲突，本轮只新增本版标签，不改动 `code` 分支或恢复历史标签）。
- 提交内验证：本轮定向回归中 CUA JS/发行测试 107 通过 / 1 跳过（`cua-desktop-bridge.test.mjs` 需 `LCODE_CUA_BRIDGE_FIXTURE_ROOT` 指向解包 Helper 夹具，本机无该归档，由 CI 六平台收据校验）、桌面/服务 TS 测试 12/12、设置入口 E2E 1/1 通过；6 项常规发行门禁全部通过（`pnpm fmt:check` 7355 文件通过、`node scripts/licenses.mjs check` 1700 个实装包通过且 18 项已登记材料缺口不阻断、`pnpm verify:pre-push` 含 `--source=HEAD` 3128 输入、`desktop-agent-sync` 8/8、4 项静态门禁 0 新增、lint 0/0、架构检查 7/25 受管模块 / 414 历史限额 / 0 新增违规、`pnpm test:release` 267 项中 264 通过 / 3 跳过 / 0 失败、`pnpm test:remote-assets` 44/44、`pnpm typecheck` 24/24 全缓存命中）；新增 diff 公开内容扫描无凭据、内部地址或真实用户路径（仅含公开 Helper 1.0.8 发行链接与合成测试值）。

### v7.0.5 语音输入自建听写与供应商降级、设置页标签布局与输入框麦克风开关（2026-12-29）

- 桌面版本从 `7.0.4` 更新至 `7.0.5`，发行源码基线为 `662d1f3f`（自 v7.0.4 以来 6 个特性/文档提交与 1 个独立 Worker/库存前置提交，104 文件变更，10671 插入/335 删除）。`5aeef548` 与后续补充规划 `specs/voice-input.md`（首次交付验收、连接专属 `IVoiceInputService` 状态所有者、配置草稿与编辑指令边界、中英文文案与验收清单）。`9240cad6` 落地设置页语音输入卡片、自建/兼容供应商通道与本地模型/Docker Compose 对话框、输入框听写 UI、中英文 i18n 与 `vendors.css` 样式。`20ff9e7e` 接通自建 FunASR WebSocket、离线 FunASR 模型与兼容 AI 供应商，按授权顺序降级；补齐桌面麦克风权限与 entitlements、Docker Compose、服务/DI/附件与 IPC/协议通道、远端服务访问桥接、16 kHz PCM16LE 音频采集与加密凭据持久化。`cfc878b3` 将会话配置节改为标签布局，更新 `specs/project-session-defaults.md` 与项目默认配置 E2E。`d4ba88b0` 将录音胶囊与实时预览合并到输入框内，保留原文和附件、插入光标处且不自动发送；`7dbc9276` 增加显隐输入框麦克风的独立开关（默认关闭），同步 `specs/voice-input.md` 与定向验收。
- 内置 OAuth Worker 本版有重建：连续两次重建均 `unchanged`（相对前置提交后的产物），与 HEAD 产物及库存一致（内嵌构建产物 3256732 字节，`worker-source.ts` 文件 3298133 字节，git blob `66f33100…`，SHA-256 `a7975435d9eb951619e2be791570c83f842281cb5e853e90b269a904ddc4806f`）；连同 `vendors.css` 在内共 22 处库存哈希引用同步，已作为独立前置提交 `662d1f3f` 落盘，未混入发行提交。发行输入 3128 项，提交前以 `--source=index`、提交后以 `--source=HEAD` 核验，并用附注标签 `v7.0.5` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 产物仓库保留 `8c8f0400`（v7.0.4 产物刷新提交），只在其上追加本版 `public/` 刷新提交。按完整三路顺序依次推送 `origin` `main`、`code` 的 `v7.0.5` 附注标签与 `cfworker-remote` `main`，推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致（`code` 与 `origin` 远端均无 `v7.0.5` 冲突，本轮只新增本版标签，不改动 `code` 分支或恢复历史标签）。
- 提交内验证：本轮定向回归中服务/客户端/桌面 29 通过 / 3 跳过（真实模型下载、真实 FunASR 与远端模型恢复需外部环境的测试）、UI 单元 15/15、独立 Chromium 浏览器 E2E 25/25（语音输入、会话配置与远控会话配置，使用已安装的 `chromium_headless_shell-1255` 顺序执行）通过；6 项常规发行门禁全部通过（`pnpm fmt:check` 7336 文件通过、`node scripts/licenses.mjs check` 1700 个实装包通过且 18 项已登记材料缺口不阻断、`pnpm verify:pre-push` 含 `--source=HEAD` 3128 输入、`desktop-agent-sync` 8/8、4 项静态门禁 0 新增、lint 0/0、架构检查 7/25 受管模块 / 414 历史限额 / 0 新增违规、`pnpm test:release` 264 项中 261 通过 / 3 跳过 / 0 失败、`pnpm test:remote-assets` 44/44、`pnpm typecheck` 24/24 通过）；新增 diff 公开内容扫描无凭据、内部地址或真实用户路径（生成物 worker 除外，仅含代码标识符与合成测试值）。

### v7.0.4 供应商代理与连接调度统一卡片、工作区分隔条延迟调整（2026-12-29）

- 桌面版本从 `7.0.3` 更新至 `7.0.4`，发行源码基线为 `23f5e25e`（自 v7.0.3 以来 2 个修复提交，20 文件变更，726 插入/189 删除，本轮无前置修复）。`9da344a3` 将供应商管理「连接」面板中的「供应商代理」与「连接调度」收口到同一张 `provider-connection-controls-row` 卡片：宽容器默认水平双栏、单竖分隔线、控件垂直居中、底部共用一行热更新提示；选择「自定义代理」时自动切为整宽上下堆叠，窄屏与手机端回落单列与水平分隔线；移除连接调度多余的展开/折叠按钮，采用与代理一致的纯文本 `Label`，问号帮助紧贴标签右侧，保存按钮在未修改（`strategy === savedStrategy`）或保存中禁用，草稿未修改时仍随其他字段推进的 `revision` 同步 `baseRevision`。同步更新 `specs/provider-routing-simple-settings.md` 与 `packages/web/test/provider-routing.test.mjs`（SRS-03、SRS-07、SRS-08）。`23f5e25e` 将工作区左右分隔条拖动改为延迟提交：拖动时只有指示线跟随指针并服从最小/最大宽度约束，两侧保持原宽，释放或取消时由 `WorkspaceBodyPanelGroup` 统一收尾；从分隔条按下后提前捕获跨 iframe 指针，避免回调引用变化引起文档重新解析，覆盖 Markdown、文本、代码、Diff、图表、图片、HTML/SVG、音视频、PDF、Office、Git、浏览器、终端、会话、计划与工作流、白板、开发工具等全部停靠标签，保留阅读/编辑状态与实例；Office/PPTX 渲染只随文档与页码等实际输入更新，沿用最近一次提交的工作区外链回调；同步更新 `specs/side-pane-tab-usability.md`、`.gitignore` 与 `packages/web/test/side-pane-tab-usability.test.mjs` 等 E2E 夹具。
- 内置 OAuth Worker 本版无改动：连续两次重建均 `unchanged`，与 HEAD 产物及库存一致（内嵌构建产物 3256649 字节，`worker-source.ts` 文件 3298050 字节，git blob `c214ed4c…`，SHA-256 `44d0624ff7183f3b6b458742a90a36eaf56f4def0dfeaa779c07a79cebe6e894`），无需另提生成物。发行输入 3128 项，提交前以 `--source=index`、提交后以 `--source=HEAD` 核验，并用附注标签 `v7.0.4` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 产物仓库保留 `c970f9ac`（v7.0.3 产物刷新提交），只在其上追加本版 `public/` 刷新提交。按完整三路顺序依次推送 `origin` `main`、`code` 的 `v7.0.4` 附注标签与 `cfworker-remote` `main`，推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致（`code` 与 `origin` 远端均无 `v7.0.4` 冲突，本轮只新增本版标签，不改动 `code` 分支或恢复历史标签）。
- 提交内验证：本轮定向回归中 `pnpm test:provider-routing-ui --serial` 71/71、`pnpm test:side-chat` 70/70、`pnpm test:side-pane-windows` 50/50 通过（本机 Playwright 未安装 1217 版 headless shell，测试指向已安装的 `chromium_headless_shell-1255`，并发冷启动 Vite 的 3 处超时经串行复跑全部通过）；6 项常规发行门禁全部通过（`pnpm fmt:check` 7270 文件通过、`node scripts/licenses.mjs check` 1700 个实装包通过且 18 项已登记材料缺口不阻断、`pnpm verify:pre-push` 含 `--source=HEAD` 3128 输入、`desktop-agent-sync` 8/8、4 项静态门禁 0 新增、lint 0/0、架构检查 7/25 受管模块 / 414 历史限额 / 0 新增违规、`pnpm test:release` 264 项中 261 通过 / 3 跳过 / 0 失败、`pnpm test:remote-assets` 44/44、`pnpm typecheck` 24/24 全缓存命中）；新增 diff 公开内容扫描无凭据、内部地址或真实用户路径。

### v7.0.3 会话切换防闪烁、待办专用步骤后继续与仅思考停止续写（2026-12-29）

- 桌面版本从 `7.0.1` 按用户指定跳号更新至 `7.0.3`（发布前本地与 `code`/`origin` 远端均无 `v7.0.2` 与 `v7.0.3` 标签冲突），发行源码基线为 `26b66c26`（自 v7.0.1 以来 6 个修复提交与 1 个独立库存同步前置提交，63 文件变更，2582 插入/376 删除）。`7111ab9a` 在冷恢复 `synthesizeToolPart` 中透传工具 `time.start/end`，`buildConversationWorkMoments` 在工具锚点早于轮次起点时回退有效 `startedAt`，「时刻」菜单仅在有可见时间时渲染时间列，避免旧会话时间列空白。`31d9979a` 移除行内代码长 token 的强制 `break-all`，统一用 `overflow-wrap: anywhere` 与 `box-decoration-clone` 优先整颗胶囊换行。`d13866e2` 与 `51e5a32f` 消除会话切换及流式更新闪烁：`SessionPane` 对同工作区/远端/只读边界的冷切原子保留上一已就绪展示组合并标 `aria-busy`/`inert`，暖切经只读 `peek` 直切，`RollingToolbarLabel` 用 `resetKey` 跨会话复位，输入框占位符区分已有会话连接态，可视轮次按 35ms 错峰落位；规则与记忆预览仅按稳定内容键加载，流式 delta 不重置为 loading。`247ed077` 让待办专用步骤成功且清单仍有进行中项时，在恢复正常工具的请求中提示按原授权继续下一项，并在首次仅预告时本轮至多额外提醒一次。`79fb7732`（#45）在模型正常 `stop` 且仅有思考、无非空白正文与工具证据时，由 Adapter 标记 `reasoningOnlyStop` 交回 Core 同轮临时续写一次，不物理重试，保留用量与思考；仍未给出正文或工具时以 `reason=empty_model_response`、`providerCode=reasoning_only_response` 终止并给出中英文横幅。同步更新 `specs/agent-execution-efficiency.md`、`specs/conversation-live-activity-and-folded-status.md`、`specs/conversation-status-panel-context-readout.md`、`specs/conversation-timeline-update-loop.md`、`specs/runtime-reliability-2026-12-18.md` 与 `specs/tool-call-display-enhancement.md`。`26b66c26` 为独立前置修复提交，同步上述 UI 改动涉及的 3 个第三方来源文件库存哈希（6 处替换），未混入发行提交。
- 内置 OAuth Worker 本版无改动：连续两次重建均 `unchanged`，与 HEAD 产物及库存一致（内嵌构建产物 3256649 字节，`worker-source.ts` 文件 3298050 字节，git blob `c214ed4c…`，SHA-256 `44d0624ff7183f3b6b458742a90a36eaf56f4def0dfeaa779c07a79cebe6e894`），无需另提生成物。发行输入 3128 项，提交前以 `--source=index`、提交后以 `--source=HEAD` 核验，并用附注标签 `v7.0.3` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 产物仓库保留 `7c3c30c6`（v7.0.1 产物刷新提交），只在其上追加本版 `public/` 刷新提交。按完整三路顺序依次推送 `origin` `main`、`code` 的 `v7.0.3` 附注标签与 `cfworker-remote` `main`，推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致（`code` 远端无 `v7.0.2` 与 `v7.0.3` 冲突，本轮只新增本版标签，不改动 `code` 分支或恢复历史标签）。
- 提交内验证：本轮定向回归中 Agent CLI 82/82、UI 31/31 通过；6 项常规发行门禁全部通过（`pnpm fmt:check` 7267 文件通过、`node scripts/licenses.mjs check` 1700 个实装包通过且 18 项已登记材料缺口不阻断、`pnpm verify:pre-push` 含 `--source=HEAD` 3128 输入、`desktop-agent-sync` 8/8、4 项静态门禁 0 新增、lint 0/0、架构检查 0/0/0、`pnpm test:release` 264 项中 261 通过 / 3 跳过 / 0 失败、`pnpm test:remote-assets` 44/44、`pnpm typecheck` 24/24 全缓存命中）；新增 diff 公开内容扫描无凭据、内部地址或真实用户路径。

### v7.0.1 待办更新未执行工具区分、会话执行卡/摘要/探索分类与思考行降噪（2026-12-28）

- 桌面版本从 `7.0.0` 更新至 `7.0.1`，发行源码基线为 `78f3169c`（自 v7.0.0 以来 4 个修复提交，48 文件变更，1444 插入/291 删除，本轮无前置修复）。`dbf5c1fa` 区分待办专用请求中未执行的工具与真正执行失败：待办检查请求只提供 `TodoWrite` 并要求仅发送一次；若模型同批返回 Bash 等工作工具，准入阶段以 `todo_review_required` 标记该调用未执行（未进入权限申请或执行器、不建议 `ToolSearch`），仅下一次正常模型请求按当时权限重新选择，运行时不得排队、重放或推断同名调用已成功；其他准入故障、待办失败、非零退出码与结果不明处理不变；标识在现有错误类型、工具记录 `metadata.errorType` 与 V4 行 `error.code` 传递，不新增命令、协议字段或持久化队列。会话实时、恢复与展开详情据此显示「本次未执行，当前步骤仅更新待办」，不计入已执行步数与命令分类，也不保留失败警告；旧记录仅在错误码与旧版固定诊断完全匹配时显示「本次未执行，该步骤未开放此工具」，不改写历史；桌面连续流与手机回放一致。`d96ea0e5` 与 `78f3169c` 修复执行卡与会话投影：卡片顶栏把警告与「时刻」选择器作为全宽 header 直接子项，避免 `max-w-[55%]` 被压缩成「时」，窄屏可截断并保留回到最新空间；多步成功完成卡省略重复的「已调用 …」摘要（单步、失败、未执行、运行中、中断与 inline 保持）；单条 `Bash` 摘要优先使用非空 `description`，缺失回退命令，展开仍显示完整命令；`exploreToolCall` 按引号感知分段与命令位收紧分类（拒绝写命令/写重定向，忽略环境准备段，每个有效业务段首个命令位必须为只读检索命令），避免 `--source=HEAD`、`| tail`、`git diff`、测试/构建命令误判为「查阅」，并移除 `git status/log/show/diff/rev-parse` 与 `wc`；`ProductProjection.closeReasoningRow` 使用事件时间戳写入 `durationMs`，有 `time.start/end` 的合成思考在桌面连续与手机恢复链路产出一致耗时，缺少时间的旧数据保持原确定性时间戳，供应商跳过 `reasoning_end` 进入正文/工具时先按事件时间关闭挂起思考；展开态隐藏已完成、非首条、无旁白且后接非 Todo/非 CUA 工具的过渡思考行，原始数据仍完整保留在协议快照、会话库与轨迹面板；隐藏待办不充当分组隔墙。同步更新 `specs/agent-execution-efficiency.md` 与 `specs/conversation-live-activity-and-folded-status.md`。
- 内置 OAuth Worker 随 `4e6c524d` 的共享工具准入契约已在功能提交中重建并同步库存：本版连续两次重建均 `unchanged`，与 HEAD 产物及库存一致（内嵌构建产物 3256649 字节，`worker-source.ts` 文件 3298050 字节，git blob `c214ed4c…`，SHA-256 `44d0624ff7183f3b6b458742a90a36eaf56f4def0dfeaa779c07a79cebe6e894`），库存对应更新 Worker 哈希（20 处替换），无需另提生成物。发行输入 3128 项，提交前以 `--source=index`、提交后以 `--source=HEAD` 核验，并用附注标签 `v7.0.1` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 产物仓库保留 `5620d034`（v7.0.0 产物刷新提交），只在其上追加本版 `public/` 刷新提交。按完整三路顺序依次推送 `origin` `main`、`code` 的 `v7.0.1` 附注标签与 `cfworker-remote` `main`，推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致（`code` 远端已有 `v7.0.0` 且无 `v7.0.1` 冲突，本轮只新增本版标签，不改动 `code` 分支或恢复历史标签）。

### v7.0.0 `/learn --memory` 独立命令菜单建议与联合审阅读取范围纠错（2026-12-28）

- 桌面版本从 `6.9.9` 更新至 `7.0.0`，发行源码基线为 `191ad1cc`（自 v6.9.9 以来 2 个修复提交，29 文件变更，867 插入/123 删除，本轮无前置修复）。`7723d915` 在共享命令定义中为带固定参数的 `/learn --memory` 提供独立菜单候选与中英文文案：输入 `/` 或筛选 `/learn` 时在 `/learn` 后单独列出，保留原有 `/memory`；精确输入普通命令仍优先选中该命令；点击或键盘补全只填入完整 `/learn --memory`（可提交或追加主题，不写入参数占位符）；CLI 继续负责命令目录，桌面端和手机端仅展示实际收到的候选、旧端不自行追加，320px 手机优先完整显示命令、说明可截短，终端复用同一候选定义；联合项沿用 `learn` 解析与权限，不新增同名处理器、协议字段或存储。`191ad1cc` 对齐联合学习工具与存储访问边界：另一存储位置仅对照运行时已有文件名与字节数，禁止读取正文、凭同名或同大小推断内容一致、把该处独有文件转入活动目录试读、移动文件或修改该位置；项目规则文件仅允许 `Read`/`Edit`/`Write` 操作已准入成员的 `AGENTS.md`，普通文件工具不能操作记忆文件；活动记忆仅通过 `MemoryMaintenance` 以相对 `fileName` 读取（读取不使用 `target`），写入只提供 `fileName` 与 `content`（不带清理用的 `reason`），联合学习只下发本轮可用动作、不展示独立清理动作；会话与文件分页各自使用上页 `nextOffset`，偏移错误区分未读/续读/末尾，不自动跳页、重读或补写；越界调用说明本轮限制与可用做法，不把路径或动作错误报成缺少工具或引导调用本轮没有的 `ToolSearch`，不自动重发、改参数或放宽权限；计划模式仅盘点和列出建议、记忆工具只提供读取与会话分页，中途切入计划模式后下一次工具列表同步限制。同步更新 `specs/explicit-project-memory-maintenance.md` 与 `specs/learn-project-configuration.md`。
- 内置 OAuth Worker 随 `191ad1cc` 等共享工具/协议变更已在功能提交中重建并同步库存：本版连续两次重建均 `unchanged`，与 HEAD 产物及库存一致（内嵌构建产物 3256649 字节，`worker-source.ts` 文件 3298050 字节，git blob `6dc7515f…`，SHA-256 `361cdeaa57e12540ec4a1ef2d23025cc7aced428a3ca9030806d3c97fbae142c`），库存对应更新 Worker 哈希（20 处替换），无需另提生成物。发行输入 3128 项，提交前以 `--source=index`、提交后以 `--source=HEAD` 核验，并用附注标签 `v7.0.0` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 产物仓库保留 `3556d831`（v6.9.9 产物刷新提交），只在其上追加本版 `public/` 刷新提交。按完整三路顺序依次推送 `origin` `main`、`code` 的 `v7.0.0` 附注标签与 `cfworker-remote` `main`，推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致（`code` 远端已有 `v6.9.9` 且无 `v7.0.0` 冲突，本轮只新增本版标签，不改动 `code` 分支或恢复历史标签）。

### v6.9.9 记忆召回轮次边界与追问主题证据、`/learn` 联合规则与记忆审阅、Antigravity 分组额度（2026-12-28）

- 桌面版本从 `6.9.8` 更新至 `6.9.9`，发行源码基线为 `6dceeb8e`（自 v6.9.8 以来 5 个提交，77 文件变更，2672 插入/426 删除，本轮无前置修复）。`94d60df2` 将状态面板与上下文读数中的当前轮召回、历史命中与已屏蔽文件分离：协议 `memoryRecallItemSchema` 新增可选 `injected`，右栏默认展示本轮实际选入的不同文件计数，历史命中与已屏蔽各自折叠，新轮无数据不沿用上一轮，屏蔽/恢复不改写已发生注入；记忆正文预览缓存与在途请求按最新轮 ID 与文件名隔离，跨轮同名文件重新读取且迟到响应不覆盖新轮。`0cf767b5` 保留 `/learn` 审阅范围原文（含自然语言、中英文与多行），并在提示词库保存时把同一可见作用域、同一分组路径、同标题且最新正文相同的未归档条目视为已覆盖，不重复新建或递增版本；目录建议新增 `pendingSuggestionsStatus` 与总数/`hasMore`，单个成员不可用不阻断其他成员。`49a1e36c` 为项目记忆召回增加追问主题证据：只在有界当前请求历史（最多回看两轮）读取明确标记的真实用户短纯文本，排除工具、助手、附件、摘要、隐藏输入与命令展开；主题匹配优先元数据，多义或证据不足不猜测，禁止按项目、用户或文件名维护例外清单。`25db8d9d` 新增 `/learn --memory [主题]` 联合学习，在同一交互轮次只读盘点规则与项目记忆、按主题比较、编号列出差异并经逐项用户审批后保存；联合模式复用 `/memory` 的活动分支、存储优先级、只读对照位置与完整性保护，只暴露本次获准的规则工具、`AGENTS.md` 文件操作与记忆维护工具，不清理无关空文件或失效文件，写入后以真实召回索引核验主题并区分实际命中、未命中、覆盖不全与无法核验。`6dceeb8e`（#44）修复 Antigravity CLI 未映射额度池阻塞其他模型：Host 将 `aside: true` 且缺少模型映射的分组窗口标为 `informational`，保留真实 0% 与重置时间仅供展示，状态栏保留中性「—」详情入口，明确的模型范围、账号总限额及组织/共享池限制保持原规则。同步更新 `specs/conversation-status-panel-context-readout.md`、`specs/explicit-project-memory-maintenance.md`、`specs/learn-config-host.md`、`specs/learn-project-configuration.md`、`specs/memory-recall-relevance.md`、`specs/oauth-account-quotas.md`。
- 内置 OAuth Worker 随 `25db8d9d` 与 `94d60df2` 的共享协议变更已在功能提交中重建并同步库存：本版连续两次重建均 `unchanged`，与 HEAD 产物及库存一致（内嵌构建产物 3241030 字节，`worker-source.ts` 文件 3281231 字节，git blob `af2cdbb9…`，SHA-256 `0be33fcca7b7aa997f99a1fcbe344d4498ffe5e85e8f7f69e3d3a566b9dbbba9`），库存对应更新 Worker 哈希，无需另提生成物。发行输入 3128 项，提交前以 `--source=index`、提交后以 `--source=HEAD` 核验，并用附注标签 `v6.9.9` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 产物仓库保留 `6d8d41d0`（v6.9.8 产物刷新提交），只在其上追加本版 `public/` 刷新提交。按完整三路顺序依次推送 `origin` `main`、`code` 的 `v6.9.9` 附注标签与 `cfworker-remote` `main`，推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致（`code` 远端已有 `v6.9.8` 且无 `v6.9.9` 冲突，本轮只新增本版标签，不改动 `code` 分支或恢复历史标签）。

### v6.9.8 Antigravity 空回复边界、显式项目记忆合并核验与主题召回相关性（2026-12-24）

- 桌面版本从 `6.9.7` 更新至 `6.9.8`，发行源码基线为 `462b80a8`（自 v6.9.7 以来 4 个提交，50 文件变更，2904 插入/196 删除，本轮无前置修复）。`462b80a8`（#43）为 Antigravity CLI 正常 end_turn 或缺失停止原因且无有效正文/新工具调用时统一输出固定错误码 `OAUTH_AGY_EMPTY_RESPONSE`，保留原诊断消息、SSE `error.type`/`error.code` 与非流式 HTTP 502，不误降为 `unknown`；结构化空回复按 `InvalidModelResponse` 与 `server_error` 识别，与零输出重试共用至多一次物理请求，仅当策略允许、未提交输出、未取消且仍有预算时重新准入，不重放已执行工具，重复空回复以明确错误码和预算耗尽状态终止，聊天错误横幅按固定错误码展示中英文说明。`/memory` 项目记忆三项提交（`d8d41fd7`、`7806590a`、`3dc1f59b`）补齐显式 `/memory` 轮次 `MemoryMaintenance.retire_merged` 的严格退役条件（完整读源与目标、先写目标并修复 `MEMORY.md`、锁内复核原文快照与版本后才允许退役，禁止拒绝后转失效退役绕过、相对链接与索引链接检查、恢复上限与一次已验证回调计数），新增本轮主题召回相关性排序（多词查询以最高词法证据作相对比较、重复词权重最多翻倍、点分版本号不作为多项独立证据、保留覆盖所有主题词/独立分句至少两词/达最强候选一半的来源、显式反馈只调整合格候选顺序、同根仅完整版本与交付片段均相同时才折叠副本、屏蔽后不借副本补位），分页两遍扫描新增查询词覆盖计数与已屏蔽来源版本信息，并将增量审阅预算与模型/上下文限额对齐。新增 `specs/agy-cli-empty-response.md`、`specs/explicit-project-memory-maintenance.md`、`specs/memory-command-help.md`、`specs/memory-merge-safety.md`、`specs/memory-recall-relevance.md`。桌面连续流与手机回放语义、命令标识、存储格式与权限边界不变。
- 内置 OAuth Worker 随 #43 的 `vendor-agy-patch.mjs` 与共享协议变更已在功能提交中重建并同步库存：本版连续两次重建均 `unchanged`，与 HEAD 产物及库存一致（内嵌构建产物 3240998 字节，`worker-source.ts` 文件 3281199 字节，git blob `e5ccb191…`，SHA-256 `d9d4f200fd99152945ab87c2ef6f0f1b4cb1717e601500a57928f1c7be5f4116`），库存仅将 `vendor-agy-patch.mjs` 哈希由 `2d5ee258…` 替换为 `0053d745…`、Worker 哈希由 `f17270e8…` 替换为 `d9d4f200…`（19 处 `copied.files` 与 2 处 `inputs`），无需另提生成物。发行输入 3128 项，提交前以 `--source=index`、提交后以 `--source=HEAD` 核验，并用附注标签 `v6.9.8` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 产物仓库保留 `83882cdf`（v6.9.7 产物刷新提交），只在其上追加本版 `public/` 刷新提交。按完整三路顺序依次推送 `origin` `main`、`code` 的 `v6.9.8` 附注标签与 `cfworker-remote` `main`，推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致（发布前 `code` 远端历史 `v*` 标签已不存在，本轮只推本版新标签，不改动 `code` 分支或恢复历史标签）。

### v6.9.7 冷工作区扫描预算、等待式退出、输入建议截止与账号送达状态修复（2026-12-24）

- 桌面版本从 `6.9.6` 更新至 `6.9.7`，发行源码基线为 `da09b64c`（自 v6.9.6 以来 5 个修复提交，33 文件变更，1948 插入/293 删除，本轮无前置修复）。`da09b64c`（#42）为 CLI Core `workspaceScan` 的逐文件诊断与跨页复核设置共享 52 秒扫描预算（余 8 秒给权限、租约与源码终审），已读至少两页且续页仍冷启时，在哈希、顺序与重叠检查通过后按 `offset + 100` 覆盖排序窗口，截止后保留已核验页并标记 `partial`、`request_limit`、`workspace_incomplete`，不交付未完成边界复核的页且必须释放租约；`4ab6687b` 让桌面 Host 等待式退出中 Computer Use 助手确认与运行环境/SQLite 两路独立并发结算，沿用每个 ServiceCollection 唯一等待 Promise，失败继续聚合、不调高时限，退出阶段日志仅以固定标签与等待毫秒数补充只读快照；`fb636b09` 为输入建议增加本地预算截止与取消处理，仅在本地预算先到期且返回对应取消原因时给出 `text=""`、`finishReason="prediction_deadline"`，在模型调用前、缓存与复用结果前重验取消信号，多个等待者共用一次替代生成，Host 对原 operationId 最多取消一次且预测超时不导致 Agent 回收；`d9a70778` 在额度提前刷新遇 `request_failed` 时沿用原有效成功读数的修订、起点和有效期（不延长有效期、不清本地借记），调度器仅把明确拒绝视作可回滚派发依据，5xx、冲突、取消、断流及送达不确定的工具回执或远端执行跟踪均保留原绑定，不重放模型 POST 或工具；`a297cdd7`（#42）对明确未写出项沿用一次原地重连，结构化无效请求 ID 400 拒绝时零项已确认且完整历史可独立线程继续一次（过滤旧调用 ID），部分已确认或缺历史则 `thread_observation_lost` → 工作流保留进度暂停，摘要后只读重挂严格匹配原回合且不回应审批、不重发用户输入。新增 `specs/composer-prediction-cancellation.md`、`specs/desktop-service-shutdown.md`、`specs/lsp-workspace-scan-budget.md`、`specs/oauth-quota-and-delivery-failures.md`，更新 `specs/tool-acknowledgement-progress.md`。
- 内置 OAuth Worker 本版无改动：两次重建均 `unchanged`，与 HEAD 产物及库存一致（内嵌构建产物 3240891 字节，`worker-source.ts` 文件 3281092 字节，git blob `59c60b1a…`，SHA-256 `f17270e8dd744e219ea5527ca6af8603d6b5f5f8e2a61a918226c900c537199c`），库存仅更新 Lemon Codex 内置插件 `index.mjs` 与 `lib/aeon-client.mjs` 的 `inputs`/`copied` 哈希，无需另提生成物。发行输入 3128 项，提交前以 `--source=index`、提交后以 `--source=HEAD` 核验，并用附注标签 `v6.9.7` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 产物仓库保留 `3777a235`（v6.9.6 产物刷新提交），只在其上追加本版 `public/` 刷新提交。按完整三路顺序依次推送 `origin` `main`、`code` 的 `v6.9.7` 附注标签与 `cfworker-remote` `main`，推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致（只推送本版新标签，不改动 `code` 分支或恢复历史标签）。

### v6.9.6 待办清单核对与执行卡明细、后台子任务汇总通知、隐私与存储性能修复（2026-12-24）

- 桌面版本从 `6.9.5` 更新至 `6.9.6`，发行源码基线为 `f2a7de08`（自 v6.9.5 以来 9 个功能/修复提交加 1 个独立 `chore(worker)` 生成物提交，76 文件变更，2542 插入/474 删除，本轮无其他前置修复）。`6b83a34f` 与 `00676051` 为多步骤任务补建并核对待办清单，且已结束的执行卡可展开查看待办明细，折叠摘要与切换会话隔离保持原语义；`28007e3e` 等待后台子任务结果汇总后再发送完成通知，避免逐条中途通知重复；`0e9f7bc0`（#41）在会话恢复、注入与压缩时安全处理失效历史占位符，历史推理视图不伪造未授权内容；`a1dc1012`（#40）WorkBuddy auto 首次发包前分隔读图回执与媒体消息；`9623e299` 原子化升级团队群聊 SQLite schema，`656942c4` 用单次查询读取房间摘要，`2ab00c64` 元数据更新时避免复制搜索文本，`666c5b34` 移除冗余工作流事件序号索引。同步新增 `specs/task-index-metadata-io.md`、`specs/team-chat-versioned-schema.md`、`specs/workflow-event-index-dedup.md`，更新 `specs/agent-execution-efficiency.md`、`specs/background-agent-result-delivery.md`、`specs/conversation-role-team-panel.md`、`specs/oauth-provider-failures-2026-12-21.md`、`specs/privacy-reasoning-replay.md` 与 `specs/team-chat.md`。
- 内置 OAuth Worker 因 #40 的 WorkBuddy 插件补丁与共享协议变动需再生成：开工时工作区已有未提交的 `worker-source.ts` 与 `third-party/inventory.json` 改动，连续两次重建均 `unchanged`（内嵌构建产物 3240891 字节，`worker-source.ts` 文件 3281092 字节，git blob `59c60b1a…`，SHA-256 `f17270e8dd744e219ea5527ca6af8603d6b5f5f8e2a61a918226c900c537199c`），库存仅将对应 Worker 哈希由 `2b44ba82…` 替换为 `f17270e8…`（19 处 `copied.files` 与 1 处 `inputs`）。已作为独立提交 `f2a7de08`（`chore(worker)`）落盘，未混入发行提交，`desktop-agent-sync` 8/8 通过。发行输入 3128 项，提交前以 `--source=index`、提交后以 `--source=HEAD` 核验，并用附注标签 `v6.9.6` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 产物仓库保留 `3068a7a4`（v6.9.5 产物刷新提交），只在其上追加本版 `public/` 刷新提交。按完整三路顺序依次推送 `origin` `main`、`code` 的 `v6.9.6` 附注标签与 `cfworker-remote` `main`，推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致（只推送本版新标签，不改动 `code` 分支或恢复历史标签）。

### v6.9.5 帮助菜单新增「优化建议」入口（2026-12-24）

- 桌面版本从 `6.9.4` 更新至 `6.9.5`，发行源码基线为 `ad2d5422`（`feat(feedback): 在帮助菜单新增优化建议入口`，自 v6.9.4 以来 1 个提交，20 文件变更，本轮无前置修复）。工作区标题栏与设置页共用的 `WorkspaceHelpMenuButton` 第一项改为「优化建议」（Suggest an improvement）：桌面端其下依次为分隔线、资源管理器、按原更新策略显示的检查更新和关于 LCode；Web 端只显示建议入口，不留空分隔线。旧的「问题上报」「给产品提需求」「产品文档」「用户社群」仍隐藏；桌面原生应用菜单、Quick Pick「问题上报」、侧栏任务与群聊的反馈入口及 `DesktopCommandIds.OpenFeedback` 不变。点击建议经 `feedbackStore.openSubmit(建议草稿)` 打开当前窗口唯一的 `FeedbackCenter`，沿用既有提交任务、`IFeedbackService.create` 与可选截图上传，工单 `type: "feature"`；用户描述使用场景、不便与改进建议（正文必填，标题取首个非空行），联系方式与截图选填，也可走脱敏预填 GitHub 链接自行提交，并提示正文会公开。不要求活动工作区或选中任务，不自动附加诊断日志、会话、模型、错误信息或工作区路径，保留反馈服务要求的设备与版本信息；普通问题反馈类型与日志默认值不变。「我的反馈」用灯泡标记建议，临时查看列表再返回保留未提交草稿与截图，关闭弹窗后清除；提交中防重复提交、失败保留内容可重试。不新增第二套弹窗、接口、队列或持久化字段，不改会话流、远程附件路由、数据库或云端部署。同步重写 `specs/help-menu-remove-feedback-entries.md`（标题为「帮助菜单与优化建议」）、`packages/ui/src/shared/i18n/locales/feedbackEnhancements.ts` 与中英文 locale，并更新帮助菜单/反馈中心/团队群聊反馈及服务单测。
- 内置 OAuth Worker 本版无改动：两次重建均 `unchanged`，与 HEAD 产物及库存一致（内嵌构建产物 3239949 字节，git blob `cc5e146e…`，SHA-256 `4db47775048ededa5f21bc0ea114fa659afd4fc8f5291e2b91e8f1a5537f9a73`），无需另提生成物。发行输入 3128 项，提交前以 `--source=index`、提交后以 `--source=HEAD` 核验，并用附注标签 `v6.9.5` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 产物仓库保留 `57ad4e2e`（v6.9.4 产物刷新提交），只在其上追加本版 `public/` 刷新提交。按完整三路顺序依次推送 `origin` `main`、`code` 的 `v6.9.5` 附注标签与 `cfworker-remote` `main`，推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致。上一版 v6.9.4 的 `origin/main` 推送曾因 SSH 连接中断受阻，若本轮恢复将一并补上 v6.9.4 发行提交与 v6.9.5 相关提交；`code` 远端已有 `v6.9.4` 标签且无 `v6.9.5` 冲突，本轮只推本版新标签，不改动 `code` 分支或恢复历史标签。

### v6.9.4 工作流待答卡片自动展开与用户/主代理先答生效（2026-12-24）

- 桌面版本从 `6.9.3` 更新至 `6.9.4`，发行源码基线为 `2ec346df`（`fix(workflow): 自动展开待答卡片并支持用户与主代理先答生效`，自 v6.9.3 以来 1 个提交，本轮无前置修复）。工作流子代理提出阻塞问题时，当前可写会话在输入框上方自动展示待答卡片 `WorkflowQuestionDock`，无需点开工作流详情，用户可直接回答；主代理仍按既有升级通知处理，先被原运行实例接受的答案生效，另一方不得覆盖。子代理 `escalate` 可附带 `options?: string[]`（2 至 6 个互不相同的非空短文本，每项至多 200 字符），按原文呈现、选择后仍可编辑、显式提交才发送，不推断自然语言选项；V4 新增会话命令 `resolveWorkflowQuestion { runId, qid, answer }`（1 至 8192 字符非空白回答，runId/qid 至多 128 字符不透明标识），沿用当前父会话、工作区身份、远程会话与原 Host 租约路由，拒绝以 `fault.command.workflowQuestionRejected.` 加 `unknown_question`、`already_resolved` 或 `run_not_in_flight` 表示，旧宿主不支持时明确提示，不改走普通聊天或唤起新运行实例。注册表是待答与结算的唯一所有者，用户命令与主代理 `ResolveWorkflowQuestion` 同步认领、原子退场、原 actor 仅恢复一次；卡片按问题隔离草稿、手动折叠后同题流更新不反复展开、只读/分享/终态/非当前会话不可提交；单个子代理暂停或取消时按 qid 撤回提问，桌面连续流与手机回放快照/补帧一致移除已答问题，冷会话中的旧提问不触发重新激活。新增 `specs/workflow-user-answer.md`，并将 `specs/workflow-execution-efficiency.md` 的等待原因文案更新为「等待你或主代理答复」。
- 内置 OAuth Worker 随共享 V4 协议命令变更已在功能提交中重建并同步库存：本版连续两次重建均 `unchanged`，与 HEAD 产物及库存一致（内嵌构建产物 3239949 字节，git blob `cc5e146e…`，SHA-256 `4db47775048ededa5f21bc0ea114fa659afd4fc8f5291e2b91e8f1a5537f9a73`），无需另提生成物。发行输入 3128 项，提交前以 `--source=index`、提交后以 `--source=HEAD` 核验，并用附注标签 `v6.9.4` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 产物仓库保留 `f912d179`（v6.9.3 产物刷新提交），只在其上追加本版 `public/` 刷新提交。按完整三路顺序依次推送 `origin` `main`、`code` 的 `v6.9.4` 附注标签与 `cfworker-remote` `main`，推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致（发布前 `code` 远端历史 `v*` 标签已不存在，本轮只推送本版新标签，不改动 `code` 分支或恢复历史标签）。

### v6.9.3 当前轮清单核对与回合结束文案、未送达工具回执续传与暂停（2026-12-24）

- 桌面版本从 `6.9.2` 更新至 `6.9.3`，发行源码基线为 `25f5c94e`（自 v6.9.2 以来 3 个修复提交，本轮无前置修复）。`957c87db` 为运行时新增当前轮待办收尾核对：以本轮成功 `TodoWrite` 为依据，清单仍有未勾项时，随工作工具整批结果后的下一次正常模型请求提示对照结果核对并在必要时用 `TodoWrite` 写回完整清单（固定在本轮首个相关工具结果批次后、按整批合并、不插入工具调用与其结果之间；工具失败不替换上一份有效清单；清空或全完成后停止；旧轮未勾项不触发本轮；关闭工具、强制文本收口或输出恢复时不新增；不产生用户消息、不写入下轮历史；不从退出码或总结正文推断完成，不在已输出总结后追加请求、重跑工具或改写历史）。`bb9b6831` 更新回合结束 UI：`ConversationExecutionCard` 在回合已结束且仍有未勾待办时标题使用中性「本轮已结束」，不再用绿色完成标志暗示清单全部完成，保留真实计数并在折叠摘要显示首个未勾项标题（标明未勾选、长标题截断）；状态仅从本工作段最后一次成功写入的主代理清单派生，全部勾选或无清单保持原完成展示，中断和运行中标题优先；工具执行前钩子可改写清单时按成功回执计数（含显式清空），旧回执缺失或不可解析才回退到调用输入。`25f5c94e`（#39）处理部分已确认批次的断点续传与不确定送达：仅在能证明某项未写出（已有确认进度后本项建连或解析失败）时，沿用原账号、线程、请求 ID、结果与取消信号对本批最多原地重连一次，并发请求不接管，新批次独立预算，不新增计时器、持久化或协议；不重试配置错误、取消、远端拒绝或任何可能已写出的请求，重连后断流、读体失败或无效回执按实际失败保留原批次位置。工作流仅按 `providerStop.providerCode` 精确识别 `tool_ack_unconfirmed_transport` / `tool_ack_unconfirmed_read` / `tool_ack_unconfirmed_invalid` 时保留禁止重试分类并单次 `stopRun`，保留 `stopped(provider)` 与已有完成记录，保护期结束不自动恢复；`thread_observation_lost` 单独说明；Core 纯格式化函数与通知/查询/工具卡片按稳定业务码生成安全文案，不暴露堆栈、网络内容或工具数据，仅在类别确定后校验固定提示格式，不改原记录、不新增恢复入口。Lemon Codex 内置插件 `aeon-client.mjs` 随回执断点恢复更新并已同步库存 `inputs`/`copied` 哈希。
- 本版内置 OAuth Worker 无改动：`worker-source.ts` 未变更，连续两次重建均 `unchanged`，与 HEAD 产物及库存一致（内嵌构建器报告产物 3239805 字节，git blob `aa42a573…`，SHA-256 `7f9cd978…`），无需另提生成物。发行输入 3128 项，提交前以 `--source=index`、提交后以 `--source=HEAD` 核验，并用附注标签 `v6.9.3` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 产物仓库保留 `1e88fe43`（v6.9.2 产物刷新提交），只在其上追加本版 `public/` 刷新提交。按完整三路顺序依次推送 `origin` `main`、`code` 的 `v6.9.3` 附注标签与 `cfworker-remote` `main`，推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致（只推送本版新标签，不改动 `code` 分支或其他标签）。

### v6.9.2 路由额度裁决与自包含请求安全切换、慢订阅同连接保活（2026-12-24）

- 桌面版本从 `6.9.1` 更新至 `6.9.2`，发行源码基线为 `22de06e3`（自 v6.9.1 以来 2 个修复提交，本轮无前置修复）。`cf7a164d`（#36）修复慢订阅确认导致会话视图误走重订阅/失败：Renderer 的 30 秒等待只约束 `connect()` 本地等待并在保留 `connecting`/`syncing` 租约的同时显示可继续等待或手动重连的说明，同代迟到 ACK 仍登记原 `subscriptionId` 并激活首帧闸门，过期代 ACK 只清理自身订阅，绝不自动重订阅或重放输入。`22de06e3`（#38）改进额度与路由切换：原生 Codex 仅在 `rate_limit.allowed` 与 `limit_reached` 一致且新鲜时优先采信布尔裁决（明确允许时 100% 窗口仅作展示，明确耗尽时低于 100% 也不派发），绑定账号耗尽报告 `scope=account` 与已知 `retryAt`；切换只针对经 Host 本地纯判定 `isPortableModelRequest` 验证为自包含（普通文本与成对本地工具调用/结果，排除会话引用、加密推理、远程资源、托管工具与未配对结果）且未提交输出的请求，由调度器在唯一预留内改绑本模型其他合格账号（取消未发送可回滚原绑定）；API 多 Key 在 Runner 原预算与准入内对单 Key 鉴权/额度/局部限流排除被拒资源后自动换用其他合格 Key，provider/request 级拒绝、共享同一耗尽池、强绑定或已提交输出一律不靠换 Key/换号重放。
- 内置 OAuth Worker 随共享插件协议/路由输入变更已在功能提交中重建并同步库存：本版连续两次重建均 `unchanged`，与 HEAD 产物及库存一致（内嵌构建器报告产物 3239805 字节，`worker-source.ts` 文件 3279989 字节，git blob `aa42a573…`，SHA-256 `7f9cd978…`），无需另提生成物。发行输入由 3126 增至 3128 项，提交前以 `--source=index`、提交后以 `--source=HEAD` 核验，并用附注标签 `v6.9.2` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 产物仓库保留 `6042173f`（v6.9.1 产物刷新提交），只在其上追加本版 `public/` 刷新提交。按完整三路顺序依次推送 `origin` `main`、`code` 的 `v6.9.2` 附注标签与 `cfworker-remote` `main`，推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致（只推送本版新标签，不改动 `code` 分支或其他标签）。

### v6.9.1 群聊模型与技能选择器统一及大厅成员视觉升级（2026-12-24）

- 桌面版本从 `6.9.0` 更新至 `6.9.1`，发行源码基线为 `2c2b90d4`（`feat(team-chat): 统一模型与技能选择器并升级群大厅与成员头像展示`）。开工时 `L-GO` HEAD 与 `origin/main` 均为 v6.9.0 发行提交 `cbca29c3`，本版唯一源码增量为当时工作区未提交的团队群聊 UI 改动：先按架构（拆分预设区 `TeamHubPresets` 满足 400 行上限）、i18n（补齐模型/技能选择器文案中英 key）、`max-lines`（原样拆出第 8–10 步生命周期场景模块）与 `specs/team-chat.md` 同步完成前置完善并通过 typecheck、lint、架构及 4 项真实 Chromium 团队群聊测试后，独立落为功能提交再发行。主模型、429 备用、断点换模与快速组队草稿统一改用按供应商分组的可搜索 `TeamModelSelect`；项目/隔离/角色/推理/记忆范围下拉统一用 `OptionSelect`；技能挂载统一用浮层 `TeamSkillPicker`（支持搜索、自定义回车添加与观察态禁用）；成员头像按角色映射图标并展示状态点，大厅筛选改为分段控件。仅改展示层与选择交互，模型与技能写入仍走原更新回调和断点变异路径。
- 本版未改动内置 OAuth Worker、共享协议及插件输入，连续两次重建均 `unchanged`，与已提交产物及库存一致（产物 3239765 字节，git blob `72859ec6…`，SHA-256 `d27def91…`），无需另提生成物。发行输入 3126 项，提交前以 `--source=index`、提交后以 `--source=HEAD` 核验，并用附注标签 `v6.9.1` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 产物仓库保留 `05c415fe`，只在其上追加本版 `public/` 刷新提交。按完整三路顺序依次推送 `origin` `main`、`code` 的 `v6.9.1` 附注标签与 `cfworker-remote` `main`，推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致（`code` 远端历史 `v*` 标签在发布前已不存在于远端，本轮仅推 `v6.9.1`，不恢复历史标签）。

### v6.9.0 团队并行断点重试、隐私参数隔离与原生许可校验（2026-12-23）

- 桌面版本从 `6.8.45` 更新至 `6.9.0`，源码基线为 `b0ad6218`（3 个功能/修复提交）。团队群聊共享判定 `canResumeTeamCheckpoint` 允许明确失败的普通成员在其他成员仍执行时按断点重试，仅更新指定失败目标，保留原会话、工作树与已完成结果，所有尝试结算后只汇总一次，并拦截迟到回包与重复请求。隐私恢复只对本地未执行且严格还原失败的调用丢弃整份参数、保留原 ID 与安全错误码，不重放整轮且同批成功调用不受影响。原生 LSP 构建改为读取仓库内按 SHA-256 登记的固定许可原文，在线与离线制备都不请求 GitHub Raw，消除限流导致的打包失败。
- 内置 OAuth Worker 随团队群聊请求类型变更重建，已在功能提交中提交并同步库存：产物 3239765 字节，git blob `72859ec6…`，SHA-256 `d27def91…`，连续两次重建与已提交产物一致，本版无需另提生成物。发行输入由 3122 增至 3126 项（新增 4 项固定许可原文），提交前以 `--source=index`、提交后以 `--source=HEAD` 核验，并用附注标签 `v6.9.0` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 产物仓库保留 `8ed02d5d`，只在其上追加本版 `public/` 刷新提交。推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致。

### v6.8.45 取消工具回执后准入排队新输入（2026-12-23）

- 桌面版本从 `6.8.4` 更新至 `6.8.45`（按本轮指定版本号），源码基线为 `13891ed5`（1 个修复提交）。密封 OAuth 驱动在工具回执写入被上层取消后，仅当同会话经授权的新回合携带不同 `requestTurnKey`、完整历史与新增用户输入时，才允许把排队的新输入当作独立消息提交一次；旧批续写或资格不符仍返回 409 并保留原防重期限，不以取消推断远端未执行，不重发已派发项，不增加持久化或外部接口。
- 本版未改动内置 OAuth Worker、共享协议及源码输入，两次重建与已提交产物一致（产物 3239765 字节，git blob `a5fdea0e…`，SHA-256 `fb0ff003…`），库存仅随功能提交中的输入清单更新，无需另提生成物。发行输入 3122 项，提交前以 `--source=index`、提交后以 `--source=HEAD` 核验，并用附注标签 `v6.8.45` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 产物仓库保留 `cedc9409`，只在其上追加本版 `public/` 刷新提交。推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致。

### v6.8.4 群聊删除停止核查与账号写入幂等（2026-12-23）

- 桌面版本从 `6.8.3` 更新至 `6.8.4`，发行基线为 `21545d76`（4 个修复提交）。群级删除在预览与确认时按 SQLite 中未完成的原归属，经原 Host `existing-only` 读取驻留会话的前台、待交互与可取消后台任务，先确认停止再删除群；停止清单纳入确认标识，无法读取驻留状态或结果未知时保留未完成项，再次预览后仅处理剩余项。账号写入在写锁内核对实际变化，等价启停或授权写入保留原 `generation`/`routingEpoch`，避免同会话下一轮被误切换。密封 OAuth 驱动跨进度重放核验最终回复，清理服务与供应商层的预期失败告警。
- 内置 OAuth Worker 随驱动变更重建，已在功能提交中提交并同步库存：产物 3239765 字节，git blob `a5fdea0e…`，SHA-256 `fb0ff003…`，连续两次重建与已提交产物一致，本版无需另提生成物。发行输入 3122 项，提交前以 `--source=index`、提交后以 `--source=HEAD` 核验，并用附注标签 `v6.8.4` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 产物仓库保留 `5c93235f`，只在其上追加本版 `public/` 刷新提交。推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致。

### v6.8.3 独立窗口网页重建与设置返回工作区（2026-12-23）

- 桌面版本从 `6.8.2` 更新至 `6.8.3`，发行基线为 `30ceb614`（2 个修复提交）。右侧工具独立窗口拆出与放回时，在目标窗口重建网页并保留任务、标签与调试会话；原生命令、视口变更、调试恢复、截图、录制、下载仍在进行时拒绝迁移，空闲释放从最后一条原生命令结束起算，迁移确认期间禁止新操作进入。设置覆盖当前窗口时，关闭设置窗口先返回原工作区标签，保留窗口、原生全屏状态、任务草稿与已挂载侧栏，不新增持久化字段或 Host 协议。
- 本版未改动内置 OAuth Worker、共享协议及供应链输入，两次重建与已提交产物一致（产物 3239752 字节，git blob `74f8d3e9…`，SHA-256 `24534258…`），无需另提生成物。发行输入 3122 项，提交前以 `--source=index`、提交后以 `--source=HEAD` 核验，并用附注标签 `v6.8.3` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 产物仓库保留 `c8c2756e`，只在其上追加本版 `public/` 刷新提交。推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致。

### v6.8.2 任务事件通知声音与隐私流恢复编译修复（2026-12-21）

- 桌面版本从 `6.8.1` 更新至 `6.8.2`，发行基线为 `0dc7b321`（3 个功能/修复提交及其前置 Worker 同步）。基础设置「常规 → 应用与通知」新增按任务事件选择内置声音、本机导入音频或静音，支持试听停止、总开关与事件重置；导入库保存在本机，重置只恢复事件选择。隐私缓冲的模型流在中断后按原回合状态核实恢复，修复桌面构建中的隐私流测试编译问题。
- 内置 OAuth Worker 随共享通知状态与 IPC 协议变更重建，已在独立 `chore(worker)` 提交中落地并同步库存：产物 3239752 字节，git blob `74f8d3e9…`，SHA-256 `24534258…`，连续两次重建与已提交产物一致。发行输入 3122 项，提交前以 `--source=index`、提交后以 `--source=HEAD` 核验，并用附注标签 `v6.8.2` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 产物仓库保留 `1fabb975`，只在其上追加本版 `public/` 刷新提交。推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致。

### v6.8.1 握手断流核实与 WorkBuddy 工具参数兼容（2026-12-21）

- 桌面版本从 `6.8.0` 更新至 `6.8.1`，发行基线为 `8ed7a908`（2 个修复提交）。密封 OAuth 回传区分握手断流与回执丢失：在发送前核实原回合真实状态，避免续接重放已应答调用，并保留可核实的终稿。自定义网关与内置 Worker 的 WorkBuddy Flash 工具参数兼容规则收敛到 `@lcode/provider` 的单份投影，仅两个内置 WorkBuddy 渠道的 Chat 请求允许裸模型名，移除厂商源码中的重复注入。
- 内置 OAuth Worker 随共享协议变更重建，已在功能提交中提交并同步库存：产物 3239701 字节，git blob `60ef9ee9…`，SHA-256 `935cca91…`，连续两次重建与已提交产物一致，本版无需另提生成物。发行输入 3122 项，提交前以 `--source=index`、提交后以 `--source=HEAD` 核验，并用附注标签 `v6.8.1` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 产物仓库保留 `4979e46f`，只在其上追加本版 `public/` 刷新提交。推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致。

### v6.8.0 记忆存储位置、等待期进度与技能热解析（2026-12-21）

- 桌面版本从 `6.7.9` 更新至 `6.8.0`，发行基线为 `bf058879`（4 个功能提交）。项目记忆位置改为按偏好、项目身份与目录安全逐项目决定实际根，只读项目回退到本机目录并在可写时补齐，不覆盖冲突；SettingService 只持有偏好与版本，Runtime 只用同一项目标准根。模型等待期间用本轮已授权的内存快照准备文件统计与代码大纲，在原活动行展示真实进度，模型结果不等本地准备。驻留期安装插件的技能根未命中时按 CLI 同一入口重解析一次后自愈。
- 内置 OAuth Worker 随共享活动协议与记忆 IO 类型变更重建，已在功能提交中提交并同步库存：产物 3239339 字节，git blob `b87be52c…`，SHA-256 `a95110d0…`，连续两次重建与已提交产物一致，本版无需另提生成物。发行输入 3122 项，提交前以 `--source=index`、提交后以 `--source=HEAD` 核验，并用附注标签 `v6.8.0` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 产物仓库保留 `b2cb90cc`，只在其上追加本版 `public/` 刷新提交。推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致。

### v6.7.9 模型流恢复、工具回执去重与参数校验（2026-12-21）

- 桌面版本从 `6.7.8` 更新至 `6.7.9`，发行基线为 `7162027e`（4 个修复提交）。密封 OAuth 驱动在已受理回合断流后按原线程恢复，工具回执去重并保留终态提示；模型流收到带 `ERR_HTTP2_STREAM_ERROR` 的 HTTP/2 重置时交给已有安全恢复流程；工具结果回传未确认时保留核实提示并在 30 秒保护期内避免重复整批回执；WorkBuddy 兼容 DeepSeek Flash 的 LSP 标识符参数校验。按第三方 Responses 现有契约校验消息类型。
- 内置 OAuth Worker 随插件协议变更重建，已在功能提交中提交并同步库存：产物 3238719 字节，git blob `a4f08276…`，SHA-256 `6a699edf…`，连续两次重建与已提交产物一致，本版无需另提生成物。发行输入 3122 项，提交前以 `--source=index`、提交后以 `--source=HEAD` 核验，并用附注标签 `v6.7.9` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 产物仓库保留 `1118323c`，只在其上追加本版 `public/` 刷新提交。推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致。

### v6.7.8 团队群聊分工、任务板与成员进度（2026-12-21）

- 桌面版本从 `6.7.7` 更新至 `6.7.8`，源码基线为 `e4700325`。多人群管理员按成员职责委派，任务板同步派发、结算和断点状态。群聊展示成员回复之间的工具活动，并丢弃过期的进度响应。
- 新增侧栏群聊反馈入口，草稿使用选中群的诊断摘要，不关联其他活动会话的模型。调整无关闭按钮的任务删除确认框对齐。
- 内置 OAuth Worker 连续两次重建均与提交及库存一致（Git blob `457259ff`，SHA-256 `b9ace8fc…`）。核验暂存树、提交树和附注标签。基于 `84ce48e0` 双次构建并刷新移动 Web 产物，比对逐文件摘要并检查无 source map。

### v6.7.7 团队群聊长任务跟踪与语言服务修复（2026-12-21）

- 桌面版本从 `6.7.5` 更新至 `6.7.7`，源码基线为 `0e21bf1a`。团队群聊继续跟踪已受理的长任务，恢复时先核对原成员会话的执行和审批状态，不重发已受理的任务。语言服务修复 TypeScript 和 Python 语义重命名检查、文件同步、诊断分页、离线 Tailwind 查询和授权状态展示。
- 内置 OAuth Worker 已随团队群聊协议更新，连续两次重建均与提交及库存一致（Git blob `aef719fe`，SHA-256 `956c561c…`）。同步版本与供应链库存，以暂存树、提交树和附注标签分别核验发行输入。
- 从标签对应的源码树双次构建生产版移动 Web，逐文件比较摘要并检查无 source map。产物基于 `02921c6d` 刷新 `public/`；推送后分别核对主分支、标签对象、解引用提交与产物分支。

### v6.7.5 团队群聊、隐私脱敏与断线恢复批次（2026-12-21）

- 桌面版本从 `6.7.4` 更新至 `6.7.5`，发行基线为 `9d70f1b7`（13 个功能/修复提交）。将表单式任务编排升级为侧栏一等入口「团队群聊」：共享工作区与单房间 worktree 绑定、远端 agent 路由、实时流式轮次气泡、成员任务彻底删除/断点重试/归档还原与冷恢复；计划模式下只读工作流角色可提交结构化结果与提问。隐私侧区分工具参数中的项目变量与失效脱敏占位符，反馈上传前过滤旧客户端的本地/远程路径并在日志超限时保留故障记录，群摘要写入前用确定性敏感校验拦截明文凭据。另修复未确认工具回执重发、WorkBuddy 参数拒绝归因、断线前未派发发送恢复与重连次数上限。
- 内置 OAuth Worker 随共享 V4 协议新增团队群聊请求/类型与反馈隐私类型重建，已在功能提交中提交，发行输入清单提交同步库存：产物 3238030 字节，git blob `c8825728…`，SHA-256 `3c84ef71…`，连续两次重建与已提交产物一致，本版无需另提生成物。发行输入 3122 项，提交前以 `--source=index`、提交后以 `--source=HEAD` 核验，并用附注标签 `v6.7.5` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 产物仓库保留 `9d965155`（反馈路径过滤），只在其上追加本版 `public/` 刷新提交。推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致。

### v6.7.4 状态面板编排进度投影收敛（2026-12-19）

- 桌面版本从 `6.7.3` 更新至 `6.7.4`，发行基线为 `8ee1ae84`（1 个修复提交）。右上角会话状态面板仅投影最新真实用户轮次（`origin === "realUser"`）的非空任务编排进度：同轮引导与后续合成轮次不清除当前展示，但用户退出编排并发起新一轮普通对话（或空计划规划轮次）后立即清除上一轮已完成区块，避免旧轮状态长期残留。时间线 `OrchestrationPlanCard` 在各自轮次永久保留步骤进度与操作；编排区块按 `turnId` 隔离折叠状态，实时流中进入 `done` 自动折叠为紧凑摘要行（保留用户手动展开）、`failed` 自动展开；无运行中代理且折叠时展示「已结束 N」计数。
- 本版未改动内置 OAuth Worker、共享协议及供应链输入，两次重建与已提交产物一致（产物 3221444 字节，git blob `76b3cc5e…`，SHA-256 `2879a024…`），无需另提生成物。发行输入 3122 项，提交前以 `--source=index`、提交后以 `--source=HEAD` 核验，并用附注标签 `v6.7.4` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 产物仓库保留 `d47b7f13`，只在其上追加本版 `public/` 刷新提交。推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致。

### v6.7.3 会话任务编排与统一富文本起草（2026-12-19）

- 桌面版本从 `6.7.2` 更新至 `6.7.3`，发行基线为 `a53fd244`（5 个功能/样式提交）。新增会话任务编排：Composer 模式菜单内按当前宿主/工作区/会话隔离的编排草稿，支持按模型或项目角色派发、串行/并行步骤、AI 自动规划与提案一键执行；唯一富文本主输入框切换编辑总需求与各步骤，附件多对多归属步骤并统一停留底部附件栏；共享 V4 可选 orchestration 作为本条派发指令，纯投影函数从现有快照推导每步状态，对 `desktop-continuous` 实时流与 `web-remote-replayable` 冷恢复等价。运行中子任务管理拆为补充指令/切换模型/停止三模式，失败恢复支持换模重试与起草后续步骤；时间线卡片与状态面板联动展示进度。
- 内置 OAuth Worker 随共享 V4 协议新增编排类型重建，已在功能提交中提交并同步库存：产物 3221444 字节，git blob `76b3cc5e…`，SHA-256 `2879a024…`，连续两次重建与已提交产物一致，本版无需另提生成物。发行输入 3122 项，提交前以 `--source=index`、提交后以 `--source=HEAD` 核验，并用附注标签 `v6.7.3` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 产物仓库保留 `96d5f5d9`，只在其上追加本版 `public/` 刷新提交。推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致。

### v6.7.2 状态面板上下文透出与浮层主题校准（2026-12-19）

- 桌面版本从 `6.7.1` 更新至 `6.7.2`，发行基线为 `e0aae039`（5 个 UI 提交）。会话状态面板新增模型提示词、项目规则、记忆召回三层上下文的悬浮/触控只读预览，点击可跳转对应设置项；宽屏放开竖向自适应高度并隔离固定顶栏，滚动时控制按钮不再遮挡角色卡片与规则行。校准 8 套主题浮层层级与次级文字对比度（保持 WCAG AA ≥ 4.5:1），壁纸模式不覆写全局前景色、不劫持用户遮罩；7 天记忆召回趋势图重绘并统一字号图标节奏，实色角色圆点替代渐变。
- 本版未改动内置 OAuth Worker、共享协议及供应链输入，两次重建与已提交产物一致（产物 3219532 字节，git blob `0fc63cb3…`，SHA-256 `2107ac86…`），库存仅随 `themes.css` 内容变化更新，无需另提生成物。发行输入 3122 项，提交前以 `--source=index`、提交后以 `--source=HEAD` 核验，并用附注标签 `v6.7.2` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 产物仓库保留 `db36fdec`，只在其上追加本版 `public/` 刷新提交。推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致。

### v6.7.1 记忆召回观测默认开启与设置三区布局（2026-12-18）

- 桌面版本从 `6.7.0` 更新至 `6.7.1`，发行基线为 `7d97c6c5`（2 个功能提交）。记忆召回观测默认开启（`memory.observationEnabled` 默认 `true`，仅记录相对路径/哈希与计数，不增加模型请求），关闭观察保留已有观测文件、关闭排序恢复原 BM25；设置 → 记忆重构为「策略与存储 / 记忆库 / 召回与治理」三区布局，新增只读 Markdown 预览、7 天/30 天召回看板、共享工作区上下文栏与防反弹拒绝账本，390px 移动端无横向溢出。运行期偏好协议新增可选 `memoryObservationEnabled` 字段，仅显式关闭时下发 `false` 以保持旧 strict Agent 报文兼容。
- 内置 OAuth Worker 随共享 IPC 与记忆召回协议变更重建，已在独立 `chore(worker)` 提交中落地并同步库存：产物 3219532 字节，git blob `0fc63cb3…`，SHA-256 `2107ac86…`，连续两次重建与已提交产物一致。发行输入 3122 项，提交前以 `--source=index`、提交后以 `--source=HEAD` 核验，并用附注标签 `v6.7.1` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 产物仓库保留 `b0ec9f97`，只在其上追加本版 `public/` 刷新提交。推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致。

### v6.7.0 用量可观测性、扩展治理与交互打磨批次（2026-12-18）

- 桌面版本从 `6.6.35` 更新至 `6.7.0`，发行基线为 `3a3f6edb`（9 个功能/修复提交，覆盖 X01-X03、X06-X10）。新增用量 TTFT P50/P90、7×24 热力图、模型名归一与未来时间防护、紧急度排序与零明文 Canvas 分享卡；补充状态面板可交互模型提示、项目规则与记忆召回只读展示及逐项静音，多模态图片压缩去重、大表与重复块压缩、会话搜索仅用户可见。加固更新器慢链镜像切换、备份代理覆盖与 Windows 动态代理，扩展持久技能冲突策略、MCP 单服务器热重连与隐私正则故障隔离；优化滚动吸顶、工具折叠、目录差异、错误脱敏、模型限流与 Windows 浏览器/CMD MCP。
- 发行前修复上述提交遗留的静态门禁违规（3 处 `as unknown` 双重断言改为最小行形状与展开赋值）并提交为独立 `fix(verify)` 功能提交。内置 OAuth Worker 随共享协议变更重建：产物 3219548 字节，git blob `415ccea1…`，SHA-256 `70e918b1…`，连续两次重建与已提交产物一致，库存已同步。发行输入增至 3122 项，提交前以 `--source=index`、提交后以 `--source=HEAD` 核验，并用附注标签 `v6.7.0` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 产物仓库保留 `dc26c0b9`，只在其上追加本版 `public/` 刷新提交。推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致。

### v6.6.35 插件增强、隐私合规与可观测性批次（2026-12-18）

- 桌面版本从 `6.6.34` 更新至 `6.6.35`，发行基线为 `2f038694`（19 个功能/修复提交，覆盖 U03-U08、R08-R12、X04-X10）。新增多后端 WebSearch 外部回退（非原生模型、密钥不回显）、可标注沙箱 HTML/SVG 工作台与常驻工具 schema 预算门、按需全栈进程内存分解与软上限、技能 ROI 管理与零主动探测的被动模型健康点、30 天闲置 MCP 治理、范围化防反弹记忆账本与合并撤销、中国大陆 PII 规则与词表导入导出及命中审计、图片脱敏。加固插件/扩展静态安全扫描、P1/P2 OAuth 供应商升级与本地插件风险守卫、跨平台 IO 与稀疏 Git、测试端口与护栏。按用户范围排除全部模型智能与指纹测评候选，不采用、不写入公开 spec。
- 发行前修复上述提交遗留的静态门禁违规（空 catch 命名/说明与单语句 try、`as unknown` 双重断言、7 个 spec 格式）并提交为独立 `fix(verify)` 功能提交。内置 OAuth Worker 随共享协议与扩展/隐私类型变更及该修复重建：产物 3213952 字节，git blob `150536bd…`，SHA-256 `4e34f8a2…`，连续两次重建与已提交产物一致，库存已同步。发行输入由 3120 增至 3121 项（新增一项 spec），提交前以 `--source=index`、提交后以 `--source=HEAD` 核验，并用附注标签 `v6.6.35` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 产物仓库保留 `4b99a601`，只在其上追加本版 `public/` 刷新提交。推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致。

### v6.6.34 供应商 4xx 错误归因与远端输出预算收敛（2026-12-18）

- 桌面版本从 `6.6.33` 更新至 `6.6.34`，发行基线为 `fe197d01`。修复远端 CDN 下发的 `lcode-builtin.json` 高版本覆盖本地 `deepseek-v4.1-flash` 输出预算收窄规则，使第三方命名空间回退到通用预算并按上游上限截断 `max_tokens`。结构化保留 Anthropic/兼容网关 400/422 错误（无数字 `code` 的 `invalid_request_error` 与 `detail` 句式）的真实原因，覆盖 `max_tokens` 上限拒绝句式并支持单次自动降级重试，UI 横幅与 CLI 日志不再丢失网关拒绝原因；OAuth 4xx 响应与流式失败补上脱敏路由归因字段。
- 本版未改动内置 OAuth Worker、共享协议及供应链输入，两次重建与已提交产物一致（产物 3155339 字节，git blob `f808441a…`，SHA-256 `16f83438…`），无需另提生成物。同步版本与供应链库存，提交前以 `--source=index`、提交后以 `--source=HEAD` 核验发行输入，并用附注标签 `v6.6.34` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 本版将主仓库 `origin/main` 从 `c0f78536`（v6.6.32）推进至本版发行提交，补齐此前受阻未推的 v6.6.33 功能提交。产物仓库保留 `74328588`，只在其上追加本版 `public/` 刷新提交。推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致。

### v6.6.33 官网反馈代提网关、LSP 审计修复与会话标题（2026-12-18）

- 桌面版本从 `6.6.32` 更新至 `6.6.33`，发行基线为 `5348796e`（4 个功能/修复提交）。新增官网反馈代提：通过私有 R2 诊断附件网关与 GitHub Issues 安全代提，默认开启诊断日志，支持「我的反馈」跳转与本地删除，上传前脱敏令牌与用户数据。修复 6.6.32 审计报告的全部 8 项 LSP 重命名安全、监视回声、文件身份与 Tailwind 缺陷。状态面板智能体行展示供应商与模型名称而非暴露插件标识；新任务即时 AI 标题概括并强化彻底删除视觉层级。
- 内置 OAuth Worker 随共享 `feedback.ts` 与 UI 平台类型变更重建，已在功能提交中提交并同步库存：产物 3155339 字节，git blob `f808441a…`，SHA-256 `16f83438…`，连续两次重建与已提交产物一致，本版无需另提生成物。同步版本与供应链库存，提交前以 `--source=index`、提交后以 `--source=HEAD` 核验发行输入，并用附注标签 `v6.6.33` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 产物仓库保留 `77d65ff7` 与 `df068c92`（含反馈代提网关与 R2 绑定），只在其上追加本版 `public/` 刷新提交。推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致。

### v6.6.32 会话防误删锁与 LSP 取消复用修复（2026-12-17）

- 桌面版本从 `6.6.31` 更新至 `6.6.32`，发行基线为 `4f79e0da`（2 个功能/修复提交）。新增会话防误删锁：锁仅保护单个活动会话不被误归档/误删，状态持久化在所属 Host 的 task index（`LCodeTaskMeta.locked`），以 `workspaceIdentity` 与 `taskId` 定位，桌面/手机/侧栏同一事实；锁不传给新建或分叉会话，也不阻止用户明确确认的整项目/工作树删除。LSP 修复 Windows NTFS 只读属性误报失效与取消断连导致的 `source_changed` 失败，健康连接在外部取消后可复用，避免短预算诊断反复杀死冷启中的语言服务。
- 内置 OAuth Worker 随共享 `lcode-task-types-core.ts` 与协议索引变更重建，已在功能提交中提交并同步库存：产物 3155266 字节，git blob `93b3ba34…`，SHA-256 `a8ed9fed…`，连续两次重建与已提交产物一致，本版无需另提生成物。同步版本与供应链库存，提交前以 `--source=index`、提交后以 `--source=HEAD` 核验发行输入，并用附注标签 `v6.6.32` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 产物仓库保留 `c799dc36`，只在其上追加本版 `public/` 刷新提交。推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致。

### v6.6.31 OAuth 全渠道复制授权链接与回环传输加固（2026-12-17）

- 桌面版本从 `6.6.30` 更新至 `6.6.31`，发行基线为 `1c482a9b`（6 个功能/修复提交）。OAuth 授权新增全 29 个内置渠道的「复制授权链接」与设备码「复制验证码」入口，支持在任意浏览器登录后粘贴回调；加固 Local Host 回环传输的监听自愈重建、缓存解钉、常驻服务失败 Promise 恢复与底层错误归因，修复 127.0.0.1 回环不可达需重启才能恢复的问题。UI 侧统一任务/侧栏/归档菜单项与语言服务器图标对齐，并优化会话行内重编辑输入卡片样式。
- 内置 OAuth Worker 随共享 `provider-accounts.ts` 变更重建，已在功能提交中提交并同步库存：产物 3155148 字节，git blob `eb110160…`，SHA-256 `3729894b…`，连续两次重建与已提交产物一致，本版无需另提生成物。同步版本与供应链库存，提交前以 `--source=index`、提交后以 `--source=HEAD` 核验发行输入，并用附注标签 `v6.6.31` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 产物仓库保留 `0cef9072`，只在其上追加本版 `public/` 刷新提交。推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致。

### v6.6.30 模型失败分类、V4 输入有界化与 Worker 重建（2026-12-17）

- 桌面版本从 `6.6.29` 更新至 `6.6.30`，发行基线为 `2f0605cc`（含两个功能提交 `49ba9e51`、`053ddbbd` 与 Worker 重建提交 `2f0605cc`）。V4 会话投影对工具输入设置 48 KiB 有界字节预算（`toolInputFinalMaxBytes` / `toolInputStreamingMaxBytes`），越界时经 Core 对原生 turn 执行熔断终止，避免大 `Write`/`Edit` 参数撑爆 16 MiB 帧并持续丢弃投影事件。模型失败分类将不支持模型快速失败为 400，并识别流中途 `Peer disconnected` 触发恢复，避免退避重试与 503 连锁冷却。
- 因 `49ba9e51` 修改共享 V4 协议，内置 OAuth Worker 按生成器重建并在独立 `chore(worker)` 提交中落地：产物 3151968 字节，git blob `02a56ccd…`，SHA-256 `6006faa0…`，连续两次重建与已提交产物一致，库存已同步。同步版本与供应链库存，提交前以 `--source=index`、提交后以 `--source=HEAD` 核验发行输入，并用附注标签 `v6.6.30` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 产物仓库保留 `ce6f426f`，只在其上追加本版 `public/` 刷新提交。推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致。

### v6.6.29 远控离线语言服务器组件解耦与增量复用（2026-12-17）

- 桌面版本从 `6.6.28` 更新至 `6.6.29`，源码基线为 `16a61f34`。远控将离线语言服务器拆分为独立内容寻址组件 `language-servers`，按 SHA-256 跨版本复用未变更组件并保留本机归档缓存；远端以单次批量 POSIX 探测替代逐项 `backend.exists` 校验；新增 6 路并发 HTTP Range 下载、预打包归档直传与大体积 `.cjs` Gzip 上传。同步更新远控开发清单布局说明与远控运行时资源 spec。
- 本版未改动内置 OAuth Worker、共享协议及供应链输入，两次重建与已提交产物一致（产物 3151902 字节，git blob `729d26e9…`，SHA-256 `13eed57f…`），无需另提生成物。同步版本与供应链库存，提交前以 `--source=index`、提交后以 `--source=HEAD` 核验发行输入，并用附注标签 `v6.6.29` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 产物仓库保留 `33164248`，只在其上追加本版 `public/` 刷新提交。推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致。

### v6.6.28 全平台差量更新并发 Range 加速（2026-12-17）

- 桌面版本从 `6.6.26` 更新至 `6.6.28`（按本轮指定版本号，跳过中间号），源码基线为 `2a1dfe61`。更新器新增全平台多路并发 Range 下载：相邻差量区间按 64 KiB 间隔合并、按 4 MiB 切分并以 6 路并发随机偏移落盘；整包下载对不小于 4 MiB 的文件先做首块 206 能力探测再并发下载，支持单分片瞬态重试、校验失败清理与 200 整包回退，覆盖 Windows NSIS、macOS DMG、Linux AppImage 及桌面离线直推网关包。
- 本版未改动内置 OAuth Worker、共享协议及供应链输入，两次重建与已提交产物一致（产物 3151902 字节，git blob `729d26e9…`，SHA-256 `13eed57f…`），无需另提生成物。同步版本与供应链库存，提交前以 `--source=index`、提交后以 `--source=HEAD` 核验发行输入，并用附注标签 `v6.6.28` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 产物仓库保留 `f0ff7ca2`（含更新源签名直链分级缓存、Isolate 热表与并发 302 单飞去重），只在其上追加本版 `public/` 刷新提交。推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致。

### v6.6.26 Git 单轮变更统计有界化（2026-12-17）

- 桌面版本从 `6.6.25` 更新至 `6.6.26`，源码基线为 `aa875565`。重构 Git 单轮变更统计：`Bash` 执行前只读采集状态与有界元数据指纹，不创建临时目录；执行后仅对小型文本变更惰性创建局部影子索引，大文件与媒体产物直接以元数据标记，并按仓库单飞互斥、超时/超规模熔断、当步清理临时目录，启动时后台回收陈旧目录。
- 本版未改动内置 OAuth Worker、共享协议及供应链输入，两次重建与已提交产物一致（产物 3151902 字节，git blob `729d26e9…`，SHA-256 `13eed57f…`），无需另提生成物。同步版本与供应链库存，提交前以 `--source=index`、提交后以 `--source=HEAD` 核验发行输入，并用附注标签 `v6.6.26` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 产物仓库保留 `3d532bec`，只在其上追加本版 `public/` 刷新提交。推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致。

### v6.6.25 数据目录迁移、会话冷恢复与内存预算（2026-12-17）

- 桌面版本从 `6.6.21` 更新至 `6.6.25`，源码基线为 `628a0c09`。迁移数据目录后，按项目标识分配独立的记忆恢复目录，并在新插件根下查找对应的安装副本。桌面与手机端在预热或冷恢复失败后保留已加载的历史记录，允许后续重试。
- 调整运行时内存预留和空闲进程回收策略。任务索引使用轻量的 `session/read` 投影，跳过工具输出、推理块和图片读取。回归比较的是合成会话的序列化字节数，不代表实际宿主堆峰值的降幅。
- 核对内置 OAuth Worker 两次重建结果、版本与供应链库存。按附注标签对应的提交连续构建两次生产版移动 Web，比对全部路径及 SHA-256，并检查无 source map。产物仓库以 `6f3228aa` 为基线，仅刷新 `public/`。推送后分别核对主分支、标签对象、解引用提交和产物分支。

### v6.6.21 自建远控中继网关与 LSP 平台兼容修复（2026-12-16）

- 桌面版本从 `6.6.20` 更新至 `6.6.21`，源码基线为 `425aef9a`。远控新增 Docker 自建纯中继网关，支持免 GitHub 边缘与离线更新、在途零中断热切换；补齐远控设备契约、平台能力与 IPC 通道类型。LSP 修复 6.6.20 审计五批问题（TS-Vue、Python、诊断与 Tailwind），加固 macOS APFS URI 归一化与区域无关的诊断排序，并关闭 macOS、Linux 在签名、发现、拆卸、路径与离线服务上的兼容缺口。
- 内置 OAuth Worker 随共享远控协议改动重建，连续两次重建与已提交产物一致（产物 3151835 字节，git blob `8f8379bf…`，SHA-256 `3a20956f…`），已在功能提交中提交并同步库存，本版无需另提生成物。同步版本与供应链库存，提交前以 `--source=index`、提交后以 `--source=HEAD` 核验发行输入，并用附注标签 `v6.6.21` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 产物仓库保留 `b2d78290`（含自建远控网关边缘更新清单代理、一键安装脚本与纯中继运行模式），只在其上追加本版 `public/` 刷新提交。推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致。

### v6.6.20 语言服务跨语言修复与技能/输入建议热更新（2026-12-16）

- 桌面版本从 `6.6.11` 更新至 `6.6.20`（按本轮指定版本号，跳过中间号），源码基线为 `8d9935c8`。修复跨文件诊断一致性、终态复核竞态与 TS/Vue/Python 重命名语义安全缺陷，统一 TS-Vue 跨语言覆盖、AST 链接导入、Vue 多文档与 Tailwind monorepo，拆分 edit-preview 纯内存差异块转换与协议查询编排；新增技能与使用模式全链路热更新及目录自动监听，支持空输入框按 Tab 主动请求下一步输入建议。
- 内置 OAuth Worker 随共享协议与技能类型改动重建，连续两次重建与已提交产物一致（产物 3150749 字节，git blob `204aa100…`，SHA-256 `5950c64f…`），已在功能提交中提交并同步库存，本版无需另提生成物。同步版本与供应链库存，提交前以 `--source=index`、提交后以 `--source=HEAD` 核验发行输入，并用附注标签 `v6.6.20` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 产物仓库保留 `732ba4e6`，只在其上追加本版 `public/` 刷新提交。推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致。

### v6.6.11 全平台增量更新加固与差量下载（2026-12-16）

- 桌面版本从 `6.6.10` 更新至 `6.6.11`，源码基线为 `250c30fc`。加固全平台增量更新：补全 Windows 差量基线计算、代理热刷新与恢复安装校验，隔离 BrowserView 分区数据，收紧网络策略与强制更新守卫，并完善更新缓存清理与运行时默认值。同步更新直连更新、缓存清理、移动远控 Worker 与官网下载相关说明。
- 本版未改动内置 OAuth Worker、共享协议及供应链输入，Worker 产物与库存哈希沿用上版，连续重建与已提交产物一致，无需另提生成物。同步版本与供应链库存，提交前以 `--source=index`、提交后以 `--source=HEAD` 核验发行输入，并用附注标签 `v6.6.11` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 产物仓库保留 `07afdb02`（含零拷贝流式差量下载代理、免配额目录聚合与移动端下载页），只在其上追加本版 `public/` 刷新提交。推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致。

### v6.6.10 子智能体方案库与输入建议、语言服务修复（2026-12-16）

- 桌面版本从 `6.6.9` 更新至 `6.6.10`，源码基线为 `fd61e3fa`。按项目隔离自定义角色与模型方案，合并团队及专属授权，统一子智能体选角规则并修复角色清理、方案作用域与工作树调度。修复长轮次、思考模型与后台切窗下下一步输入建议不生效的问题；改进移动端工作区实时摘要、逐层返回手势与设备名透传，并修复 LSP 软链接编译数据库、槽位淘汰工程根变化、授权复核交付过期结果、Rust 资格复查与 Hover 脱敏等问题。
- 内置 OAuth Worker 随共享协议与本版已提交输入重建，连续两次重建与已提交产物一致（产物 3150299 字节，git blob `ba0304e5…`），本版无需单独提交 Worker。同步版本与供应链库存，提交前以 `--source=index`、提交后以 `--source=HEAD` 核验发行输入，并用附注标签 `v6.6.10` 复核发行态。按标签源码连续两次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 产物仓库保留 `9543a0e6`，只在其上追加本版 `public/` 刷新提交。推送后分别核对主分支、标签对象、解引用提交与产物分支，并校验标签节点下本地工作区与各远端引用的 Git 哈希一致。

### v6.6.9 远控设备管理与离线语言服务（2026-12-15）

- 桌面版本从 `6.6.8` 更新至 `6.6.9`，源码基线为 `74c1e11a`。更新远控设备状态、重命名和手机断线恢复，核验服务地址切换时的接入 Key 与配对链接隔离。扩展离线语言服务、Vue 样式影响分析及分项查询结果说明。
- 按共享协议重建内置 OAuth Worker；为离线服务依赖 `@vscode/l10n@0.0.18` 补录微软 `l10n/v0.0.18` 的 MIT 原文，固定来源提交和 SHA-256，不扩大已登记的材料缺口。同步版本与供应链库存，核验发行输入和附注标签。按标签源码双次构建生产版移动 Web，逐项比较路径及 SHA-256，禁止包含 source map。
- 发行回归在无预构建声明时对照 Renderer 公共声明和 preload 实际导出项；远控工厂通过对象展开暴露的能力同样逐项核对，新增未声明项、遗漏或重复均应阻断发行。
- 产物仓库保留 `71641f1b` 与 `5cba85f5`，追加本版 public 刷新提交。推送后分别核对主分支、标签对象、解引用提交与产物分支。

### v6.6.8 移动端轻量配对与语言服务改进（2026-12-15）

- 桌面版本从 `6.6.7` 更新至 `6.6.8`，源码基线为 `0d2e289b`。移动端配对页延迟加载工作区，优化 Vue 语义工程加载、Rust 改名、C++ 成员和 Java 签名查询。
- 核对内置 OAuth Worker 两次重建结果与共享协议、库存及第三方声明。在发行提交上校验附注标签和发行输入，连续两次构建生产版移动 Web，要求路径和 SHA-256 逐项一致且不含 source map。
- 产物仓库保留 `4384c489` 的静态资源缓存策略，只刷新 `public/`。推送后分别核对两个仓库的 `main`、附注标签及其目标提交，并按 Git 文件属性比对两个工作区。

### v6.6.7 语言服务热更新与后台通知续接（2026-12-15）

- 桌面版本由 `6.6.6` 更新至 `6.6.7`，源码基线为 `7d9faa66`。改进语言服务配置热更新、长工具续接与后台通知恢复，修复票据到期计时、PDF 与二进制读取问题，并加强日志脱敏。
- 核验外部撤权期间的并发读取与后台轮次的重试边界，比对两次内置 OAuth Worker 重建结果与库存，校验版本与附注标签。
- 在标签对应源码上连续构建两次生产版移动 Web，要求路径和 SHA-256 逐项一致且无 source map。推送后核对主分支、标签及其目标、独立产物分支，并按 Git 属性重算工作区文件树。

### v6.6.6 Java 多模块索引、配置文件导航与会话恢复（2026-12-15）

- 桌面版本从 `6.5.1` 更新至 `6.6.6`，源码基线为 `60bed8c3`。增加内置 YAML/XML 语言服务，改进 Java 多模块导入、依赖检查和索引重建，完善批量查询、分页续读、上下文压缩预算及 Lemon Codex 会话恢复。
- 核验工具免审批边界、Java 源码与缓存隔离和 Maven 授权。比较内置 OAuth Worker 两次重建结果与提交内容，同步版本和供应链库存。
- 核验附注标签和发行输入，在标签对应源码上连续构建两次生产版移动 Web，逐项核对路径和 SHA-256，禁止包含 source map。推送后回查两个仓库的主分支、标签对象及目标提交，按 Git 文件属性重算工作区文件树。

### v6.5.1 跨轮缓存、语言服务与只读目录校验（2026-12-15）

- 桌面版本从 `6.5.0` 更新至 `6.5.1`，源码基线为 `eca173d7`。调整跨轮缓存键和上下文折叠，修复子智能体轮次收尾冲突，完善语言服务工程根定位、依赖监视、授权复核和悬停路径脱敏。
- 核验 Bash 与 BashBatch 的只读 Git 目录边界，比较两次内置 OAuth Worker 重建结果，按发行提交核验版本与供应链库存。
- 在附注标签对应的源码上连续构建两次生产版移动 Web，逐文件比对路径与 SHA-256，禁止包含 source map。推送后核对主仓库和产物仓库的 `main`、标签对象及目标提交，按 Git 属性比较两个工作区与对应提交树。

### v6.5.0 上下文压缩、语言服务与工具回传修复（2026-12-14）

- 桌面版本从 `6.4.8` 更新至 `6.5.0`，源码基线为 `86b39419`。收紧上下文压缩预算，减少历史大写入参数对模型输入的占用，完善工具选择传递、语言服务索引失效与路径脱敏，调整运行中子智能体的展示。
- 核验 MCP 工具错误日志不带回任意正文，确认 Lemon Codex 工具回传在建连失败与收到响应后读取失败时分别处理。比对两次内置 OAuth Worker 重建结果，同步版本及供应链库存。
- 核验附注标签和发行输入，在标签对应源码上双次构建生产版移动 Web，逐文件比较路径及 SHA-256，禁止包含 source map。推送后回查两仓库的 `main`、附注标签及其目标提交，按 Git 属性重算工作区文件树。

### v6.4.8 工作流语言服务与子智能体轮次收尾（2026-12-14）

- 桌面版本从 `6.4.7` 更新至 `6.4.8`，源码基线为 `ecb12950`。工作流子运行时按父会话的工具权限接入语言服务，改进子智能体达到轮次上限时的收尾与空输出处理，扩展只读模式允许的 Git 和文本检索参数。
- 比对内置 OAuth Worker 两次重建结果与已提交文件，核验版本、库存和附注标签。使用标签对应源码连续构建两次生产版移动 Web，要求文件路径和 SHA-256 逐项一致且无 source map。
- 推送后核对主仓库 `main`、`v6.4.8` 标签及其目标提交和产物仓库 `main`，按 Git 属性重算两个工作区的文件树并与各自提交树比较。

### v6.4.7 角色协作、子智能体执行边界与语言服务修复（2026-12-14）

- 桌面版本从 `6.4.6` 更新至 `6.4.7`，源码基线为 `bbf23070`。会话状态面板新增角色协作区，提供 10 个内置专业角色，支持角色导入导出和排序。完善子智能体只读限制、轮次预算、远端配置隔离和角色状态同步；修复语言服务文件监视、协议兼容、Rust 依赖复查及路径脱敏问题。CLI 打包按工作区包的公开导出生成子路径别名。
- 按发行提交核验版本与供应链库存，比较两次内置 OAuth Worker 重建结果与已提交文件。生产版移动 Web 在标签对应源码上构建两次，逐文件核对路径与 SHA-256，禁止包含 source map。
- 推送后回查主仓库 `main`、附注标签 `v6.4.7` 及其目标提交和产物仓库 `main`，按 Git 属性重算两个工作区的文件树，分别与对应提交树比较。

### v6.4.6 语言服务文件监视与协议兼容修复（2026-12-14）

- 桌面版本从 `6.4.5` 更新至 `6.4.6`，源码基线为 `b272dce3`。本版修复 Vue 和 Go 依赖变更后的语言服务索引更新，按目标端能力传递显式列号，完善 Rust 依赖复查、设置页状态同步和诊断文本路径脱敏。
- 两次重建内置 OAuth Worker，与已提交产物比对；同步版本和供应链库存，核验附注标签及发行输入。在标签对应的源码上连续构建两次生产版移动 Web，要求路径和 SHA-256 逐文件一致且无 source map。
- 推送后核对主仓库 `main`、`v6.4.6` 附注标签及目标提交、独立产物仓库 `main`，按 Git 属性重算两个工作区的文件树并与对应提交树比较。

### v6.4.5 语言服务查询与 Lemon Codex 会话恢复修复（2026-12-14）

- 桌面版本从 `6.4.4` 更新至 `6.4.5`，源码基线为 `fbb5ceab`。本版修复目录变更后的语言服务缓存失效、批量查询范围与符号定位问题，同步工作区语言服务状态及授权失败提示。Lemon Codex 调整失效线程恢复、冲突响应和原生连接超时与取消处理。
- 随 LSP 共享协议重建内置 OAuth Worker，更新版本和供应链库存。核对附注标签与发行输入，在对应提交上连续构建两次生产版移动 Web，要求文件路径及 SHA-256 一致且无 source map。
- 推送后核对主仓库 `main`、`v6.4.5` 标签对象及目标提交、独立产物仓库 `main`，按 Git 属性重算两个工作区的文件树并分别比较。

### v6.4.4 语言服务复用与批量查询修复（2026-12-14）

- 桌面版本从 `6.4.3` 更新至 `6.4.4`，源码基线为 `9f9e192b`。本版支持跨项目语言服务批量查询，调整查询预算与实例池容量，完善文件监视下的进程复用和失效处理，修复部分查询误报成功或空结果的问题，并更新 Java 诊断与语言服务设置。
- 按共享协议重建内置 OAuth Worker，同步版本与供应链库存。核验附注标签的目标提交和发行输入；生产版移动 Web 连续构建两次，要求文件路径和 SHA-256 一致且无 source map。
- 推送后核对主仓库 `main`、`v6.4.4` 标签对象及其目标提交、独立产物仓库 `main`，再按 Git 属性比较工作区与对应提交树。

### v6.4.3 供应商故障切换与语言服务批量查询（2026-12-14）

- 桌面版本从 `6.4.2` 更新至 `6.4.3`，源码基线为 `94c2a4af`。本版调整供应商代理与连接调度的响应式布局，完善多账号和多 API Key 的额度耗尽处理与候选切换；同一文件的批量语言服务查询复用文档打开和关闭，执行守护进程同步活跃缓存统计，补充 LSP 与 BashBatch 执行统计。
- 随共享中转协议的故障切换字段重建内置 OAuth Worker，同步根版本、供应链库存和必要声明。核对附注标签的提交树与发行输入；生产版手机 Web 连续构建两次，要求文件路径和 SHA-256 一致且无 source map。
- 推送后分别核对主仓库 `main`、`v6.4.3` 附注标签及其目标提交、独立的移动端产物提交；按 Git 属性逐文件比较本地工作区与标签树。

### v6.4.2 侧边栏运行指示器双星轻脉（2026-12-13）

- 桌面版本从 `6.3.8` 更新至 `6.4.2`（用户指定，跳过 `6.4.0`/`6.4.1`；本地与 `code` 远端均无这些标签），源码基线为 `4597b93b`。本版把侧边栏运行中任务的旋转图标改为双星轻脉指示器，新增 `SidebarRunningIndicator` 组件并接入分组任务行与普通任务行；窗口失焦但可见时保持动效，窗口隐藏、设置页遮挡与 `prefers-reduced-motion` 下停帧并保留清晰轮廓，同步更新渲染动画性能与工具提示失焦暂停测试。
- 内置 OAuth Worker 两次重建与已提交产物一致（本版改动不涉及 Worker 输入）。发行提交同步根版本和库存；按附注标签的提交树核验发行输入，连续构建两次生产版手机 Web，要求路径和 SHA-256 逐文件一致且无 source map。
- 推送后核对主仓库 `main` 与 `v6.4.2` 的目标提交、附注标签对象及产物提交，并校验标签节点下本地跟踪文件与远端内容哈希一致。

### v6.3.8 工具链扩展、多模态压缩与跨平台修复（2026-12-13）

- 桌面版本从 `6.3.6` 更新至 `6.3.8`（用户指定跳过 `6.3.7`，本地与 `code` 远端均无该标签），源码基线为 `6cb8aa53`。本版启用多文件原子补丁工具 ApplyPatch 并接入文件回退检查点，新增 Present 交付物工具与 Git 临时索引单轮变更统计；支持多模态历史图片滑窗卸载与切小窗口模型预压缩、子智能体 `fork_context` 复用父会话前缀 KV-Cache、后台任务 TaskOutput 增量字节游标与 Steer 提前唤醒、重复工具调用提醒器；增强系统环境 JDK/.NET 自动复用与托管 SDK 移除，裁剪 VFS Grep 超长行 IPC 载荷，落地 8 项仓库级工程技能与 oxlint 核心规则及 AST 指纹门禁。
- 同步修复跨平台 Host、远端部署、Protocol V4 冷合并与 CLI 运行时共 17 项缺陷，并为 OAuth 驱动引入同主机多会话并发与 lemon-codex 流/重放故障隔离。
- 内置 OAuth Worker 因 native 兼容补丁与 OAuth 改动重新生成，两次重建与已提交产物一致。发行提交同步根版本和库存；按附注标签的提交树核验发行输入，连续构建两次生产版手机 Web，要求路径和 SHA-256 逐文件一致且无 source map。
- 推送后核对主仓库 `main` 与 `v6.3.8` 的目标提交、附注标签对象及产物提交，并校验标签节点下本地跟踪文件与远端内容哈希一致。

### v6.3.6 工作流选模与运行卡前台动画修复（2026-12-13）

- 桌面版本从 `6.3.5` 更新至 `6.3.6`，源码基线为 `191cc8ee`。本版补齐工作流角色默认模型路由、审批画像透视与运行期选模能力，并同步动态工作流技能与运行时设置；同时豁免运行中任务执行卡的窗口失焦动画暂停，消除卡死错觉。
- 内置 OAuth Worker 因工作流选模改动重新生成，两次重建与已提交产物一致（vendor 输入未变）。发行提交同步根版本和库存；按附注标签的提交树核验发行输入，连续构建两次生产版手机 Web，要求路径和 SHA-256 逐文件一致且无 source map。
- 推送后核对主仓库 `main` 与 `v6.3.6` 的目标提交、附注标签对象及产物提交，并校验标签节点下本地跟踪文件与远端内容哈希一致。

### v6.3.5 动态工具指令补齐与密封组件构建修复（2026-12-13）

- 桌面版本从 `6.3.4` 更新至 `6.3.5`，源码基线为 `49795944`。本版为 Lemon Codex 客户端补齐动态工具宿主的受控可写指令并新增转发用例，同步更新密封组件与其安全测试；随后移除 `lcode-lemon-seal` 的全局 `CFLAGS` 注入，修复 Windows ARM64 下 clang 编译失败并补充对应测试。
- 内置 OAuth Worker 两次重建与已提交产物一致（本版改动不涉及 Worker 的 vendor 输入）。发行提交同步根版本和库存；按附注标签的提交树核验发行输入，连续构建两次生产版手机 Web，要求路径和 SHA-256 逐文件一致且无 source map。
- 推送后核对主仓库 `main` 与 `v6.3.5` 的目标提交、附注标签对象及产物提交，并校验标签节点下本地跟踪文件与远端内容哈希一致。

### v6.3.4 密封二进制编译机路径清理与许可来源更正（2026-12-13）

- 桌面版本从 `6.3.3` 更新至 `6.3.4`，源码基线为 `522e6ebd`。本版为内置 Lemon Codex 的原生密封运行时显式锁定 rustls 的 ring 后端，消除 aws-lc-sys 引入的 C `__FILE__` 编译机路径残留与额外 PE 导出符号，并在构建脚本补齐 C/Rust 路径裁剪标志；同时将 `magpie-codex-aeon` 许可来源更正为 `lemon-codex-x 0.1.0`，同步许可声明、内嵌插件注释与供应链清单。
- 内置 OAuth Worker 两次重建与已提交产物一致（本版改动不涉及 Worker 的 vendor 输入）。发行提交同步根版本和库存；按附注标签的提交树核验发行输入，连续构建两次生产版手机 Web，要求路径和 SHA-256 逐文件一致且无 source map。
- 推送后核对主仓库 `main` 与 `v6.3.4` 的目标提交、附注标签对象及产物提交，并校验标签节点下本地跟踪文件与远端内容哈希一致。

### v6.3.3 语言服务扩展、官网视觉与 Lemon 密封运行时（2026-12-13）

- 桌面版本从 `6.3.2` 更新至 `6.3.3`，源码基线为 `d1a85028`。本版新增内置 React 语言服务并把 Dart/Flutter 移为可选托管服务，重构语言服务设置为四功能标签页并支持多项目折叠与跨项目全局可用态，统一状态图标着色与快切授权；官网升级草木灰/暗夜黑视觉与 29 渠道目录，并为内置 Lemon Codex 插件引入独立原生密封运行时与抗逆向保护。
- 内置 OAuth Worker 两次重建与已提交产物一致（清单同步的变更来自已发布基线内的源码提交）。发行提交同步根版本和库存；按附注标签的提交树核验发行输入，连续构建两次生产版手机 Web，要求路径和 SHA-256 逐文件一致且无 source map。
- `cfworker-remote` 的 `main` 在上一版发布后已有官网视觉与图标缓存的并行提交，本版产物在其之上继续生成，提交前确认范围仅含本轮 `public/`。推送后核对主仓库 `main` 与 `v6.3.3` 的目标提交、附注标签对象及产物提交，并校验标签节点下本地跟踪文件与远端内容哈希一致。

### v6.3.2 设置重构、执行守护与语言服务热更新（2026-12-13）

- 桌面版本从 `6.3.1` 更新至 `6.3.2`，源码基线为 `89d8cce5`。本版重构设置页布局与多主题配色、抽取共享用量组件，实现执行守护的四阶弹性回收与工作区租约池、并行化 VFS 检索，并让语言服务自动跟随项目成员、支持符号导航与实时配置热更新；同时对齐 Lemon Codex 请求转发与工具续接。
- 内置 OAuth Worker 两次重建与已提交产物一致（清单同步的变更来自已发布基线内的源码提交）。发行提交同步根版本和库存；按附注标签的提交树核验发行输入，连续构建两次生产版手机 Web，要求路径和 SHA-256 逐文件一致且无 source map。
- 推送后核对主仓库 `main` 与 `v6.3.2` 的目标提交、附注标签对象及独立的 `cfworker-remote` 产物提交，并校验标签节点下本地跟踪文件与远端内容哈希一致。

### v6.3.1 语言服务、OAuth 渠道与桌面稳定性（2026-12-13）

- 桌面版本从 `6.3.0` 更新至 `6.3.1`，源码基线为 `c3e96ba0`。本版加入可信工作区语义导航和语言服务管理、可信本地 OAuth 插件导入与独立 Lemon Codex 渠道，修复浏览器视图迁移和会话启动失败时待执行消息丢失的问题。
- 内置 OAuth Worker 两次重建与已提交产物一致。发行提交同步根版本和库存；按附注标签的提交树核验发行输入，连续构建两次生产版手机 Web，要求路径和 SHA-256 逐文件一致且无 source map。
- 推送后核对主仓库 `main` 与 `v6.3.1` 的目标提交、附注标签对象及独立的 `cfworker-remote` 产物提交。

### v6.3.0 推理档位、OAuth 票据与 DMG 恢复发行（2026-12-12）

- 桌面版本由 `6.2.7` 更新为 `6.3.0`。发行基线为当前 `L-GO` HEAD `d5c2c58b`，在已发布 `v6.2.7`（`efb5c212`）之后并入 7 个提交：后台工作在执行卡片内折叠、OAuth 票据单调过期并安全续订未发送请求、桌面 DMG 在卷占用时局部恢复而不重跑签名与 ZIP、供应商模型恢复推理档位并上报被拒努力，以及空闲执行子进程回收规划。DMG 恢复方案见[macOS DMG 卸载占用恢复](#macos-dmg-卸载占用恢复2026-12-12)。
- 共享协议新增推理档位与 OAuth 票据过期相关字段，内置 OAuth Worker 按此输入连续重建两次并与工作区产物比对一致后同步库存。附注标签通过 `verify:release-state` 核验。手机 Web 从标签对应提交连续构建两次，逐文件比对 SHA-256 并检查无 source map。
- 依次推送 `git.lemon.vin` 的 `main`、`lemonllhon/Code` 的附注标签 `v6.3.0` 及其解引用提交、`cfworker-remote` 的 `main`。推送后回查各远端实际引用，校验标签节点下本地与远端哈希一致。

### v6.2.7 轮次中后台工作折叠（2026-12-12）

- 桌面版本由 `6.2.6` 更新为 `6.2.7`。发行基线在 `v6.2.6` 已发布提交 `ef59574c` 上并入对话修复提交 `8b07b32c`（cherry-pick 为 `a019cc84`）：两个提交同源且文件范围互不重叠，前者承接已发布的版本与 Worker、库存状态，后者让轮次进行中的后台工作留在执行卡片内折叠，并新增通知折叠用例。两路源码合并后无文件冲突。
- 本版不改共享协议和内置 OAuth Worker，附注标签通过 `verify:release-state` 核验。手机 Web 从标签对应提交连续构建两次，逐文件比对 SHA-256 并检查无 source map。
- 推送后回查 `git.lemon.vin` 的 `main`、`lemonllhon/Code` 的附注标签及其目标、`cfworker-remote` 的 `main`，逐项核对本地 Git 对象。

### v6.2.6 执行派发确认与部分搜索结果（2026-12-12）

- 桌面版本由 `6.2.5` 更新为 `6.2.6`，源码基线为 `ce81e7f7`。本版阻止已派发命令在断连后自动重放，区分「确认可回退」与「结果未知」，并保留部分搜索命中、在覆盖不全时省略全局总数。详见[lcode-execd 执行结果确认与部分搜索结果方案](./upstream-absorption-2026-12-12-deepseek-execd.md)。
- 共享协议新增 `supportsConfirmedBatch` 能力标记，内置 OAuth Worker 按此输入重建并同步库存。附注标签通过 `verify:release-state` 核验。手机 Web 从标签对应提交连续构建两次，逐文件比对 SHA-256 并检查无 source map。
- 推送后回查 `git.lemon.vin` 的 `main`、`lemonllhon/Code` 的附注标签及其目标、`cfworker-remote` 的 `main`，逐项核对本地 Git 对象。

### v6.2.5 供应商插件批次吸收（2026-12-12）

- 桌面版本由 `6.2.4` 更新为 `6.2.5`，源码基线为 `7584070e`。本版合并两批上游供应商插件吸收，覆盖 Cursor、AGY、WorkBuddy、Trae、Qoder、Kiro、MiniMax 等供应商的兼容、配额与授权流程，并同步内置 OAuth Worker、第三方声明与库存。
- 发行提交同步根 manifest 与库存，内嵌 Worker 与当前共享协议依赖一致，附注标签通过 `verify:release-state` 核验。手机 Web 从标签对应提交连续构建两次，逐文件比对 SHA-256 并检查无 source map。
- 推送后回查 `git.lemon.vin` 的 `main`、`lemonllhon/Code` 的附注标签及其目标、`cfworker-remote` 的 `main`，逐项核对本地 Git 对象。

### v6.2.4 子智能体模型流恢复（2026-12-11）

- 桌面版本由 `6.2.3` 更新为 `6.2.4`，源码基线为 `b41ce71e`。子智能体按既有重试预算和流恢复边界处理上游 HTTP/2 断流，最终失败时在会话卡片上显示简短原因。详见[子智能体模型流中断恢复方案](./subagent-model-stream-recovery.md)。
- 附注标签通过 `verify:release-state` 核验。手机 Web 从标签对应的提交连续构建两次，逐文件比对 SHA-256 并检查无 source map。
- 推送后回查主仓库 `main`、GitHub 附注标签及其目标、`cfworker-remote` 的 `main`，逐项核对本地 Git 对象。

### v6.2.3 项目提示词、协同规则与记忆整理（2026-12-11）

- 桌面版本由 `6.2.2` 更新为 `6.2.3`，源码基线为 `ba64407a`。`/learn` 通过各配置所有者审阅和调整项目提示词及规则，设置页分开管理项目协同规则和成员目录规则。`/memory` 可从当前会话整理项目记忆，支持审阅回退和压缩后保留的会话证据。
- 发行提交同步根 manifest、内置 OAuth Worker 与库存，附注标签通过 `verify:release-state` 核验。手机 Web 从标签提交树连续构建两次，逐文件比对 SHA-256 并检查无 source map。
- 依次推送 `git.lemon.vin` 的 `main`、`lemonllhon/Code` 的 `v6.2.3` 和 `cfworker-remote` 的 `main`。回查分支提交、附注标签对象、标签解引用提交及产物提交，并分别与本地对象比对。

### v6.2.2 斜杠命令与项目规则维护（2026-12-11）

- 桌面版本由 `6.2.1` 更新为 `6.2.2`，源码基线为 `03e33596`。本版新增 `/learn` 内置斜杠命令并本地化内置命令帮助，维护按成员与目录作用域的项目规则与指令文件，改进 memory 抽取请求的推理与恢复，并调整模型请求体推理字段的构造。
- 本版相对 `v6.2.1` 仅有一个 Rust 测试文件变化，`worker-source.ts`、两处 pnpm lockfile 与第三方声明均未改动；发行提交只更新版本、库存根 manifest 摘要与发行说明。附注标签指向通过 `verify:release-state` 的发行提交，手机 Web 从该提交树连续构建两次并逐文件比对。
- 发布后回查 `git.lemon.vin` 的 `main`、`lemonllhon/Code` 的附注标签及其目标，以及 `cfworker-remote` 的 `main`，核对各引用对应的本地对象。

### v6.2.1 模型流重试与后台压缩（2026-12-11）

- 桌面版本由 `6.2.0` 更新为 `6.2.1`，源码基线为 `a3cd97cf`。本版隔离模型流单次尝试的取消信号，在请求争用时让出后台压缩，并在构造 OpenAI Responses 请求时剔除其他供应商的推理内容。
- 发行提交需通过 `verify:release-state`。手机 Web 从该提交树连续构建两次，逐文件比对并检查 source map。
- 发布后回查 `git.lemon.vin` 的 `main`、`lemonllhon/Code` 的附注标签及其目标，以及 `cfworker-remote` 的 `main`，核对各引用对应的本地对象。

### v6.2.0 快速档位故障提示与发行回归稳定性（2026-12-11）

- 桌面版本由 `6.1.9` 更新为 `6.2.0`，源码基线为 `1312628d`。快速档位请求失败时保留用户选定的档位，由对话错误提示引导手动切换至默认档位。本版同时调整并发发行测试的超时设置，并保留失败的 BashBatch 末尾输出。
- 使用 `pnpm release:prepare --version=6.2.0 --stage` 同步根 manifest 与库存并核验暂存树。附注标签指向通过 `verify:release-state` 的发行提交。手机 Web 从该提交树执行两次生产构建，逐文件比对并检查 source map。
- 回查 `git.lemon.vin` 的 `main`、`lemonllhon/Code` 的附注标签及其目标，以及 `cfworker-remote` 的 `main`，核对源码和产物对应的本地提交。

### v6.1.9 模型同步与请求兼容性修复发行（2026-12-11）

- 桌面版本由 `6.1.8` 更新为 `6.1.9`，源码基线为 `135e25d5`。本版包含模型同步与连通性测试的推理参数重试、网关输出上限与评审专用模型过滤、速度档位恢复，以及请求重试成功后应用速度回退结果的修复。
- `pnpm release:prepare --version=6.1.9 --stage` 更新根 manifest 与发行库存，并核验暂存输入。发行提交应通过 `verify:release-state` 检查，生产 Web 产物以 `v6.1.9` 提交树为输入，连续两次构建逐文件一致，且不含 source map。
- 验收时核对 `git.lemon.vin` 的 `main` 与 `lemonllhon/Code` 的 `v6.1.9` 解引用提交一致，远端附注标签对象与本地一致，`cfworker-remote` 的 `main` 指向已验证的产物提交。

### v6.1.8 并行 VFS 遍历与多行 C/C++ 外部大纲发行（2026-12-10）

- 根 `package.json` 的桌面版本由 `6.1.7` 更新为 `6.1.8`。源码基线 `HEAD` 为 `b1631ce11388ed81b3be10cee31d4e119f87f2f6`，相对上一版发行提交 `v6.1.7^{}` 新增一个已提交变更 `b1631ce1 perf(execd,outline): parallel VFS tree walk, subpath narrowing, and multiline C/C++ external outlines`（12 文件，`+1275/-97`）：execd 并行 VFS 目录遍历、子路径收窄、多行 C/C++ 外部符号大纲（新增 `outline_cfamily.rs`），并更新 `specs/native-execution-daemon.md` 与 Rust/TS 配套测试。
- OAuth Worker 产物未受本版改动影响：本版发行前连续两次重建均为 `Embedded plugin worker: 3068480 bytes (unchanged)`，产物工作树干净（git blob `50b463cc`、SHA-256 `845af61b…`），本版无需单独提交 `worker-source.ts`。
- 库存输入为 3109 项、材料缺口 18。重生成库存仅根 manifest 的 `package.json` 摘要随版本变化；无 CRLF patch 污染（生成器已在 v6.1.4 修复）。`THIRD-PARTY-NOTICES.md` 未变化。
- 门禁（实际执行结果）：`pnpm typecheck`（8 GiB 堆）24/24 成功；`pnpm lint` 0 error（14/14 任务成功）；`pnpm architecture:check -- --changed` 0 violation（历史生产文件限额 414）；`pnpm test:remote-assets` 44/44 通过；`node scripts/licenses.mjs check` 通过（1685 实装包、26 构建依赖复核、18 项材料缺口仅作记录）；`cargo test --workspace` 与 `cargo clippy --workspace -- -D warnings` 通过（本版含 Rust 改动，已重点执行）；发行文件 `oxfmt --check` 通过。`pnpm test:release` 在排除用户要求保留的并行改动 `packages/desktop/scripts/cua-release-import.mjs`（该改动撤销 v6.1.4 的 macOS Helper 构建号 `% 65535 + 1` 映射）后为 222 pass / 0 fail / 2 skipped；包含该并行改动时因该映射断言失败（actual `65504.21758.31456` / expected `65505.21759.31457`），该改动不纳入发行提交，工作区原样保留。
- 版本与库存同步采用 `node scripts/prepare-release.mjs --version=6.1.8 --stage` 完成：版本更新、库存根 manifest 摘要同步、`oxfmt --check`、仅暂存三个发行文件并以 `--source=index` 核验；发行提交与附注 tag `v6.1.8` 生成后再用 `--source=HEAD` 与 `node scripts/verify-release-state.mjs --tag=v6.1.8 --version=6.1.8` 复核。
- 新建附注 tag `v6.1.8` 推送至 `code` remote 对应的 `lemonllhon/Code`。`cfworker-remote` 以 `LCODE_ENV=production` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA，只推送 `refs/heads/main`。另按用户要求把 `L-GO` 分支推送至 `origin`（`git.lemon.vin`）的 `main`。不向 `lemon-casino/LemonCode` 推送，不移动或覆盖既有 tag。

### v6.1.7 自适应 VFS 与原生 Glob/Grep/SymbolSearch 发行（2026-12-10）

- 根 `package.json` 的桌面版本由 `6.1.6` 更新为 `6.1.7`。源码基线 `HEAD` 为 `792ae8fc1d14240c144e55f5991bfea2e49cb2b3`，相对上一版发行提交 `v6.1.6^{}` 新增一个已提交变更 `792ae8fc feat(execd,tools): adaptive 128MiB VFS, native Glob/Grep/SymbolSearch, hybrid chains, and CR compaction`（43 文件，`+4501/-268`）：execd 自适应 128MiB 虚拟文件系统、原生 Glob/Grep/SymbolSearch 工具、混合链接与 CR 压缩，并更新 `specs/native-execution-daemon.md` 与配套测试。
- OAuth Worker 产物已在上一提交同步生成：本版发行前连续两次重建均为 `Embedded plugin worker: 3068480 bytes (unchanged)`，产物工作树干净（git blob `50b463cc`、SHA-256 `845af61b…`），本版无需单独提交 `worker-source.ts`。
- 库存输入为 3109 项、材料缺口 18（前序提交已同步 Worker 与其库存哈希，38 行差异属该提交范围）。本版重生成库存仅根 manifest 的 `package.json` 摘要随版本变化；无 CRLF patch 污染（生成器已在 v6.1.4 修复）。`THIRD-PARTY-NOTICES.md` 未变化。
- 门禁（实际执行结果）：`pnpm typecheck`（8 GiB 堆）24/24 成功；`pnpm lint` 0 error（14/14 任务成功）；`pnpm architecture:check -- --changed` 0 violation（历史生产文件限额 414）；`pnpm test:remote-assets` 44/44 通过；`node scripts/licenses.mjs check` 通过（1685 实装包、26 构建依赖复核、18 项材料缺口仅作记录）；`cargo test --workspace` 与 `cargo clippy --workspace -- -D warnings` 通过；发行文件 `oxfmt --check` 通过。`pnpm test:release` 在排除用户要求保留的并行改动 `packages/desktop/scripts/cua-release-import.mjs`（该改动撤销 v6.1.4 的 macOS Helper 构建号 `% 65535 + 1` 映射）后为 222 pass / 0 fail / 2 skipped；包含该并行改动时因该映射断言失败（actual `65504.21758.31456` / expected `65505.21759.31457`），该改动不纳入发行提交，工作区原样保留。
- 版本与库存同步采用 `node scripts/prepare-release.mjs --version=6.1.7 --stage` 完成：版本更新、库存根 manifest 摘要同步、`oxfmt --check`、仅暂存三个发行文件并以 `--source=index` 核验；发行提交与附注 tag `v6.1.7` 生成后再用 `--source=HEAD` 与 `node scripts/verify-release-state.mjs --tag=v6.1.7 --version=6.1.7` 复核。
- 新建附注 tag `v6.1.7` 推送至 `code` remote 对应的 `lemonllhon/Code`。`cfworker-remote` 以 `LCODE_ENV=production` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA，只推送 `refs/heads/main`。另按用户要求把 `L-GO` 分支推送至 `origin`（`git.lemon.vin`）的 `main`。不向 `lemon-casino/LemonCode` 推送，不移动或覆盖既有 tag。

### v6.1.6 全栈工具路由统一与后台自动提升发行（2026-12-10）

- 根 `package.json` 的桌面版本由 `6.1.5` 更新为 `6.1.6`。源码基线 `HEAD` 为 `195f0d4f70b4a06987bad7d4c4aa4d55fa59a2f0`，相对上一版发行提交 `v6.1.5^{}` 新增一个已提交变更 `195f0d4f perf(execd,tools): unify full-stack tool routing, auto-background promotion, and engine telemetry`（37 文件，`+1981/-200`）：统一 execd/CLI 全栈工具路由与后台自动提升、原生执行引擎遥测、`ripgrep` 二进制解析及 Bash/Git 运行时安全处理，并新增 `native-execution-daemon.md` spec 与配套测试。
- OAuth Worker 产物已在上一提交同步生成：本版发行前连续两次重建均为 `Embedded plugin worker: 3068427 bytes (unchanged)`，产物工作树干净（git blob `81104b00`、SHA-256 `8d4dd6ac…`），本版无需单独提交 `worker-source.ts`。
- 库存输入为 3109 项、材料缺口 18。重生成库存后唯一差异是根 manifest 的 `package.json` 摘要 `4b8d3f9191bb5bbd619ef0d10aa6633e9ba18cbd0de6ac332bc91531eab76c0d` → `a69eb6ce0896385f3bfe13e2bf857b412f361eadfeaaf1d50344c7a88f11ebe8`；worker 哈希未变、无 CRLF patch 摘要污染（生成器已在 v6.1.4 修复）。`THIRD-PARTY-NOTICES.md` 未变化。
- 门禁（实际执行结果）：`pnpm typecheck`（8 GiB 堆）24/24 成功；`pnpm lint` 0 error（14/14 任务成功）；`pnpm architecture:check -- --changed` 0 violation（历史生产文件限额 414）；`pnpm test:remote-assets` 44/44 通过；`node scripts/licenses.mjs check` 通过（1685 实装包、26 构建依赖复核、18 项材料缺口仅作记录）；`cargo test --workspace` 与 `cargo clippy --workspace -- -D warnings` 通过。`pnpm test:release` 在排除用户要求保留的并行改动 `packages/desktop/scripts/cua-release-import.mjs`（该改动撤销 v6.1.4 的 macOS Helper 构建号 `% 65535 + 1` 映射）后为 222 pass / 0 fail / 2 skipped；包含该并行改动时因该映射断言失败（actual `65504.21758.31456` / expected `65505.21759.31457`），该改动不纳入发行提交，工作区原样保留。
- 发行输入以提交对象为准：提交前 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交与附注 tag `v6.1.6` 生成后用 `--source=HEAD` 与 `node scripts/verify-release-state.mjs --tag=v6.1.6 --version=6.1.6` 复核。
- 新建附注 tag `v6.1.6` 推送至 `code` remote 对应的 `lemonllhon/Code`。`cfworker-remote` 以 `LCODE_ENV=production` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA，只推送 `refs/heads/main`。另按用户要求把 `L-GO` 分支推送至 `origin`（`git.lemon.vin`）的 `main`。不向 `lemon-casino/LemonCode` 推送，不移动或覆盖既有 tag。

### v6.1.5 会话删除、发送恢复与工作树重试用修复发行（2026-12-10）

- 根 `package.json` 的桌面版本由 `6.1.4` 更新为 `6.1.5`。源码基线 `HEAD` 为 `eeb47d4aad6591055ae148018255d9129d6ffa70`，相对上一版发行提交 `v6.1.4^{}`（`37c18342`）新增 3 个已提交变更：`391f89dc fix(ui): clear composer immediately on existing-session Enter submit without IME residue`、`b0c795cd feat(session): support single-task permanent deletion without affecting projects or worktrees`、`eeb47d4a fix(worktree): support cancelled worktree resume/delete, external worktree reuse, and empty tree click`。这些改动涉及 UI 发送/草稿恢复、归档任务永久删除和工作树复用恢复，均附带对应 spec 与测试。
- 本版用户请求原文为创建 v6.1.3 标签，但仓库已发行至 v6.1.4（本地与远端 `code` 仅有 `v6.1.4` tag，历史 `ffcd3679 release: v6.1.3` 已存在），构成版本倒退；经用户确认按“改发 v6.1.5”执行，即基于当前最新代码升版本并三路同步，不回退已有提交或 tag。
- OAuth Worker 产物随前序 UI 代码变化重生成：`worker-source.ts` 的 git blob 由 `ec34cd790008369639a4ec1e54a5eae0113ff0ff` 更新为本版产物（SHA-256 `5b4e048ad214eaf87248c5894d33d9e2d0f0e361c67d8b530bf4e094a8b8d138`，产物 3068381 字节，较上一版 3068222 字节增加 159 字节）。连续两次重建一致（第二次 `(unchanged)`），产物内无 64 位内嵌哈希引用变化，差异来自前序已提交的 UI 代码进入打包；按“生成产物应重建、勿手改”纳入本版提交。
- 库存输入为 3109 项（前序 cua-helper 解耦已由 3110 降为 3109）、材料缺口 18。重生成库存后差异仅两类：根 manifest 的 `package.json` 摘要 `ae35714f2fb16655fc05ca8ee9dd5f7a21250bc440023680b2225046c81ef518` → `4b8d3f9191bb5bbd619ef0d10aa6633e9ba18cbd0de6ac332bc91531eab76c0d`，以及 worker-source 哈希 `581264ad…` → `5b4e048a…` 及 18 处内嵌引用同步更新；不再出现旧版 CRLF patch 摘要污染（生成器已在 v6.1.4 修复）。`THIRD-PARTY-NOTICES.md` 未变化。
- 门禁（实际执行结果）：`pnpm typecheck`（8 GiB 堆）24/24 成功；`pnpm lint` 0 error（14/14 任务成功）；`pnpm architecture:check -- --changed` 0 violation（历史生产文件限额 414）；`pnpm test:remote-assets` 44/44 通过；`node scripts/licenses.mjs check` 通过（1685 实装包、26 构建依赖复核、18 项材料缺口仅作记录）；`cargo test --workspace` 与 `cargo clippy --workspace -- -D warnings` 通过。`pnpm test:release` 在排除用户要求保留的并行改动 `packages/desktop/scripts/cua-release-import.mjs`（该改动撤销 v6.1.4 的 macOS Helper 构建号 `% 65535 + 1` 映射）后为 222 pass / 0 fail / 2 skipped；包含该并行改动时因该映射断言失败（actual `65504.21758.31456` / expected `65505.21759.31457`），该改动不纳入发行提交，工作区原样保留。
- 发行输入以提交对象为准：提交前 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交与附注 tag `v6.1.5` 生成后用 `--source=HEAD` 与 `node scripts/verify-release-state.mjs --tag=v6.1.5 --version=6.1.5` 复核。
- 新建附注 tag `v6.1.5` 推送至 `code` remote 对应的 `lemonllhon/Code`。`cfworker-remote` 以 `LCODE_ENV=production` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA，只推送 `refs/heads/main`。另按用户要求把 `L-GO` 分支推送至 `origin`（`git.lemon.vin`）的 `main`。不向 `lemon-casino/LemonCode` 推送，不移动或覆盖既有 tag。

### v6.1.4 macOS Helper 构建号校验修复与 CLI/发行并发加速发行（2026-12-10）

- 根 `package.json` 的桌面版本由 `6.1.3` 更新为 `6.1.4`。源码基线 `HEAD` 为 `1316aebd`，相对上一版发行提交 `v6.1.3^{}`（`ffcd3679`）包含 2 个已提交变更：`419d49ca perf(cli,release): accelerate readonly Bash/Git concurrency, fix CRLF patch hashing and add prepare-release`、`1316aebd fix(desktop): align macOS Helper CFBundleVersion formula with cua-helper branch`。工作区仅保留无关并行改动 `apps/lcode-cli/packages/node-repl-host/dist-types/cua-broker.d.ts.map`，未纳入发行。
- 修复 `v6.1.3` macOS 双架构打包在 `afterPack:importCuaRelease` 阶段的 `macOS Helper runtime manifest identity mismatch`：`packages/desktop/scripts/cua-release-import.mjs` 的 `createMacCuaBuildVersion` 已与 `cua-helper` 分支统一为 `((uint16 % 65535) + 1)` 三段非零版本号映射并由固定向量单测锁定，继续复用线上已发布的 `cua-helper-v1.0.7` 六平台归档。
- 通过 `pnpm release:prepare --version=6.1.4 --format --stage` 增量同步根 manifest `package.json` 的 LF 摘要并完成发行文件 `oxfmt --check` 与暂存树 `verify-release-inputs --source=index` 核验（`3109 inputs verified; 18 recorded material gaps retained`）。
- 门禁验证：`pnpm typecheck` 通过、`pnpm lint` 0 warning/0 error、`pnpm architecture:check --changed` 0 violation（历史生产文件限额 414）、`pnpm test:release` 通过、`pnpm test:remote-assets` 44/44 通过、`node scripts/licenses.mjs check` 通过、`pnpm verify:pre-push` 通过。
- 发行提交与附注 tag `v6.1.4` 创建后，经 `node scripts/verify-release-inputs.mjs --source=HEAD` 与 `node scripts/verify-release-state.mjs --tag=v6.1.4 --version=6.1.4` 复核通过，随后将附注 tag `v6.1.4` 推送至 `code` remote（`lemonllhon/Code`）并回查远端 tag 对象与解引用提交哈希一致。

### v6.1.3 Computer Use Helper 独立分支解耦与六平台线上统一发行（2026-12-10）

- 根 `package.json` 的桌面版本由 `6.1.2` 更新为 `6.1.3`。源码基线 `HEAD` 为 `1a2d3d0d`，相对上一版发行提交 `v6.1.2^{}` 包含 3 个已提交变更：`572c8d76 feat(ui): introduce theme-adaptive unified execution card and fix Chromium thin scrollbar fallback`、`e4eb5644 refactor(cua): clean dead code, modularize lcode-cua and bump helper to 1.0.6`、`1a2d3d0d refactor(cua): decouple Helper to cua-helper branch and unify 6-platform online release 1.0.7`。工作区仅保留无关并行改动 `apps/lcode-cli/packages/node-repl-host/dist-types/cua-broker.d.ts.map`，未纳入发行。
- Computer Use Helper 已在独立 `cua-helper` 分支通过 `cua-helper-v1.0.7`（`dca75f42`）完成六平台（`darwin-arm64`、`darwin-x64`、`win32-x64`、`win32-arm64`、`linux-x64`、`linux-arm64`）构建、验签、冒烟并发布至 `lemonllhon/Code` GitHub Release（含 `cua-helper-release.json` `schemaVersion: 2` 收据）；桌面六平台构建统一经 `cua-helper-release-registry.mjs fetch` 拉取并校验线上归档原样嵌入，不再在桌面流水线重复编译 `build-cua-linux-addon` 或耦合主分支源码指纹。
- 版本升级后重生成库存，相对 `1a2d3d0d` 仅根 manifest `package.json` 摘要随版本字段更新一行（`3109 inputs verified; 18 recorded material gaps retained`）。
- 门禁验证：`pnpm typecheck` 通过、`pnpm lint` 0 warning/0 error、`pnpm architecture:check --changed` 0 violation（历史生产文件限额 414）、`pnpm test:release` 219 pass / 0 fail / 2 skipped、`pnpm test:remote-assets` 通过、`node scripts/licenses.mjs check` 通过、`pnpm verify:pre-push` 通过。
- 发行输入以提交对象为准：提交前 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交与附注 tag `v6.1.3` 生成后用 `node scripts/verify-release-inputs.mjs --source=HEAD` 与 `node scripts/verify-release-state.mjs --tag=v6.1.3 --version=6.1.3` 复核，随后将附注 tag `v6.1.3` 推送至 `code` remote（`lemonllhon/Code`）。

### v6.1.2 折叠直播尾巴与打包路径修复发行（2026-12-10）

- 根 `package.json` 的桌面版本由 `6.1.1` 更新为 `6.1.2`。源码基线 `HEAD` 为 `504cdece1cf061ca94d1d4023bb4e2d8cc8cbd06`，相对上一版发行提交 `v6.1.1^{}` 新增两个已提交的修复：`2473295e fix(packaging): align server-cli staging and koffi test fixture with plugins directory`、`504cdece fix(ui): remove folded live tail high-water lock and 3-line narration cap`。工作区仅保留一个无关并行改动 `apps/lcode-cli/packages/node-repl-host/dist-types/cua-broker.d.ts.map`，未纳入发行。
- OAuth Worker 产物未变化：`worker-source.ts` 的 git blob 仍为 `ec34cd790008369639a4ec1e54a5eae0113ff0ff`（SHA-256 `581264ad1805a702ee3ee06fa181b24a0438664cc29bf2899ddf9867dbb2f05e`，产物 3068222 字节）。发行前连续两次重建均为 `(unchanged)`，工作树中该产物干净，本版无需单独提交 Worker。
- 库存输入集合与第三方声明均未变化（`inputs` 仍为 3110 项、材料缺口 18，`THIRD-PARTY-NOTICES.md` 的 git blob 与字节哈希保持 `ea1cdba8` / `9f1d4d34…`）。版本升级后重生成库存，唯一实质差异是根 manifest 的 `package.json` 摘要 `5b42a3ec1b495b287cf0ec34824eddcd9106048c0ecf732f63f2f4b43d4ec17b` → `7114e2160db27b2d1aaa14aa73f8fc301ae6d3fe7116a4015a9f2d8345e21b47`；`copied` 区 `patches/@arms__rum-electron@0.0.3.patch` 生成器写出工作区 CRLF 摘要 `dc88933f…` 后恢复为 Git 对象字节哈希 `36855354…`。库存以提交对象为准，非 CRLF 工作区字节。
- 门禁（实际执行结果）：`pnpm typecheck`（8 GiB 堆）24/24 成功；`pnpm lint` 0 error（14/14 任务成功）；`pnpm architecture:check -- --changed` 0 violation（历史生产文件限额 421）；`pnpm test:release` 237 tests、234 pass、0 fail、3 skipped；`pnpm test:remote-assets` 44/44 通过；`node scripts/licenses.mjs check` 通过（1692 实装包、26 构建依赖复核、18 项材料缺口仅作记录）；`cargo test --workspace` 与 `cargo clippy --workspace -- -D warnings` 通过；发行文件 `oxfmt --check` 通过。
- 发行输入以提交对象为准：提交前 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交与附注 tag `v6.1.2` 生成后用 `--source=HEAD` 与 `node scripts/verify-release-state.mjs --tag=v6.1.2 --version=6.1.2` 复核；`--source=HEAD` 基线已显示 `3110 inputs verified; 18 recorded material gaps retained`。
- 新建附注 tag `v6.1.2` 推送至 `code` remote 对应的 `lemonllhon/Code`。`cfworker-remote` 以 `LCODE_ENV=production` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA，只推送 `refs/heads/main`。另按用户要求把 `L-GO` 分支推送至 `origin`（`git.lemon.vin`）的 `main`。不向 `lemon-casino/LemonCode` 推送，不移动或覆盖既有 tag。
- 验收：远端 tag 解引用后的 SHA 等于该 tag 指向的提交，`cfworker-remote` 的 `public` 聚合哈希与 tag 树构建产物一致，`origin/main` 指向发行提交。本版基线为两个上游修复提交（折叠直播尾巴稳定性与打包路径对齐），Worker 与库存/声明输入未受影响。

### v6.1.1 架构重组与死代码清理发行（2026-12-10）

- 根 `package.json` 的桌面版本由 `6.1.0` 更新为 `6.1.1`。源码基线 `HEAD` 为 `d3c50ce68637bbd520d9d9e3cc0760d1f1b543ec`，相对上一版发行提交 `v6.1.0^{}` 新增 4 个已提交的重构提交：`8e500244 refactor(ui): remove frontend dead code, unused exports and dependencies`、`68adef65 refactor(ui): restructure frontend directory architecture and normalize imports`、`4e06d0f0 refactor(backend): remove dead modules, zombie RPC methods, unused exports and cargo deps`、`d3c50ce6 refactor(backend): reorganize domain architecture, break runtime cycles and normalize imports`（合计 4710 文件，`+22067/-32317`）。这些是纯结构/清理改动，无新增产品行为；工作区仅保留一个无关并行改动 `apps/lcode-cli/packages/node-repl-host/dist-types/cua-broker.d.ts.map`，未纳入发行。
- OAuth Worker 产物在前序提交中已同步更新：`worker-source.ts` 的 git blob 由 `v6.1.0` 的 `1932247a382297174a88039467cc0b3f200c75a9` 变为 HEAD 的 `ec34cd790008369639a4ec1e54a5eae0113ff0ff`（SHA-256 `581264ad1805a702ee3ee06fa181b24a0438664cc29bf2899ddf9867dbb2f05e`，产物仍为 3068222 字节）。发行前连续两次重建均为 `(unchanged)`，工作树中该产物干净，确认前序提交已生成最终产物，本版无需单独提交 Worker。
- 前序重构同时更新了库存输入与第三方声明：`inputs` 由 3136 项降至 3110 项、材料缺口由 19 降至 18；`THIRD-PARTY-NOTICES.md` 由 1202 包版本 / 2043073 字节降至 1184 包版本 / 2028506 字节（工作区与 HEAD blob 均为 `ea1cdba8`）。版本升级后重生成声明与库存，输入总数仍为 3110、缺口 18、声明字节与哈希均未变化，库存唯一实质差异是根 manifest `package.json` 摘要 `bef90c5e…` → `5b42a3ec1b495b287cf0ec34824eddcd9106048c0ecf732f63f2f4b43d4ec17b`；`copied` 仍为 50 项，`patches/@arms__rum-electron@0.0.3.patch` 生成器写出工作区 CRLF 摘要 `dc88933f…` 后恢复为 Git 对象字节哈希 `36855354…`。库存以提交对象为准，非 CRLF 工作区字节。
- 门禁（实际执行结果）：`pnpm lint` 0 error（14/14 任务成功）；`pnpm typecheck`（8 GiB 堆）24/24 成功（重构后任务数变化）；`pnpm architecture:check -- --changed` 0 violation（历史生产文件限额 421）；`pnpm test:release` 237 tests、234 pass、0 fail、3 skipped；`pnpm test:remote-assets` 44/44 通过；`cargo test --workspace` 与 `cargo clippy --workspace -- -D warnings` 通过；`node scripts/licenses.mjs check` 通过（1692 实装包、26 构建依赖复核、18 项材料缺口仅作记录）；发行文件 `oxfmt --check` 通过。
- 发行输入以提交对象为准：提交前 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交与附注 tag `v6.1.1` 生成后用 `--source=HEAD` 与 `node scripts/verify-release-state.mjs --tag=v6.1.1 --version=6.1.1` 复核；`--source=HEAD` 基线已显示 `3110 inputs verified; 18 recorded material gaps retained`。
- 新建附注 tag `v6.1.1` 推送至 `code` remote 对应的 `lemonllhon/Code`。`cfworker-remote` 以 `LCODE_ENV=production` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA，只推送 `refs/heads/main`。另按用户要求把 `L-GO` 分支推送至 `origin`（`git.lemon.vin`）的 `main`。不向 `lemon-casino/LemonCode` 推送，不移动或覆盖既有 tag。
- 验收：远端 tag 解引用后的 SHA 等于该 tag 指向的提交，`cfworker-remote` 的 `public` 聚合哈希与 tag 树构建产物一致，`origin/main` 指向发行提交。本版基线为 4 个重构提交（架构重组、死代码/僵尸 RPC/未用导出与依赖清理），相对 v6.1.0 共 4710 文件变更，主要为路径与导入规范化；Worker 与库存/声明输入已在重构提交中同步，本版未再单独改动 Worker。

### v6.1.0 工具调用展示增强发行（2026-12-10）

- 根 `package.json` 的桌面版本由 `6.0.9` 更新为 `6.1.0`。源码基线 `HEAD` 为功能提交 `4d58f867fda22c08fb7edea86d0c12cf104e28c6`，相对上一版发行提交 `v6.0.9^{}` 新增 1 个提交 `4d58f867 feat(ui): unify tool call display with terminal command cards and git tool family`（27 文件，`+1256/-163`）：shared 工具身份注册表新增 `Git` 工具族，Shell/Git 统一终端命令卡片，内建工具（Memory/SessionHistory/ToolSearch/VideoInspect/Cron）专用渲染器先于 MCP 分流，只读与实时时间线共用身份呈现映射，长 token 行内代码断行与工作阶段旁白收敛，并补齐 spec 与测试。产品规则、状态所有者与验收场景见 `specs/tool-call-display-enhancement.md`。
- OAuth Worker 本版确实变化：`tool-identity.ts` 是 Worker 内嵌输入，重建 `worker-source.ts` 产物由 3068216 字节增至 3068222 字节，连续三次重建一致，工作区 blob `1932247a382297174a88039467cc0b3f200c75a9`（SHA-256 `99e1fdb9c24e9b96d9bb988a77ae69871e996aa738e4a868bb4f971cab709b85`）。功能提交已包含重建后的 `worker-source.ts`；本版无需再次单独提交 Worker。
- 基线 `verify-release-inputs --source=HEAD` 曾因功能提交的 Worker 变化提示重生成声明。版本升级后重生成库存：输入总数仍为 3136，除根 manifest `package.json` 摘要 `6cfc19be…` → `8ed01108dad934933b7396f7eddebd1af9e11f9d7cfbf9e25441833e782ff390` 外，Worker 条目及其内嵌引用由 `c3f341a9…` → `99e1fdb9…`，另有 4 个 UI 组件源摘要随功能改动更新；`patches/@arms__rum-electron@0.0.3.patch` 生成器写出工作区 CRLF 摘要 `dc88933f…` 后恢复为 Git 对象字节哈希 `36855354…`。`copied` 仍为 50 项，`THIRD-PARTY-NOTICES.md` 未变化（1202 包版本／50 复制组件／18 原生归档，2043073 字节，SHA-256 `82d9c5f3e38c9fb05ab9dc5eb68b2c073cc57818733cc4ff2f1d145d762cb03f`）。
- 门禁（实际执行结果）：`pnpm lint` 本版 0 error（14/14 任务成功，仅 1 项既有 warning）；`pnpm typecheck`（8 GiB 堆）27/27 成功；`pnpm architecture:check -- --changed` 0 violation；`pnpm test:release` 237 tests、234 pass、0 fail、3 skipped；`pnpm test:remote-assets` 44/44 通过；新增 UI 测试 `git.test.ts` 与 `conversationWorkCollapsibleSections.test.ts` 共 8/8 通过（以 `TSX_TSCONFIG_PATH=packages/ui/tsconfig.json` 解析别名）；`cargo test --workspace` 与 `cargo clippy --workspace -- -D warnings` 通过；`node scripts/licenses.mjs check` 通过（1711 实装包、26 构建依赖复核、19 项材料缺口仅作记录）；发行文件 `oxfmt --check` 通过。
- 发行输入以提交对象为准：提交前 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交与附注 tag `v6.1.0` 生成后用 `--source=HEAD` 与 `node scripts/verify-release-state.mjs --tag=v6.1.0 --version=6.1.0` 复核；不以 Windows CRLF 工作区字节为准。
- 新建附注 tag `v6.1.0`，推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`；`cfworker-remote` 以 `LCODE_ENV=production` 从 tag 提交树重建 `public`，提交信息记录源码 tag 信息，只推送 `refs/heads/main`；另按用户要求把 `L-GO` 分支推送至 `origin`（`git.lemon.vin`）的 `main`。不向 `lemon-casino/LemonCode` 推送，不移动或覆盖既有 tag。
- 验收：远端 tag 解引用后的 SHA 等于该 tag 指向的提交，`cfworker-remote` 的 `public` 聚合哈希与 tag 树构建产物一致，`origin/main` 指向发行提交；三路远端对象逐项回查一致。

### v6.0.9 子代理批处理水合与查询快照修复发行（2026-12-09）

- 根 `package.json` 的桌面版本由 `6.0.8` 更新为 `6.0.9`（用户选择新建版本，避免覆盖远端已存在的 `v6.0.7` tag）。源码基线 `HEAD` 为 `b3862b897004c12cd0d1d077975c75d96325d1c6`，相对上一版发行提交 `v6.0.8^{}` 新增 1 个源码提交：`b3862b89 fix(v4,subagent): keep batch hydration attached on TurnStarted, prevent read-query snapshot loops, and align child memory/coordinator tools`（12 文件，`+468/-38`），让 V4 TurnStarted 保留批处理水合、阻止只读查询快照循环，并对齐子代理记忆与协调器工具。主工作树无关未提交改动全部原样保留。
- 本版范围内 OAuth Worker 产物未变：`worker-source.ts` 在基线与重生成库存中均为 SHA-256 `c3f341a9b1c695b88b59ef828b2084254d89513e93a6f8003b50ac6d6fd718d6`（内嵌负载 3068216 字节）。本次提交未触及 Worker/vendor/声明输入；连续两次 `node scripts/build-auth-plugin-worker.mjs` 均输出 `(unchanged)`，本版无需单独提交 Worker。
- 基线 `verify-release-inputs --source=HEAD` 为 `3136 inputs verified; 19 recorded material gaps retained`。版本升级后重生成库存：输入总数仍为 3136，唯一实质变化是根 manifest `package.json` 哈希 `ca283f081157ef67bb4193eeb413b32cbb59195276667f89ec037eabb4faf54f` → `6cfc19bee6769386a94dde901ceae912b468751bdea84b3b5d5a7c5de71c803a`；`patches/@arms__rum-electron@0.0.3.patch` 在生成器写出工作区 CRLF 摘要 `dc88933f5ea4f4b902101d61f1ec3aa264962357ee456d70f597af8fea719e99` 后恢复为 Git 对象字节哈希 `36855354851ea495bc47a03340b0484ff62836b739cad56904b8a69f18e2ae97`。`copied` 仍为 50 项且无引用变化，`THIRD-PARTY-NOTICES.md` 未变化（1202 包版本／50 复制组件／18 原生归档，2043073 字节，SHA-256 `82d9c5f3e38c9fb05ab9dc5eb68b2c073cc57818733cc4ff2f1d145d762cb03f`）。
- 提交与门禁验证：`pnpm architecture:check -- --changed` 为 0 violation；`pnpm typecheck`（8 GiB 堆）27/27 成功；`pnpm test:release` 为 237 tests、234 pass、0 fail、3 skipped；`pnpm test:remote-assets` 44/44 通过；`cargo test --workspace` 与 `cargo clippy --workspace -- -D warnings` 在 `crates/lcode-execd` 下通过；`node scripts/licenses.mjs check` 通过（1711 个实装包、构建依赖复核 26 项、19 项材料缺口仅作记录）；发行相关文件 `oxfmt --check` 通过。全仓 `pnpm lint` 因工作区并行改动的测试文件 `packages/web/test/conversation-reading-preview.test.mjs` 超长（428 行 > 400）失败，与本次发行改动无关；发行相关文件单独检查通过。
- 发行输入以提交对象为准：提交前 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交与新建附注 tag `v6.0.9` 生成后用 `--source=HEAD` 与 `node scripts/verify-release-state.mjs --tag=v6.0.9 --version=6.0.9` 复核；不以 Windows CRLF 工作区字节为准。
- 新建附注 tag `v6.0.9`，推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`。`cfworker-remote` 以 `LCODE_ENV=production` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA，只推送 `refs/heads/main`。另按用户要求把 `L-GO` 分支推送至 `origin`（`git.lemon.vin`）的 `main`。不向 `lemon-casino/LemonCode` 推送，不移动或覆盖既有 tag。
- 验收：远端 tag 解引用后的 SHA 等于该 tag 指向的提交，`cfworker-remote` 的 `public` 聚合哈希与 tag 树构建产物一致，`origin/main` 指向发行提交。

### v6.0.8 原生执行与批处理边界修复发行（2026-12-09）

- 根 `package.json` 的桌面版本由 `6.0.7` 更新为 `6.0.8`（用户指定版本）。源码基线 `HEAD` 为 `a04e8d68d28b7dc7efccca73736d812223c643f1`，相对上一版发行提交 `v6.0.7^{}` 新增 4 个源码提交：`c211f29c fix(exec,shell): add BashBatch top-level timeout, mixed UTF-8/GB18030 line decoding, and Git Bash interop guidance`、`ef51eadf fix(exec,batch): preflight mutating builtin chains, preserve BashBatch stderr budget, and propagate project member workspaceRoot`、`56747d93 style(execd): apply rustfmt across lcode-execd workspace`、`a04e8d68 fix(search,batch): bound Grep JSON mega-lines around match offset, expand nested brace globs, and align BashBatch semantic exitCode=1`（44 文件，`+1626/-349`），补齐 BashBatch 顶层超时与混合编码解码、变更型内建链预检、Grep 巨型行边界与嵌套花括号 glob。主工作树无关未提交改动全部原样保留。
- 本版范围内 OAuth Worker 产物未变：`worker-source.ts` 在基线与重生成库存中均为 SHA-256 `c3f341a9b1c695b88b59ef828b2084254d89513e93a6f8003b50ac6d6fd718d6`（内嵌负载 3068216 字节）。上述 4 个提交未触及 Worker/vendor/声明输入；连续两次 `node scripts/build-auth-plugin-worker.mjs` 均输出 `(unchanged)`，本版无需单独提交 Worker。
- 基线 `verify-release-inputs --source=HEAD` 为 `3136 inputs verified; 19 recorded material gaps retained`。版本升级后重生成库存：输入总数仍为 3136，唯一实质变化是根 manifest `package.json` 哈希 `836399544ae7836ff519754079d4f39b2ae4612ae89c28a7d68d262f322eedec` → `ca283f081157ef67bb4193eeb413b32cbb59195276667f89ec037eabb4faf54f`；`patches/@arms__rum-electron@0.0.3.patch` 在生成器写出工作区 CRLF 摘要 `dc88933f5ea4f4b902101d61f1ec3aa264962357ee456d70f597af8fea719e99` 后恢复为 Git 对象字节哈希 `36855354851ea495bc47a03340b0484ff62836b739cad56904b8a69f18e2ae97`。`copied` 仍为 50 项且无引用变化，`THIRD-PARTY-NOTICES.md` 未变化（1202 包版本／50 复制组件／18 原生归档，2043073 字节，SHA-256 `82d9c5f3e38c9fb05ab9dc5eb68b2c073cc57818733cc4ff2f1d145d762cb03f`）。
- 提交与门禁验证：门禁命令及结果与 v6.0.7 发行一致（typecheck 27/27、架构 0 violation、`test:release` 234 pass/0 fail/3 skipped、`test:remote-assets` 44/44、licenses、cargo test/clippy、发行文件 `oxfmt --check` 均通过；全仓 `pnpm lint` 与 `pnpm fmt:check` 因工作区并行改动与既有格式问题失败，与本次发行改动无关）。
- 发行输入以提交对象为准：提交前 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交与新建附注 tag `v6.0.8` 生成后用 `--source=HEAD` 与 `node scripts/verify-release-state.mjs --tag=v6.0.8 --version=6.0.8` 复核；不以 Windows CRLF 工作区字节为准。
- 新建附注 tag `v6.0.8`，推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`。`cfworker-remote` 以 `LCODE_ENV=production` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA，只推送 `refs/heads/main`。另按用户要求把 `L-GO` 分支推送至 `origin`（`git.lemon.vin`）的 `main`。不向 `lemon-casino/LemonCode` 推送，不移动或覆盖既有 tag。
- 验收：远端 tag 解引用后的 SHA 等于该 tag 指向的提交，`cfworker-remote` 的 `public` 聚合哈希与 tag 树构建产物一致，`origin/main` 指向发行提交。

### v6.0.7 内存/执行边界修复发行（2026-12-09）

- 根 `package.json` 的桌面版本由 `6.0.6` 更新为 `6.0.7`（用户指定版本）。源码基线 `HEAD` 为 `3a47b42c6570aba859dfed6debc51353b8e2a0c8`，相对上一版发行提交 `v6.0.6^{}` 新增 1 个源码提交：`3a47b42c fix(memory,exec): align execd boundary fallback, memory VFS invalidation, and fenced review JSON parsing`，对齐 execd 边界回退、内存 VFS 失效与围栏审查 JSON 解析。主工作树无关未提交改动全部原样保留。
- 本版范围内 OAuth Worker 产物未变：`worker-source.ts` 在基线与重生成库存中均为 SHA-256 `c3f341a9b1c695b88b59ef828b2084254d89513e93a6f8003b50ac6d6fd718d6`（内嵌负载 3068216 字节）。干净发行树连续两次 `node scripts/build-auth-plugin-worker.mjs` 均输出 `(unchanged)`，本版无需单独提交 Worker。
- 基线 `verify-release-inputs --source=HEAD` 为 `3136 inputs verified; 19 recorded material gaps retained`。版本升级后重生成库存：输入总数仍为 3136，唯一变化是根 manifest `package.json` 哈希 `dff741f9de7e30df19e8a762625b7bb46789179cb28338465d75fe5b4fe99e3d` → `836399544ae7836ff519754079d4f39b2ae4612ae89c28a7d68d262f322eedec`；`patches/@arms__rum-electron@0.0.3.patch` 在生成器写出工作区 CRLF 摘要 `dc88933f5ea4f4b902101d61f1ec3aa264962357ee456d70f597af8fea719e99` 后恢复为 Git 对象字节哈希 `36855354851ea495bc47a03340b0484ff62836b739cad56904b8a69f18e2ae97`。`copied` 仍为 50 项且无引用变化，`THIRD-PARTY-NOTICES.md` 未变化（1202 包版本／50 复制组件／18 原生归档，2043073 字节，SHA-256 `82d9c5f3e38c9fb05ab9dc5eb68b2c073cc57818733cc4ff2f1d145d762cb03f`）。
- 提交与门禁验证：`pnpm architecture:check -- --changed` 为 0 violation；`pnpm typecheck`（8 GiB 堆）27/27 成功；`pnpm test:release` 为 237 tests、234 pass、0 fail、3 skipped；`pnpm test:remote-assets` 44/44 通过；`cargo test --workspace` 与 `cargo clippy --workspace -- -D warnings` 在 `crates/lcode-execd` 下通过；`node scripts/licenses.mjs check` 通过（1711 个实装包、构建依赖复核 26 项、19 项材料缺口仅作记录），发行相关文件 `oxfmt --check` 通过。全仓 `pnpm lint` 与 `pnpm fmt:check` 因工作区并行改动的测试文件 `packages/web/test/conversation-reading-preview.test.mjs` 超长（HEAD 已 402 行 > 400，工作区 440 行）与既有格式问题而失败，均与本次发行改动无关；发行相关文件单独检查通过。
- 发行输入以提交对象为准：提交前 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交与新建附注 tag `v6.0.7` 生成后用 `--source=HEAD` 与 `node scripts/verify-release-state.mjs --tag=v6.0.7 --version=6.0.7` 复核；不以 Windows CRLF 工作区字节为准。
- 新建附注 tag `v6.0.7`，推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`。`cfworker-remote` 以 `LCODE_ENV=production` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA，只推送 `refs/heads/main`。另按用户要求把 `L-GO` 分支推送至 `origin`（`git.lemon.vin`）的 `main`。不向 `lemon-casino/LemonCode` 推送，不移动或覆盖既有 tag。
- 验收：远端 tag 解引用后的 SHA 等于该 tag 指向的提交，`cfworker-remote` 的 `public` 聚合哈希与 tag 树构建产物一致，`origin/main` 指向发行提交。

### v6.0.6 集成终端 Shell 解耦发行（2026-12-09）

- 根 `package.json` 的桌面版本由 `6.0.5` 更新为 `6.0.6`（用户指定版本）。源码基线 `HEAD` 为 `5820c3db2fb36e70f575aa9285ec7803472ad668`，相对上一版发行提交 `v6.0.5^{}` 新增 2 个源码提交：`ffc23032 feat(terminal,agent,ui): decouple integrated terminal shell from Agent runtime and remove composer shell badge`、`5820c3db chore(ui): simplify integrated terminal shell setting description`（18 文件，`+59/-307`），把集成终端 shell 从 Agent runtime 解耦、移除 composer shell 徽标；`v6.0.3`/`v6.0.4` 发行提交此前已并入 `L-GO`，本版不重复引入。主工作树无关未提交改动全部原样保留。
- 本版范围内 OAuth Worker 产物未变：`worker-source.ts` 在基线与重生成库存中均为 SHA-256 `c3f341a9b1c695b88b59ef828b2084254d89513e93a6f8003b50ac6d6fd718d6`（内嵌负载 3068216 字节）。干净发行树连续两次 `node scripts/build-auth-plugin-worker.mjs` 均输出 `(unchanged)`，本版无需单独提交 Worker。
- 基线 `verify-release-inputs --source=HEAD` 为 `3136 inputs verified; 19 recorded material gaps retained`。版本升级后重生成库存：输入总数仍为 3136，唯一变化是根 manifest `package.json` 哈希 `64cdfd8c3428d3cbd73eb061a0af557384c21ff168e278a2973a971b32107cab` → `dff741f9de7e30df19e8a762625b7bb46789179cb28338465d75fe5b4fe99e3d`；`patches/@arms__rum-electron@0.0.3.patch` 在生成器写出工作区 CRLF 摘要 `dc88933f5ea4f4b902101d61f1ec3aa264962357ee456d70f597af8fea719e99` 后恢复为 Git 对象字节哈希 `36855354851ea495bc47a03340b0484ff62836b739cad56904b8a69f18e2ae97`。`copied` 仍为 50 项且无引用变化，`THIRD-PARTY-NOTICES.md` 未变化（1202 包版本／50 复制组件／18 原生归档，2043073 字节，SHA-256 `82d9c5f3e38c9fb05ab9dc5eb68b2c073cc57818733cc4ff2f1d145d762cb03f`）。
- 提交与门禁验证：全仓 `pnpm lint` 通过（0 error；`@lcode/core` 1 项既有 `unicorn(no-useless-fallback-in-spread)` warning）；`pnpm architecture:check -- --changed` 为 0 violation；`pnpm typecheck`（8 GiB 堆）27/27 成功；`pnpm test:release` 为 237 tests、234 pass、0 fail、3 skipped；`pnpm test:remote-assets` 44/44 通过；`cargo test --workspace` 与 `cargo clippy --workspace -- -D warnings` 在 `crates/lcode-execd` 下通过（0 警告）；`node scripts/licenses.mjs check` 通过（1711 个实装包、构建依赖复核 26 项、19 项材料缺口仅作记录），发行相关文件 `oxfmt --check` 通过。以上门禁在隔离并行工作区改动的纯发行树上执行。
- 发行输入以提交对象为准：提交前 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交与新建附注 tag `v6.0.6` 生成后用 `--source=HEAD` 与 `node scripts/verify-release-state.mjs --tag=v6.0.6 --version=6.0.6` 复核；不以 Windows CRLF 工作区字节为准。
- 新建附注 tag `v6.0.6`，推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`。`cfworker-remote` 以 `LCODE_ENV=production` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA，只推送 `refs/heads/main`。另按用户要求把 `L-GO` 分支推送至 `origin`（`git.lemon.vin`）的 `main`。不向 `lemon-casino/LemonCode` 推送，不移动或覆盖既有 tag。
- 验收：远端 tag 解引用后的 SHA 等于该 tag 指向的提交，`cfworker-remote` 的 `public` 聚合哈希与 tag 树构建产物一致，`origin/main` 指向发行提交。

### v6.0.5 原生执行缓存与上下文蒸馏工具发行（2026-12-09）

- 根 `package.json` 的桌面版本由 `5.4.0` 更新为 `6.0.5`（用户指定版本）。`v6.0.4` 的发行提交 `e81818c` 仅存在于独立 tag 树，未并入 `L-GO`；当前源码基线 `HEAD` 为 `f9299dbca40903fecd81268fb8d746e72f9402df`，相对 `491227fb` 新增 1 个提交：`f9299dbc feat(exec,ui,remote): add tree-sitter Outline cache, fast read-only Bash, build distiller, UI batch cards, and remote execd assets`（30 文件，`+1879/-301`；详见 [native-execution-daemon.md](native-execution-daemon.md)）。为避免丢失该源码增量，本版发行树以 `f9299dbc` 为源码基线，上一版发行记录随本 spec 一并保留；主工作树无关未提交改动全部原样保留。
- 本版范围内 OAuth Worker 产物未变：`worker-source.ts` 在基线与重生成库存中均为 SHA-256 `c3f341a9b1c695b88b59ef828b2084254d89513e93a6f8003b50ac6d6fd718d6`（内嵌负载 3068216 字节）。干净发行树连续两次 `node scripts/build-auth-plugin-worker.mjs` 均输出 `(unchanged)`，工作树保持干净，本版无需单独提交 Worker。
- 基线 `verify-release-inputs --source=HEAD` 为 `3136 inputs verified; 19 recorded material gaps retained`。版本升级后重生成库存：输入总数仍为 3136，根 manifest `package.json` 哈希 `22817f0b6eb11832881e265c5324af8ceb1731745f4418f9df22de3218615e1a` → `64cdfd8c3428d3cbd73eb061a0af557384c21ff168e278a2973a971b32107cab`；`patches/@arms__rum-electron@0.0.3.patch` 快照哈希 `dc88933f5ea4f4b902101d61f1ec3aa264962357ee456d70f597af8fea719e99` → `36855354851ea495bc47a03340b0484ff62836b739cad56904b8a69f18e2ae97`（以 Git 对象为准修正基线陈旧记录）；`copied` 的 Caveman `LICENSE` 在生成器写出工作区 CRLF 摘要 `5f762e73c89476e7abfa0e1a21888b991fa51688e0b53c262f63f65c4d4e87c8` 后恢复为 Git 对象 `94fe75d355887f84ee7eefca68e06d8d082a23dad47a8e1f58a94d98900edf5b`。`copied` 仍为 50 项且无引用变化，`THIRD-PARTY-NOTICES.md` 未变化（1202 包版本／50 复制组件／18 原生归档，2043073 字节，SHA-256 `82d9c5f3e38c9fb05ab9dc5eb68b2c073cc57818733cc4ff2f1d145d762cb03f`）。
- 提交与门禁验证：全仓 `pnpm lint` 通过（0 error；`@lcode/core` 1 项既有 `unicorn(no-useless-fallback-in-spread)` warning，`src/tool/registry.ts:169`）；`pnpm architecture:check -- --changed` 为 0 violation；`pnpm typecheck`（8 GiB 堆）27/27 成功；`pnpm test:release` 为 237 tests、234 pass、0 fail、3 skipped；`pnpm test:remote-assets` 44/44 通过；`cargo test --workspace` 在 `crates/lcode-execd` 下 14 passed / 0 failed，`cargo clippy --workspace -- -D warnings` 0 警告；`node scripts/licenses.mjs check` 通过（1711 个实装包、构建依赖复核 26 项、19 项材料缺口仅作记录），发行相关文件 `oxfmt --check` 通过。
- 发行输入以提交对象为准：提交前 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交与新建附注 tag `v6.0.5` 生成后用 `--source=HEAD` 与 `node scripts/verify-release-state.mjs --tag=v6.0.5 --version=6.0.5` 复核；不以 Windows CRLF 工作区字节为准。
- 新建附注 tag `v6.0.5`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`；不移动或覆盖既有 tag，不推送分支。`cfworker-remote` 以 `LCODE_ENV=production` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA，只推送 `refs/heads/main`；不向 `origin`（`git.lemon.vin`）或 `lemon-casino/LemonCode` 推送。
- 验收：远端 tag 解引用后的 SHA 等于该 tag 指向的提交，`cfworker-remote` 的 `public` 聚合哈希与 tag 树构建产物一致。

### v6.0.4 原生执行守护进程与上下文蒸馏工具发行（2026-12-09）

- 根 `package.json` 的桌面版本由 `5.4.0` 更新为 `6.0.4`（用户指定版本）。独立发行树基线为 `491227fbf9571135f8e55b42b4b438e634547461`，相对 `75d1c53a` 新增 2 个提交：`97bded6a fix(release): align unsigned updater contract test with runtime defaults helper`、`491227fb feat(exec,cli,desktop): add lcode-execd daemon, BashBatch, Outline, and OutputDistiller`（详见 [native-execution-daemon.md](native-execution-daemon.md)）。基线提交内容不在本版发行提交中重复引入；主工作树其余无关未提交改动全部原样保留。
- 本版范围内 OAuth Worker 产物已在基线 `491227fb` 同步更新：`worker-source.ts` 在基线与重生成库存中均为 SHA-256 `c3f341a9b1c695b88b59ef828b2084254d89513e93a6f8003b50ac6d6fd718d6`（内嵌负载 3068216 字节）。干净发行树连续两次 `node scripts/build-auth-plugin-worker.mjs` 均输出 `(unchanged)`，工作树保持干净，本版无需单独提交 Worker。
- 基线 `verify-release-inputs --source=HEAD` 为 `3136 inputs verified; 19 recorded material gaps retained`。版本升级后重生成库存：输入总数仍为 3136，唯一变化是根 manifest `package.json` 哈希 `22817f0b6eb11832881e265c5324af8ceb1731745f4418f9df22de3218615e1a` → `faf97f15bcd267f6ca26fda5065d5789e84549336c855dde86e9e6b65026fe00`；`copied` 仍为 50 项且无引用变化，`THIRD-PARTY-NOTICES.md` 未变化（1202 包版本／50 复制组件／18 原生归档，2043073 字节，SHA-256 `82d9c5f3e38c9fb05ab9dc5eb68b2c073cc57818733cc4ff2f1d145d762cb03f`）。
- 提交与门禁验证：全仓 `pnpm lint` 通过（0 error）、`pnpm architecture:check` 与 `--changed` 均 `0 violation`、`pnpm typecheck`（8 GiB 堆）全量通过、`pnpm test:release` 全量通过（0 失败）、`pnpm test:remote-assets` 44/44 通过、`cargo test --workspace` 11/11 通过且 `clippy -D warnings` 0 警告、`node scripts/licenses.mjs check` 通过（1711 个实装包、构建依赖复核 26 项、19 项材料缺口仅作记录），发行相关文件 `oxfmt --check` 通过。
- 发行输入以提交对象为准：提交前 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交与新建附注 tag `v6.0.4` 生成后用 `--source=HEAD` 与 `node scripts/verify-release-state.mjs --tag=v6.0.4 --version=6.0.4` 复核。

### v5.1.6 纯版本发行（2026-11-29）

- 根 `package.json` 的桌面版本由 `5.1.4` 更新为 `5.1.6`（用户指定版本，未请求 v5.1.5）。发行提交前的基线 `v5.1.4..HEAD` 含 2 个提交、26 个文件（`+647/-161`）：`f222a972` 区分复制完成与 Git 输入错误，`7beb1fbd` 适配 macOS 控制权限面板到 App Picker。上述提交内容不在本版发行提交中重复引入。本版只做版本、库存摘要、重生成 Worker 与 spec 更新，不把并行工作区改动纳入发行提交。
- 本版范围内 `package.json`、`third-party/inventory.json`、`THIRD-PARTY-NOTICES.md` 与 `worker-source.ts` 在 `v5.1.4..HEAD` 均无变化。OAuth Worker 产物在 HEAD 仍为 `b40b3bf8ade7e3760cf3c546f5e37b1499ce1377` blob；Vendor manifest 仍是 magpie-community/plugins @ `5d5d86e2251169e0f5c0fd7a884957ac2dbe184a`（18 个包），`worker.mjs`、patch 与构建脚本均未变。HEAD 干净工作树连续两次 `node scripts/build-auth-plugin-worker.mjs` 均得到同一 blob `06e6645750924c5f034f8eb465f742da3e30f8ef`（内嵌产物 3000717 字节、源文件 3038251 字节，文件 SHA-256 `c346c70c4a9abdb346d37b6e8cd6fda053b66d57770114947646ca89ec7d29a4`），与 HEAD 产物不同。差异是确定性的构建工具链 minify 标识符重写：内嵌负载长度一致、sha256 引用数量不变（0 条），Vendor 参考文件未变；按生成产物应重建、勿手改的规则，本版提交重生成 Worker，并由库存生成器同步其哈希。
- 基线 `verify-release-inputs --source=HEAD` 为 `3126 inputs verified; 19 recorded material gaps retained`。版本升级并重建 Worker 后重生成库存：根 manifest 摘要由 `f495c927df8045b8536e802a579a2a3da9f01f66d029ef4dcd5737b191a4b4e7` 变为 `e6ec2e7fab0983cdebdced3ab98543aa5554de340541a3828e3bfe438252824d`，Worker 条目由 `0cac5a79135ef824231579d71389347274ca04f74fad5545b564259c576a8f17` 变为 `c346c70c4a9abdb346d37b6e8cd6fda053b66d57770114947646ca89ec7d29a4`，输入数仍为 3126；`THIRD-PARTY-NOTICES.md` 未变化（1205 包版本／46 复制组件／18 原生归档，2043447 字节）。重生成后 `--source=index` 核验为 `3126 inputs verified; 19 recorded material gaps retained`。
- 基线新鲜度脚本在线取数时遇到 SSH 连接关闭。本地跟踪引用下 `L-GO` 相对 `origin/main` 为 `ahead 13 / behind 0`（阈值 50）。用户后续更正了推送目的地。原会话把更正当作新增目的地，仍将标签推送到原远端，并尝试了原计划之外的分支推送。分支推送因 SSH 连接关闭失败。补推原发行标签至新目的地也遇到相同错误。
- 提交内验证：`pnpm lint` 0 warning/0 error（根 5055 文件，CLI 14 个任务全部成功）；`pnpm architecture:check --changed` 0 violation（managed modules 6/24、legacy production file limits 440、baseline 0、new 0）；`pnpm fmt:check` 5900 文件格式正确；`pnpm typecheck`（8 GiB 堆）27 个任务全部成功；`pnpm test:release`（8 GiB 堆）通过，222 项中 219 项通过、3 项跳过、0 项失败；`pnpm verify:pre-push`（8 GiB 堆）通过（含 HEAD 发行输入核验 `3126 inputs verified; 19 recorded material gaps retained`、7 项前置测试 7/7 通过、Lint 0 warning/0 error 与架构 0 violation）。HEAD 干净工作树重生成库存后 `node scripts/licenses.mjs check` 通过（1714 个实装包、构建依赖复核 26 项；19 项材料缺口仅作记录）、`licenses.mjs notices` 为 1205 包版本／46 复制组件／18 原生归档（2043447 字节）；发行相关文件 `oxfmt --check` 通过。首次离线安装因 `--ignore-scripts` 缺少 Electron 运行时导致两项桌面测试失败，复制已锁定的 Electron 41.10.7 运行时并重跑后 `test:release` 全绿。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核，并按 tag 解引用后的提交对象核验库存哈希；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- 新建附注 tag `v5.1.6`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`；不移动或覆盖既有 tag。GitHub 侧按 tag 先、cfworker 后的顺序推送，该顺序不替代分支推送。
- cfworker-remote 以 `LCODE_ENV=production` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库推送使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v5.1.4 纯版本发行（2026-11-29）

- 根 `package.json` 的桌面版本由 `5.1.3` 更新为 `5.1.4`（用户指定版本）。发行提交前的基线 `v5.1.3..HEAD` 无新增提交，HEAD 仍为 `641e8a53ad5c964d233208726aab5c24c63e7a82`，本版只做版本与库存摘要更新，不把并行工作区改动纳入发行提交。
- 本版范围内没有触及发布输入：`package.json`、`third-party/inventory.json`、`THIRD-PARTY-NOTICES.md` 与 `worker-source.ts` 在 `v5.1.3..HEAD` 均无变化。OAuth Worker 产物仍是 HEAD 的 `b40b3bf8ade7e3760cf3c546f5e37b1499ce1377` blob，内嵌产物 3000717 字节、源文件 3038596 字节，库存记录 SHA-256 仍为 `0cac5a79135ef824231579d71389347274ca04f74fad5545b564259c576a8f17`。在 HEAD 干净工作树连续两次 `node scripts/build-auth-plugin-worker.mjs` 重建均得到同一 blob `b40b3bf8…`，工作树保持干净，本版无需单独提交 Worker。
- 基线 `verify-release-inputs --source=HEAD` 为 `3126 inputs verified; 19 recorded material gaps retained`。版本升级后重生成库存：根 manifest 摘要由 `6ae859db5e7315173665cde4de47bc6eb197a2b964c83d4107d201fca1155122` 变为 `f495c927df8045b8536e802a579a2a3da9f01f66d029ef4dcd5737b191a4b4e7`，Worker 条目与 SHA-256 `0cac5a79…` 保持不变，输入数仍为 3126；`THIRD-PARTY-NOTICES.md` 未变化（1205 包版本／46 复制组件／18 原生归档，2043447 字节）。重生成后 `--source=index` 核验为 `3126 inputs verified; 19 recorded material gaps retained`。
- 基线新鲜度脚本默认取数通过：`L-GO` 相对 `origin/main` 为 `ahead 10 / behind 0`（阈值 50）。cfworker-remote 远端 `refs/heads/main` 的初始探测遇到 `Failed to connect to github.com:443 after 21098 ms: Could not connect to server`；该远端为 GitHub 侧推送目标，推送前另行重试。本版未要求分支推送，`origin/main`（git.lemon.vin）不参与本版验收，不据此声称本版分支已推送。
- 提交内验证：主工作树 `pnpm lint` 0 warning/0 error（根 5053 文件，嵌套 CLI 各工作区亦为 0）；`pnpm architecture:check --changed` 0 violation（managed modules 6/24、legacy production file limits 440、baseline 0、new 0）；`pnpm fmt:check` 5897 文件格式正确；`pnpm typecheck`（8 GiB 堆）27 个任务全部成功；`pnpm test:release`（8 GiB 堆）通过，222 项中 219 项通过、3 项跳过、0 项失败；`pnpm verify:pre-push`（8 GiB 堆）通过（含 HEAD 发行输入核验 `3126 inputs verified; 19 recorded material gaps retained`、7 项前置测试 7/7 通过、Lint 0 warning/0 error 与架构 0 violation）。HEAD 干净工作树重生成库存后 `node scripts/licenses.mjs check` 通过（1714 个实装包、构建依赖复核 26 项；19 项材料缺口仅作记录）、`licenses.mjs notices` 为 1205 包版本／46 复制组件／18 原生归档（2043447 字节）；发行相关文件 `oxfmt --check` 通过（package.json、inventory，spec 亦在检查命令中）。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核，并按 tag 解引用后的提交对象核验库存哈希；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- 新建附注 tag `v5.1.4`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`；不移动或覆盖既有 tag。GitHub 侧按 tag 先、cfworker 后的顺序推送，该顺序不替代分支推送。
- cfworker-remote 以 `LCODE_ENV=production` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库推送使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v5.1.3 Computer Use Helper 与长会话冷启动修复发行（2026-11-29）

- 根 `package.json` 的桌面版本由 `5.1.2` 更新为 `5.1.3`（用户指定版本）。发行提交前的基线 `v5.1.2..HEAD` 包含 5 个提交、27 个文件（`+640/-164`）：`93fbce73` 与 `dab65c19` 修复 macOS Helper 重签名后的启动与图标，`620b49b9` 降低长会话冷打开的延迟与峰值内存，`c6845bd7` 合并该优化，`218f765d` 对齐 Linux 预检并隔离 Helper 启动参数。上述提交内容不在本版发行提交中重复引入。
- 本版范围内没有触及发布输入：`package.json`、`third-party/inventory.json`、`THIRD-PARTY-NOTICES.md` 与 `worker-source.ts` 在 `v5.1.2..HEAD` 均无变化。OAuth Worker 产物仍是 HEAD 的 `b40b3bf8ade7e3760cf3c546f5e37b1499ce1377` blob，内嵌产物 3000717 字节、源文件 3038596 字节，库存记录 SHA-256 仍为 `0cac5a79135ef824231579d71389347274ca04f74fad5545b564259c576a8f17`。在 HEAD 干净工作树连续两次 `node scripts/build-auth-plugin-worker.mjs` 重建均得到同一 blob `b40b3bf8…`，工作树保持干净，本版无需单独提交 Worker。
- 基线 `verify-release-inputs --source=HEAD` 为 `3126 inputs verified; 19 recorded material gaps retained`。版本升级后重生成库存：根 manifest 摘要由 `ac92658537352cd6be397946a771d5d963833d1f96fcfa09a436af0378d07fb5` 变为 `6ae859db5e7315173665cde4de47bc6eb197a2b964c83d4107d201fca1155122`，Worker 条目与 SHA-256 `0cac5a79…` 保持不变，输入数仍为 3126；`THIRD-PARTY-NOTICES.md` 未变化（1205 包版本／46 复制组件／18 原生归档，2043447 字节）。重生成后 `--source=index` 核验为 `3126 inputs verified; 19 recorded material gaps retained`。
- 基线新鲜度脚本默认取数通过：`L-GO` 相对 `origin/main` 为 `ahead 9 / behind 0`（阈值 50）。本版未要求分支推送，`origin/main`（git.lemon.vin）不参与本版验收，不据此声称本版分支已推送。
- 提交内验证：主工作树 `pnpm lint` 0 warning/0 error（根 5053 文件，嵌套 CLI 各工作区亦为 0）；`pnpm architecture:check --changed` 0 violation（managed modules 6/24、legacy production file limits 440、baseline 0、new 0）；`pnpm fmt:check` 5897 文件格式正确；`pnpm typecheck`（8 GiB 堆）27 个任务全部成功；`pnpm test:release`（8 GiB 堆）通过，222 项中 219 项通过、3 项跳过、0 项失败；`pnpm verify:pre-push`（8 GiB 堆）通过（含 HEAD 发行输入核验 `3126 inputs verified; 19 recorded material gaps retained`、7 项前置测试 7/7 通过、Lint 0 warning/0 error 与架构 0 violation）。HEAD 干净工作树重生成库存后 `node scripts/licenses.mjs check` 通过（1714 个实装包、构建依赖复核 26 项；19 项材料缺口仅作记录）、`licenses.mjs notices` 为 1205 包版本／46 复制组件／18 原生归档（2043447 字节）；发行相关文件 `oxfmt --check` 通过（package.json、inventory，spec 亦在检查命令中）。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核，并按 tag 解引用后的提交对象核验库存哈希；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- 新建附注 tag `v5.1.3`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`；不移动或覆盖既有 tag。GitHub 侧按 tag 先、cfworker 后的顺序推送，该顺序不替代分支推送。
- cfworker-remote 以 `LCODE_ENV=production` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库推送使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v5.1.2 工作区与 Issue 4 修复发行（2026-11-29）

- 根 `package.json` 的桌面版本由 `5.1.1` 更新为 `5.1.2`（用户指定版本）。发行提交前的基线 `v5.1.1..HEAD` 包含 3 个提交、157 个文件（`+3312/-1393`）：`dcc90b7e` 让工作树执行 honor 项目环境与执行集，`b45a3dcf` 加固 workspace 工具、RPC 准入和发行核验，`ff5f291f` 合并工作区与 Issue 4 修复。上述提交内容不在本版发行提交中重复引入。
- 本版范围内发布输入已随前序提交更新：`worker-source.ts` 的 HEAD blob 为 `b40b3bf8ade7e3760cf3c546f5e37b1499ce1377`（v5.1.1 为 `5b74f395…`），内嵌产物 3000717 字节、源文件 3038596 字节，库存记录的产物 SHA-256 为 `0cac5a79135ef824231579d71389347274ca04f74fad5545b564259c576a8f17`。`v5.1.1..HEAD` 的库存差异共 65 行，包含上述 Worker 条目、新增 RPC 输入与既有输入摘要更新，属于这 3 个提交的合法增量。在 HEAD 干净工作树连续两次 `node scripts/build-auth-plugin-worker.mjs` 重建均得到同一 blob `b40b3bf8…`，工作树保持干净，本版无需单独提交 Worker。
- 基线 `verify-release-inputs --source=HEAD` 为 `3126 inputs verified; 19 recorded material gaps retained`。版本升级后重生成库存：根 manifest 摘要由 `f30d0cfc3b780220f2e1a8b6609e548c14607bf9449f4a2187ce36c5d2b8ae58` 变为 `ac92658537352cd6be397946a771d5d963833d1f96fcfa09a436af0378d07fb5`，Worker 条目与 SHA-256 `0cac5a79…` 保持不变，输入数仍为 3126；`THIRD-PARTY-NOTICES.md` 未变化（1205 包版本／46 复制组件／18 原生归档，2043447 字节）。重生成后 `--source=index` 核验为 `3126 inputs verified; 19 recorded material gaps retained`。
- 基线新鲜度脚本的 `git fetch origin --prune` 与独立 `git ls-remote origin refs/heads/main` 均遇到 `Connection closed by 101.20.236.76 port 24`；随后以 `--no-fetch` 取得本地基线 `ahead 3 / behind 0`（`origin/main` 为 `53a4a3e2…`，用户先前单独要求推送过该分支）。本版未要求分支推送，`origin/main`（git.lemon.vin）不参与本版验收，不据此声称本版分支已推送。
- 提交内验证：主工作树 `pnpm lint` 0 warning/0 error（根 5052 文件，嵌套 CLI 各工作区亦为 0）；`pnpm architecture:check --changed` 0 violation（managed modules 6/24、legacy production file limits 440、baseline 0、new 0）；`pnpm fmt:check` 5896 文件格式正确；`pnpm typecheck`（8 GiB 堆）27 个任务全部成功；`pnpm test:release`（8 GiB 堆）通过，221 项中 218 项通过、3 项跳过、0 项失败；`pnpm verify:pre-push`（8 GiB 堆）通过（含 HEAD 发行输入核验 `3126 inputs verified; 19 recorded material gaps retained`、7 项前置测试、Lint 0 warning/0 error 与架构 0 violation）。HEAD 干净工作树重生成库存后 `node scripts/licenses.mjs check` 通过（1714 个实装包、构建依赖复核 26 项；19 项材料缺口仅作记录）、`licenses.mjs notices` 为 1205 包版本／46 复制组件／18 原生归档（2043447 字节）；发行相关文件 `oxfmt --check` 通过（package.json、inventory、spec）。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核，并按 tag 解引用后的提交对象核验库存哈希；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- 新建附注 tag `v5.1.2`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`；不移动或覆盖既有 tag。GitHub 侧按 tag 先、cfworker 后的顺序推送，该顺序不替代分支推送。
- cfworker-remote 以 `LCODE_ENV=production` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库推送使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v5.1.1 执行位置与 Shell 校验修复发行（2026-11-29）

- 根 `package.json` 的桌面版本由 `4.9.0` 更新为 `5.1.1`（用户指定版本）。发行提交前的基线 `v4.9.0..HEAD` 包含 2 个提交、34 个文件（`+770/-443`）：`d91801f1` 将已配置的 shell 校验延迟到实际执行时，`0c8788af` 仅展示当前可用的会话执行位置。上述提交内容不在本版发行提交中重复引入。
- 本版范围内没有触及发布输入：根 `package.json`、`third-party/inventory.json`、`THIRD-PARTY-NOTICES.md` 与 `worker-source.ts` 在 `v4.9.0..HEAD` 均无变化。OAuth Worker 产物仍是 HEAD 的 `5b74f395…` blob，内嵌产物 3000717 字节、源文件 3038596 字节，库存记录 SHA-256 仍为 `50b1a20b…`。在 HEAD 干净工作树连续两次 `node scripts/build-auth-plugin-worker.mjs` 重建均得到同一 blob `5b74f395…`，工作树保持干净，本版无需单独提交 Worker。
- 基线 `verify-release-inputs --source=HEAD` 为 `3125 inputs verified; 19 recorded material gaps retained`。版本升级后重生成库存：根 manifest 摘要由 `7669069b…` 变为 `e00cf2466f3e38cd4bf5c9316a98fd0c034de15fa9154d553d5346ecedbe6634`，Worker 条目与 SHA-256 `50b1a20b…` 保持不变，输入数仍为 3125；`THIRD-PARTY-NOTICES.md` 未变化（1205 包版本／46 复制组件／18 原生归档）。重生成后 `--source=index` 核验为 `3125 inputs verified; 19 recorded material gaps retained`。
- 基线新鲜度脚本的 `git fetch origin --prune` 遇到一次 SSH 连接超时；随后用独立 `git ls-remote origin refs/heads/main` 成功探测到与本地 `origin/main` 相同的 `ad06d680…`，并以 `--no-fetch` 取得本地基线 `ahead 156 / behind 0`。本版未要求分支推送，`origin/main`（git.lemon.vin）不参与本版验收，不据此声称分支已推送。
- 提交内验证：主工作树 `pnpm lint` 0 warning/0 error（5032 文件）；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5870 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm test:release`（8 GiB 堆）通过，221 项中 218 项通过、3 项跳过、0 项失败；`pnpm verify:pre-push`（8 GiB 堆）通过（含 HEAD 发行输入核验 `3125 inputs verified; 19 recorded material gaps retained`、7 项前置测试、Lint 0 warning/0 error 与架构 0 violation）。HEAD 干净工作树重生成库存后 `node scripts/licenses.mjs check` 通过（1705 个实装包、构建依赖复核 26 项；19 项材料缺口仅作记录）、`licenses.mjs notices` 为 1205 包版本／46 复制组件／18 原生归档；发行相关文件 `oxfmt --check` 通过（package.json、inventory、spec）。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核，并按 tag 解引用后的提交对象核验库存哈希；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- 新建附注 tag `v5.1.1`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`；不移动或覆盖既有 tag。GitHub 侧按 tag 先、cfworker 后的顺序推送，该顺序不替代分支推送。
- cfworker-remote 以 `LCODE_ENV=production` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库推送使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v4.9.0 上游吸收与 OAuth 适配发行（2026-11-29）

- 根 `package.json` 的桌面版本由 `4.8.7` 更新为 `4.9.0`（用户指定版本）。发行提交前的基线 `v4.8.7..HEAD` 包含 46 个提交、287 个文件（`+13282/-1964`）：前 45 个提交共 286 个文件（`+13278/-1963`），涵盖上游 Devin、ACP、WorkBuddy 与 Magpie/plugins 适配，以及附件、diff、工作流恢复和供应商图标等修复；发行门禁发现 `packages/lcode-cua/xa11y-producer.test.js` 在既有提交中留下格式问题，另以 `72b896c8…` 单独提交 oxfmt 修正（1 文件、`+4/-1`），该文件不在库存输入中，提交后 `--source=HEAD` 仍为 `3125 inputs verified; 19 recorded material gaps retained`。上述提交内容不在本版发行提交中重复引入。
- OAuth Worker 产物已随范围内提交更新：HEAD 的 `worker-source.ts` blob 为 `5b74f395…`（v4.8.7 为 `a794aa72…`），内嵌产物 3000717 字节、源文件 3038596 字节，库存中记录的产物 SHA-256 为 `50b1a20b…`。在 HEAD 干净工作树连续两次 `node scripts/build-auth-plugin-worker.mjs` 重建均得到同一 blob `5b74f395…`，工作树保持干净，说明前序提交已同步生成产物，本版无需单独提交 Worker。
- 基线 `verify-release-inputs --source=HEAD` 为 `3125 inputs verified; 19 recorded material gaps retained`。本版 `v4.8.7..HEAD` 已提交库存变更 300 行（含新增包版本、复制组件、原生归档引用及 Worker 条目），属于上述 45 个提交对应的合法输入增量。
- 版本升级后重生成库存：除根 manifest 摘要（`abf70790…` → `7669069b…`）外，还恢复了一条此前被中间提交遗漏的已安装许可文件：实装 `electron@41.10.7` 同时带有同内容的 `LICENSE` 与 `dist/LICENSE`（SHA-256 均为 `5154e165…`），v4.8.7 库存登记两项、当前 HEAD 只剩 `LICENSE`。重生成后 `THIRD-PARTY-NOTICES.md` 增加 `electron@41.10.7: dist/LICENSE` 一行，`noticesSha256` 更新为 `e322611a…`，包版本／复制组件／原生归档计数仍为 1205／46／18，输入数仍为 3125；`--source=index` 核验为 `3125 inputs verified; 19 recorded material gaps retained`。
- 基线新鲜度脚本的 `git fetch origin --prune` 遇到一次 SSH 连接超时；随后用独立 `git ls-remote origin refs/heads/main` 成功探测到与本地 `origin/main` 相同的 `ad06d680…`，并以 `--no-fetch` 取得本地基线 `ahead 152 / behind 0`。本版未要求分支推送，`origin/main`（git.lemon.vin）不参与本版验收，不据此声称分支已推送。
- 提交内验证：主工作树 `pnpm lint` 0 warning/0 error（5032 文件）；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5870 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm test:release`（8 GiB 堆）通过，221 项中 218 项通过、3 项跳过、0 项失败；`pnpm verify:pre-push`（8 GiB 堆）通过（含 HEAD 发行输入核验、7 项前置测试、Lint 0 warning/0 error 与架构 0 violation）。HEAD 干净工作树重生成库存后 `node scripts/licenses.mjs check` 通过（1705 个实装包、构建依赖复核 26 项；19 项材料缺口仅作记录）、`licenses.mjs notices` 为 1205 包版本／46 复制组件／18 原生归档；发行相关文件 `oxfmt --check` 通过（package.json、inventory、notices、spec）。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核，并按 tag 解引用后的提交对象核验库存哈希；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- 新建附注 tag `v4.9.0`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`；不移动或覆盖既有 tag。GitHub 侧按 tag 先、cfworker 后的顺序推送，该顺序不替代分支推送。
- cfworker-remote 以 `LCODE_ENV=production` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库推送使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v4.8.7 版本号发行（2026-11-28）

- 根 `package.json` 的桌面版本由 `4.8.3` 更新为 `4.8.7`（用户指定版本）。本版范围是纯版本号发行：`v4.8.3..HEAD` 为空，没有新增功能提交；当前 HEAD 仍为 `bdb5d37f…`（v4.8.3 发行提交）。
- OAuth Worker 产物未变化：`worker-source.ts` 的 HEAD blob 仍为 `a794aa72…`，内嵌产物 SHA-256 仍为 `021406a8…`，源文件 3023559 字节（内嵌 2985735 字节）。在 HEAD 干净工作树连续两次 `node scripts/build-auth-plugin-worker.mjs` 重建的 Git blob 均为 `a794aa72…`，工作树保持干净，说明上一版提交已同步产物，本版无需单独提交 Worker。
- 版本升级后重生成库存：`v4.8.3..HEAD` 库存差异为 0；本次重生成后库存差异仅根 manifest 摘要随版本字段变化一行（由 `dae7834b…` 变为 `abf70790…`），Worker 条目与内嵌 `sha256` 引用保持不变。基线 `verify-release-inputs --source=HEAD` 为 `3119 inputs verified; 19 recorded material gaps retained`；干净工作树重生成后 `licenses.mjs notices` 为 1205 包版本／46 复制组件／18 原生归档，`--source=index` 核验为 `3119 inputs verified; 19 recorded material gaps retained`。
- 提交内验证：主工作树 `pnpm lint` 0 warning/0 error（5009 文件）；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5833 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm test:release`（8 GiB 堆）通过，221 项中 218 项通过、3 项跳过、0 项失败；`pnpm verify:pre-push`（8 GiB 堆）通过（含 HEAD 发行输入核验、Lint 与架构检查）。HEAD 干净工作树重生成库存后 `node scripts/licenses.mjs check` 通过（1705 个实装包、构建依赖复核 26 项；19 项材料缺口仅作记录）、`licenses.mjs notices` 为 1205 包版本／46 复制组件／18 原生归档；发行相关文件 `oxfmt --check` 通过（package.json、inventory、spec）。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核，并按 tag 解引用后的提交对象核验库存哈希；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- 新建附注 tag `v4.8.7`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`；不移动或覆盖既有 tag。GitHub 侧按 tag 先、cfworker 后的顺序推送，该顺序不替代分支推送。本版未要求分支推送，`origin/main`（git.lemon.vin）不参与本版验收；基线新鲜度脚本默认取数通过（ahead 106 / behind 0），不据此声称分支已推送。
- cfworker-remote 以 `LCODE_ENV=production` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库推送使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v4.8.3 工具结果预算与 WorkBuddy 额度准入发行（2026-11-28）

- 根 `package.json` 的桌面版本由 `4.8.2` 更新为 `4.8.3`（用户指定版本）。
- 发行包含 `v4.8.2` 之后、尚未推送到 `origin/main` 的全部 6 个提交（范围合计 49 文件、+661/-267）：`b51116cc` 限制工具发现结果且不拒绝超大请求，`424526bb` 停止两条 WorkBuddy 通道的周期性配额失败重试，`c480ecd9` 修复分项积分误判额度耗尽，`15fc1d86` 合并额度准入修复，`1c22d5a4` 在执行前限制只读工具结果大小，`a56f8191` 简化会话打开并按需披露工作诊断。
- 本版范围已改写 OAuth Worker 产物：`worker-source.ts` 的 HEAD blob 由 `v4.8.2` 的 `27bfdb26…` 变为 `a794aa72…`，对应内嵌产物 SHA-256 由 `42e7007e…` 变为 `021406a8…`，源文件 3023559 字节（内嵌 2985735 字节）；`v4.8.2..HEAD` 库存差异共 19 行，全部是该产物条目与内嵌 `sha256` 引用的同步更新，已随前序提交入库。工作区另有并行会话留下的 `worker-source.ts`（`46b79e7a…`）与 `third-party/inventory.json` 未提交改动，发行提交与 tag 均不触碰；发行库存从干净提交树重生成，工作区该文件的并行改动在暂存后原样恢复保留。基线 `verify-release-inputs --source=HEAD` 为 `3119 inputs verified; 19 recorded material gaps retained`。在 HEAD 干净工作树连续两次 `node scripts/build-auth-plugin-worker.mjs` 重建的 Git blob 均为 `a794aa72…`、SHA-256 均为 `021406a8…`，与提交对象一致且工作树保持干净，说明前序提交已同步生成产物，本版无需单独提交 Worker。
- 版本升级后重生成库存：前序提交已同步 Worker 产物及其内嵌引用，因此预期除根 manifest 摘要随版本字段变化一行外无额外差异；若出现其他差异须先定位到具体产物与内嵌引用再判断。
- 提交内验证：主工作树 `pnpm lint` 0 warning/0 error（5009 文件）；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5833 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm test:release`（8 GiB 堆）通过，221 项中 218 项通过、3 项跳过、0 项失败；`pnpm verify:pre-push`（8 GiB 堆）通过（含 HEAD 发行输入核验、Lint 与架构检查）。HEAD 干净工作树重生成库存后 `node scripts/licenses.mjs check` 通过（1705 个实装包、构建依赖复核 26 项；19 项材料缺口仅作记录）、`licenses.mjs notices` 为 1205 包版本／46 复制组件／18 原生归档。干净工作树库存差异仅根 manifest 摘要一行（由 `6ae98cd4…` 变为 `dae7834b…`），与前序已同步的 Worker 产物及版本字段变化一致；发行相关文件 `oxfmt --check` 通过。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核，并按 tag 解引用后的提交对象核验库存哈希；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- 新建附注 tag `v4.8.3`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`；不移动或覆盖既有 tag。GitHub 侧按 tag 先、cfworker 后的顺序推送，该顺序不替代分支推送。本版未要求分支推送，`origin/main`（git.lemon.vin）不参与本版验收；基线新鲜度脚本默认取数通过（ahead 105 / behind 0），不据此声称分支已推送。
- cfworker-remote 以 `LCODE_ENV=production` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库推送使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v4.8.2 长会话索引预览与实时进度发行（2026-11-28）

- 根 `package.json` 的桌面版本由 `4.8.1` 更新为 `4.8.2`（用户指定版本）。
- 发行包含 `v4.8.1` 之后、尚未推送到 `origin/main` 的全部 3 个提交（范围合计 38 文件、+1244/-165）：`0910a65d` 规划以已验证进度组织工作历史，`b633ceb1` 定义由观察到的工具状态生成实时进度，`7988690a` 以索引读取预览和分组进度恢复长会话。
- 本版范围已改写 OAuth Worker 产物：`worker-source.ts` 的 HEAD blob 由 `v4.8.1` 的 `c683b541…` 变为 `27bfdb26…`，对应内嵌产物 SHA-256 由 `f5f276c1…` 变为 `42e7007e…`；`v4.8.1..HEAD` 库存差异共 38 行，全部是该产物条目与内嵌 `sha256` 引用的同步更新，已随前序提交入库。工作区另有并行会话留下的 `worker-source.ts`（`e46c7d2f…`）与 `third-party/inventory.json` 未提交改动，发行提交与 tag 均不触碰；发行库存从干净提交树重生成，工作区该文件的并行改动在暂存后原样恢复保留。基线 `verify-release-inputs --source=HEAD` 为 `3119 inputs verified; 19 recorded material gaps retained`。在 HEAD 干净工作树连续两次 `node scripts/build-auth-plugin-worker.mjs` 重建的 Git blob 均为 `27bfdb26…`、SHA-256 均为 `42e7007e…`，源文件 3023405 字节（内嵌 2985581 字节），与提交对象一致且工作树保持干净，说明前序提交已同步生成产物，本版无需单独提交 Worker。
- 版本升级后重生成库存：前序提交已同步 Worker 产物及其内嵌引用，因此预期除根 manifest 摘要随版本字段变化一行外无额外差异；若出现其他差异须先定位到具体产物与内嵌引用再判断。
- 提交内验证：主工作树 `pnpm lint` 0 warning/0 error（5010 文件）；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5834 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm test:release`（8 GiB 堆）通过，221 项中 218 项通过、3 项跳过、0 项失败；`pnpm verify:pre-push`（8 GiB 堆）通过（含 Lint 与架构检查）。在 HEAD 干净工作树重生成库存后 `node scripts/licenses.mjs check` 通过（1714 个实装包、构建依赖复核 26 项；19 项材料缺口仅作记录）、`licenses.mjs notices` 为 1205 包版本／46 复制组件／18 原生归档。干净工作树库存差异仅根 manifest 摘要一行（由 `4380fe81…` 变为 `6ae98cd4…`），与前序已同步的 Worker 产物及版本字段变化一致；发行相关文件 `oxfmt --check` 通过。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核，并按 tag 解引用后的提交对象核验库存哈希；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- 新建附注 tag `v4.8.2`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`；不移动或覆盖既有 tag。GitHub 侧按 tag 先、cfworker 后的顺序推送，该顺序不替代分支推送。本版未要求分支推送，`origin/main`（git.lemon.vin）不参与本版验收；基线新鲜度脚本默认取数通过（ahead 98 / behind 0），不据此声称分支已推送。
- cfworker-remote 以 `LCODE_ENV=production` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库推送使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v4.8.1 工作流续接与市场插件恢复发行（2026-11-28）

- 根 `package.json` 的桌面版本由 `4.7.1` 更新为 `4.8.1`（用户指定的跨版本升级）。
- 发行包含 `v4.7.1` 之后、尚未推送到 `origin/main` 的全部 3 个提交（范围合计 47 文件、+1381/-329）：`9e7b51c4` 审计工作流续接与恢复边界，`07564fa6` 重新添加市场时恢复被移除条目，`0c83ed6f` 保留续接结果并恢复可持久化交接。
- 本版范围未改写 OAuth Worker 产物：`worker-source.ts` 的 HEAD blob 与 `v4.7.1` 同为 `c683b541…`。工作区另有并行会话留下的该产物本地修改（`81c79f15…`），发行提交与 tag 均不触碰，保留原样。范围 `v4.7.1..HEAD` 的库存差异为空；基线 `verify-release-inputs --source=HEAD` 为 `3119 inputs verified; 19 recorded material gaps retained`。在 HEAD 干净工作树连续两次 `node scripts/build-auth-plugin-worker.mjs` 重建的 Git blob 均为 `c683b541…`、SHA-256 均为 `f5f276c1…`，源文件 3023246 字节（内嵌 2985422 字节），与提交对象一致且工作树保持干净，说明前序提交已同步生成产物，本版无需单独提交 Worker。
- 版本升级后重生成库存：若除根 manifest 摘要随版本字段变化一行外出现额外差异，须先定位到具体产物与内嵌引用再判断。本版预期库存只变更根 manifest 摘要一行。
- 提交内验证：主工作树 `pnpm lint` 0 warning/0 error（5001 文件）；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5824 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm verify:pre-push`（8 GiB 堆）通过（含 Lint 与架构检查）。`pnpm test:release`（8 GiB 堆）有 1 项失败：`release notice baseline permits only the explicitly recorded unresolved set`，原因是并行会话留下未提交的 `packages/provider-node/src/provider-auth/plugins/vendor-agy-patch.mjs` 改动改变了第三方输入哈希；该文件不在本版发行提交与 tag 中，按要求保持原样未动。在 HEAD 干净工作树重生成库存后 `node scripts/licenses.mjs check` 通过（1714 个实装包、构建依赖复核 26 项；19 项材料缺口仅作记录）、`licenses.mjs notices` 为 1205 包版本／46 复制组件／18 原生归档；发行相关文件 `oxfmt --check` 通过。干净工作树库存差异仅根 manifest 摘要一行（由 `4ed63fc5…` 变为 `4380fe81…`），与版本字段变化一致。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核，并按 tag 解引用后的提交对象核验库存哈希；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- 新建附注 tag `v4.8.1`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`；不移动或覆盖既有 tag。GitHub 侧按 tag 先、cfworker 后的顺序推送，该顺序不替代分支推送。本版未要求分支推送，`origin/main`（git.lemon.vin）不参与本版验收；基线新鲜度脚本默认取数通过（ahead 94 / behind 0），不据此声称分支已推送。
- cfworker-remote 以 `LCODE_ENV=production` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库推送使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v4.7.1 工作区身份与规则投递发行（2026-11-28）

- 根 `package.json` 的桌面版本由 `4.5.2` 更新为 `4.7.1`（用户指定的跨版本升级）。
- 发行包含 `v4.5.2` 之后、尚未推送到 `origin/main` 的全部 3 个提交（范围合计 54 文件、+904/-162）：`122d170f` 审计记忆、工作树作用域与提示词投递，`320539b9` 让记忆与规则投递对齐当前活动工作区，`b35663b8` 单独修正前序提交中表格的 oxfmt 格式。
- 本版范围未改写 OAuth Worker 产物：`worker-source.ts` 的 HEAD blob 与 `v4.5.2` 同为 `c683b541…`。工作区另有并行会话留下的该产物本地修改（`81c79f15…`），发行提交与 tag 均不触碰，保留原样。范围 `v4.5.2..HEAD` 的库存差异为空；基线 `verify-release-inputs --source=HEAD` 为 `3119 inputs verified; 19 recorded material gaps retained`。在 HEAD 干净工作树连续两次 `node scripts/build-auth-plugin-worker.mjs` 重建的 Git blob 均为 `c683b541…`、SHA-256 均为 `f5f276c1…`，源文件 3023246 字节（内嵌 2985422 字节），与提交对象一致且工作树保持干净，说明前序提交已同步生成产物，本版无需单独提交 Worker。
- 版本升级后重生成库存：若除根 manifest 摘要随版本字段变化一行外出现额外差异，须先定位到具体产物与内嵌引用再判断。本版预期库存只变更根 manifest 摘要一行。
- 提交内验证：首轮 `pnpm fmt:check` 发现前序提交中的 `docs/plans/adaptive-session-working-context-review.md` 表格未按 oxfmt 对齐；已在发行范围外的独立提交 `b35663b8` 修正，并在新 HEAD 重跑全部门禁。`pnpm lint` 0 warning/0 error（4998 文件）；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5822 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm verify:pre-push`（8 GiB 堆）通过（含 Lint 与架构检查）。`pnpm test:release`（8 GiB 堆）有 1 项失败：`release notice baseline permits only the explicitly recorded unresolved set`，原因是并行会话留下未提交的 `packages/provider-node/src/provider-auth/plugins/vendor-agy-patch.mjs` 改动改变了第三方输入哈希；该文件不在本版发行提交与 tag 中，按要求保持原样未动。在 HEAD 干净工作树重生成库存后 `node scripts/licenses.mjs check` 通过（1714 个实装包、构建依赖复核 26 项；19 项材料缺口仅作记录）、`licenses.mjs notices` 为 1205 包版本／46 复制组件／18 原生归档；发行相关文件 `oxfmt --check` 通过。干净工作树库存差异仅根 manifest 摘要一行（由 `06ccb834…` 变为 `4ed63fc5…`），与版本字段变化一致。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核，并按 tag 解引用后的提交对象核验库存哈希；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- 新建附注 tag `v4.7.1`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`；不移动或覆盖既有 tag。GitHub 侧按 tag 先、cfworker 后的顺序推送，该顺序不替代分支推送。本版未要求分支推送，`origin/main`（git.lemon.vin）不参与本版验收；基线以 `--no-fetch` 取得（ahead 89 / behind 0），不据此声称分支已推送。
- cfworker-remote 以 `LCODE_ENV=production` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库推送使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v4.5.2 工作上下文证据与预算发行（2026-11-28）

- 根 `package.json` 的桌面版本由 `4.3.8` 更新为 `4.5.2`（用户指定的跨版本升级）。
- 发行包含 `v4.3.8` 之后、尚未推送到 `origin/main` 的全部 6 个提交（范围合计 89 文件、+2374/-729）：`36fcdd4c` 审计会话过渡的证据与预算，`0516976f` 在恢复时保留归档证据与请求预算，`3b90abdc` 审计续接状态与跨工具读取证据，`406d26b7` 保留续接与已验证请求证据，`6167badb` 审计请求预算与文件读取证据，`7f669e75` 将文件证据与请求预算绑定到已交付上下文。
- 本版范围未改写 OAuth Worker 产物：`worker-source.ts` 的 HEAD blob 与 `v4.3.8` 同为 `c683b541…`。工作区另有并行会话留下的该产物本地修改（`81c79f15…`），发行提交与 tag 均不触碰，保留原样。范围 `v4.3.8..HEAD` 的库存差异为空；基线 `verify-release-inputs --source=HEAD` 为 `3119 inputs verified; 19 recorded material gaps retained`。在 HEAD 干净工作树连续两次 `node scripts/build-auth-plugin-worker.mjs` 重建的 Git blob 均为 `c683b541…`、SHA-256 均为 `f5f276c1…`，源文件 3023246 字节（内嵌 2985422 字节），与提交对象一致且工作树保持干净，说明前序提交已同步生成产物，本版无需单独提交 Worker。
- 版本升级后重生成库存：若除根 manifest 摘要随版本字段变化一行外出现额外差异，须先定位到具体产物与内嵌引用再判断。本版预期库存只变更根 manifest 摘要一行。
- 提交内验证：主工作树 `pnpm lint` 0 warning/0 error（4998 文件）；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5822 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm verify:pre-push`（8 GiB 堆）通过（含 Lint 与架构检查）。`pnpm test:release`（8 GiB 堆）有 1 项失败：`release notice baseline permits only the explicitly recorded unresolved set`，原因是并行会话留下未提交的 `packages/provider-node/src/provider-auth/plugins/vendor-agy-patch.mjs` 改动改变了第三方输入哈希；该文件不在本版发行提交与 tag 中，按要求保持原样未动。在 HEAD 干净工作树重生成库存后 `node scripts/licenses.mjs check` 通过（1714 个实装包、构建依赖复核 26 项；19 项材料缺口仅作记录）、`licenses.mjs notices` 为 1205 包版本／46 复制组件／18 原生归档；发行相关文件 `oxfmt --check` 通过。干净工作树库存差异仅根 manifest 摘要一行（由 `5729811f…` 变为 `06ccb834…`），与版本字段变化一致。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核，并按 tag 解引用后的提交对象核验库存哈希；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- 新建附注 tag `v4.5.2`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`；不移动或覆盖既有 tag。GitHub 侧按 tag 先、cfworker 后的顺序推送，该顺序不替代分支推送。本版未要求分支推送，`origin/main`（git.lemon.vin）不参与本版验收；基线以 `--no-fetch` 取得（ahead 86 / behind 0），不据此声称分支已推送。
- cfworker-remote 以 `LCODE_ENV=production` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库推送使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v4.3.8 工作上下文证据恢复与个人插件清理发行（2026-11-27）

- 根 `package.json` 的桌面版本由 `4.2.1` 更新为 `4.3.8`（用户指定的跨版本升级）。
- 发行包含 `v4.2.1` 之后、尚未推送到 `origin/main` 的全部 7 个提交（范围合计 77 文件、+2367/-735）：`1dcafb06` 规定自适应会话投影与验收标准，`de5bfc89` 优化按已验证工作量计的任务 token 预算，`19d11ae5` 以现有运行时边界约束工作上下文设计，`c77c838b` 允许删除个人市场条目，`db6ece21` 在稳定请求与压缩间保留证据，`76a32170` 记录工作上下文审计与恢复缺口，`90bdcf56` 在压缩后保留可恢复的工具证据。
- 本版范围改写了 OAuth Worker 产物：`worker-source.ts` 的 HEAD blob 由 `d9d3703b…` 变为 `c683b541…`，SHA-256 由 `5f09c1e1…` 变为 `f5f276c1…`，源文件 3023246 字节（内嵌 2985422 字节）；库存中 19 处 Worker 引用（含 `worker-source.ts` 条目与内嵌 `sha256`）已随该产物在范围内同步更新，其余条目未变。在 HEAD 树中连续两次 `node scripts/build-auth-plugin-worker.mjs` 重建的 Git blob 均为 `c683b541…`、SHA-256 均为 `f5f276c1…`，与提交对象一致且工作树保持干净，说明前序提交已同步生成产物，本版无需单独提交 Worker。工作区另有并行会话留下的 `worker-source.ts` 本地修改（`81c79f15…`），发行提交与 tag 均未触碰，保留原样。基线 `verify-release-inputs --source=HEAD` 为 `3119 inputs verified; 19 recorded material gaps retained`。
- 版本升级后重生成库存：除根 manifest 摘要随版本字段变化一行外，若出现额外差异须先定位到具体产物与内嵌引用再判断。范围 `v4.2.1..HEAD` 已含 19 行库存差异，全部是上述 Worker 产物哈希与其内嵌引用同步更新，已随前序提交入库，不属于本版发行提交的额外差异。
- 提交内验证：主工作树 `pnpm lint` 0 warning/0 error（4998 文件）；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5822 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm verify:pre-push`（8 GiB 堆）通过（含 Lint 与架构检查）。`pnpm test:release`（8 GiB 堆）在主工作树有 1 项失败：`release notice baseline permits only the explicitly recorded unresolved set`，原因是并行会话留下未提交的 `packages/provider-node/src/provider-auth/plugins/vendor-agy-patch.mjs` 改动改变了第三方输入哈希；该文件不在本版发行提交与 tag 中，按要求保持原样未动。在 HEAD 干净工作树重生成库存后 `node scripts/licenses.mjs check` 通过、`licenses.mjs notices` 为 1205 包版本／46 复制组件／18 原生归档；发行三文件单独 `oxfmt --check` 通过。干净工作树库存差异仅根 manifest 摘要一行，与版本字段变化一致。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核，并按 tag 解引用后的提交对象核验库存哈希；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- 新建附注 tag `v4.3.8`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；不移动或覆盖既有 tag。GitHub 侧按 tag 先、cfworker 后的顺序推送，该顺序不替代分支推送。分支未在本版推送时须如实记录，不得声称已推送。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交，cfworker-remote 的 `public` 与主仓库构建产物一致；本版未推送分支，`origin/main`（git.lemon.vin）不参与本版验收。其 fetch 在本会话因 SSH 端口连接关闭失败，以 `--no-fetch` 取本地基线（ahead 79 / behind 0）继续，但不据此声称分支已推送。

### v4.2.1 SSH 供应商隔离与桌面模型路由发行（2026-11-27）

- 根 `package.json` 的桌面版本由 `4.1.8` 更新为 `4.2.1`（用户指定的跨版本升级）。
- 发行包含 `v4.1.8` 之后、尚未推送到 `origin/main` 的全部 3 个提交（范围合计 69 文件、+1937/-379）：`9b5b9f64` 远程生产构建统一 UI context，`3e9b7a70` 恢复 OAuth 目录的可选快速速度，`95bb5dd2` 隔离 SSH 供应商代理并路由桌面绑定模型。
- 本版范围改写了 OAuth Worker 产物：`worker-source.ts` 的 HEAD blob 由 `7e23da36…` 变为 `d9d3703b…`，SHA-256 由 `aadc5e0c…` 变为 `5f09c1e1…`，源文件 3023222 字节（内嵌 2985398 字节）；库存中 19 处 Worker 引用（含 `worker-source.ts` 条目与内嵌 `sha256`）已随该产物在范围内同步更新，其余条目未变。在 HEAD 树中连续两次 `node scripts/build-auth-plugin-worker.mjs` 重建的 Git blob 均为 `d9d3703b…`、SHA-256 均为 `5f09c1e1…`，与提交对象一致，说明前序提交已同步生成产物，本版无需单独提交 Worker。工作区另有并行会话留下的 `worker-source.ts` 本地修改（`465e32da…`），发行提交与 tag 均未触碰，保留原样。基线 `verify-release-inputs --source=HEAD` 为 `3119 inputs verified; 19 recorded material gaps retained`。
- 版本升级后重生成库存：除根 manifest 摘要随版本字段变化一行外，若出现额外差异须先定位到具体产物与内嵌引用再判断。范围 `v4.1.8..HEAD` 已含 19 行库存差异，全部是上述 Worker 产物哈希与其内嵌引用同步更新，已随前序提交入库，不属于本版发行提交的额外差异。
- 提交内验证：主工作树 `pnpm lint` 0 warning/0 error（4996 文件）；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5817 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm verify:pre-push`（8 GiB 堆）通过（含 7 项前置测试与架构检查）。`pnpm test:release`（8 GiB 堆）在主工作树有 1 项失败：`release notice baseline permits only the explicitly recorded unresolved set`，原因是并行会话留下未提交的 `packages/provider-node/src/provider-auth/plugins/vendor-agy-patch.mjs` 改动改变了第三方输入哈希；该文件不在本版发行提交与 tag 中，按要求保持原样未动。在 HEAD 干净工作树重生成库存后 `node scripts/licenses.mjs check` 通过、`licenses.mjs notices` 为 1205 包版本／46 复制组件／18 原生归档；发行三文件单独 `oxfmt --check` 通过。干净工作树库存差异仅根 manifest 摘要一行，与版本字段变化一致。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核，并按 tag 解引用后的提交对象核验库存哈希；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- 新建附注 tag `v4.2.1`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；不移动或覆盖既有 tag。GitHub 侧按 tag 先、cfworker 后的顺序推送，该顺序不替代分支推送。分支未在本版推送时须如实记录，不得声称已推送。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交，cfworker-remote 的 `public` 与主仓库构建产物一致；本版未推送分支，`origin/main`（git.lemon.vin）不参与本版验收。

### v4.1.8 协议存活与会话预览可靠性发行（2026-11-27）

- 根 `package.json` 的桌面版本由 `4.1.5` 更新为 `4.1.8`（用户指定的跨版本升级）。
- 发行包含 `v4.1.5` 之后、尚未推送到 `origin/main` 的全部 7 个提交（范围合计 57 文件、+1873/-204）：`0e32d769` 自动与默认选择也显示模型速度，`5ca080b7` 规划可靠的会话文件预览与调查进度，`9d17a5d7` 按活动检出范围解析工作集会话预览，`8b96266f` 跨工具观察重复文件调查，`d24b70ca` 刷新文件预览源哈希，`f219380a` 把预览校验留在 Host 服务契约，`8d21c793` 保持协议存活并恢复供应商启动争用。
- 本版范围未改写 OAuth Worker 产物：`worker-source.ts` 的 `v4.1.5` 与 HEAD blob 同为 `7e23da36…`，SHA-256 同为 `aadc5e0c…`，源文件 3022073 字节（内嵌 2984250 字节）；`v4.1.5..HEAD` 内 `provider-auth`、`lcode-protocol-v4` 与 Worker 构建脚本均无变化，库存中 19 处 Worker 引用未变。工作区另有并行会话留下的 `worker-source.ts` 本地修改（`acbe90ab…`），发行提交与 tag 均未触碰，保留原样。基线 `verify-release-inputs --source=HEAD` 为 `3119 inputs verified; 19 recorded material gaps retained`。
- 版本升级后重生成库存：除根 manifest 摘要随版本字段变化一行外，若出现额外差异须先定位到具体产物与内嵌引用再判断。范围 `v4.1.5..HEAD` 已含 4 行库存差异（`message.tsx`、`code-viewer.tsx` 的 `inputs` 与 `copied[].files[].sha256` 各一行），来自 `d24b70ca` 的预览源哈希刷新，已随前序提交入库，不属于本版发行提交的额外差异。
- 提交内验证：主工作树 `pnpm lint` 0 warning/0 error（4991 文件）；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5811 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm verify:pre-push`（8 GiB 堆）通过（含 7 项前置测试全部通过）。`pnpm test:release`（8 GiB 堆）在主工作树有 1 项失败：`release notice baseline permits only the explicitly recorded unresolved set`，原因是并行会话留下未提交的 `packages/provider-node/src/provider-auth/plugins/vendor-agy-patch.mjs` 改动改变了第三方输入哈希；该文件不在本版发行提交与 tag 中，按要求保持原样未动。在 HEAD 干净工作树重生成库存后 `node scripts/licenses.mjs check` 通过、`licenses.mjs notices` 为 1205 包版本／46 复制组件／18 原生归档；发行三文件单独 `oxfmt --check` 通过。干净工作树库存差异仅根 manifest 摘要一行，与版本字段变化一致。`git.lemon.vin` 的 fetch 在本会话因 SSH 端口连接关闭失败，本版授权范围不含该分支推送，故以 `--no-fetch` 取本地基线（ahead 67 / behind 0）继续，远端对象仍以 tag 与 cfworker 两路单独核对。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核，并按 tag 解引用后的提交对象核验库存哈希；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- 新建附注 tag `v4.1.8`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；不移动或覆盖既有 tag。GitHub 侧按 tag 先、cfworker 后的顺序推送，该顺序不替代分支推送。分支未在本版推送时须如实记录，不得声称已推送。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交，cfworker-remote 的 `public` 与主仓库构建产物一致；本版未推送分支，`origin/main`（git.lemon.vin）不参与本版验收。

### v4.1.5 模型速度选择与回退同步发行（2026-11-27）

- 根 `package.json` 的桌面版本由 `4.1.2` 更新为 `4.1.5`（用户指定的跨版本升级）。
- 发行包含 `v4.1.2` 之后、尚未推送到 `origin/main` 的全部 2 个提交（范围合计 31 文件、+682/-116）：`60dcdfb1` 保留速度选择并重试显式档位拒绝，`c837dfe2` 同步速度选择与供应商回退。
- 本版范围改写了 OAuth Worker 产物：`worker-source.ts` 的 HEAD blob 由 `aa63c7e4…` 变为 `7e23da36…`，SHA-256 由 `58b18918…` 变为 `aadc5e0c…`，源文件 3022073 字节（内嵌 2984250 字节）；库存中 19 处 Worker 引用（含 `worker-source.ts` 条目与内嵌 `sha256`）已随该产物在范围内同步更新，其余条目未变。在 HEAD 树中连续两次 `node scripts/build-auth-plugin-worker.mjs` 重建的 Git blob 均为 `7e23da36…`、SHA-256 均为 `aadc5e0c…`，与提交对象一致，说明前序提交已同步生成产物，本版无需单独提交 Worker。工作区另有并行会话留下的 `worker-source.ts` 本地修改（`acbe90ab…`），重建与发行提交均未触碰，保留原样。基线 `verify-release-inputs --source=HEAD` 为 `3119 inputs verified; 19 recorded material gaps retained`。
- 版本升级后重生成库存：本次在干净 HEAD 树运行 `node scripts/licenses.mjs notices` 得到 4 行差异，除根 manifest 摘要随版本字段变化一行外，另有 3 行 `copied[].files[].sha256` / `patches[].sha256` 从陈旧值更正为当前文件字节的 SHA-256（`builtinSkillI18n.ts`、`caveman/LICENSE`、`@arms__rum-electron@0.0.3.patch`）。核对结果：这 3 个文件在 `v4.1.2..HEAD` 无提交变化、工作树 blob 与 HEAD 一致、`inputs` 中对应哈希本已等于更正后的值，`noticesSha256` 与复制组件／补丁条目数均未变；因此属于前序库存声明与当前字节不一致的更正，按生成器输出提交，未手改生成物。库存条目数、Worker 产物哈希与其余包版本／复制组件／原生归档计数保持不变。
- 提交内验证：主工作树 `pnpm lint` 0 warning/0 error（4990 文件）；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5809 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm verify:pre-push`（8 GiB 堆）通过（含 7 项前置测试全部通过）。`pnpm test:release`（8 GiB 堆）在主工作树有 1 项失败：`release notice baseline permits only the explicitly recorded unresolved set`，原因是并行会话留下未提交的 `packages/provider-node/src/provider-auth/plugins/vendor-agy-patch.mjs` 改动改变了第三方输入哈希；该文件不在本版发行提交与 tag 中，按要求保持原样未动。在 HEAD 干净工作树重生成库存后 `node scripts/licenses.mjs check` 通过、`licenses.mjs notices` 为 1205 包版本／46 复制组件／18 原生归档；发行三文件单独 `oxfmt --check` 通过。干净工作树整体 `fmt:check` 对 `mise.toml` 的失败是 `core.autocrlf` 下重新检出的 CRLF 字节差异（blob 与 HEAD 一致），与主工作树 5809 文件全通过的结果不冲突。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- 新建附注 tag `v4.1.5`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；不移动或覆盖既有 tag。GitHub 侧按 tag 先、cfworker 后的顺序推送，该顺序不替代分支推送。分支未在本版推送时须如实记录，不得声称已推送。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交，cfworker-remote 的 `public` 与主仓库构建产物一致；若同时推送了分支，则 `origin/main`（git.lemon.vin）应等于同一提交。

### v4.1.2 侧边栏组织重构与恢复链路发行（2026-11-25）

- 根 `package.json` 的桌面版本由 `3.30.1` 更新为 `4.1.2`（用户指定的跨版本升级）。
- 发行包含 `v3.30.1` 之后、尚未推送到 `origin/main` 的全部 19 个提交（范围合计 111 文件、+5729/-1130）：`7abc6840` 至 `c140cb23`，涵盖侧边栏分组与排序、工作区与项目同步、编辑/文本恢复、Host 日志、供应商退役账号槽位与 PiP Helper 不可达处理等修复。
- 本版范围改写了 OAuth Worker 产物：`worker-source.ts` 的 HEAD blob 由 `bb7eccc1…` 变为 `aa63c7e4…`，SHA-256 由 `fb98b65d…` 变为 `58b18918…`，源文件 3021872 字节（内嵌 2984049 字节）；库存中 19 处 Worker 引用已随该产物在范围内同步更新。连续两次 `node scripts/build-auth-plugin-worker.mjs` 重建的 Git blob 均为 `aa63c7e4…`，与 HEAD 一致且工作树保持干净，说明前序提交已同步生成产物，本版无需单独提交 Worker。基线 `verify-release-inputs --source=HEAD` 为 `3119 inputs verified; 19 recorded material gaps retained`。
- 版本升级后重生成库存，差异应只应为根 manifest 摘要随版本字段变化一行；库存条目数、Worker 产物哈希与其余包版本／复制组件／原生归档计数保持不变，超出此范围的差异须停下核对（若确为前序遗漏生成或工具链差异，须定位具体产物与内嵌引用后再判断）。
- 提交内验证：`pnpm lint` 0 warning/0 error（4988 文件）；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5807 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm test:release`（8 GiB 堆）221 项中 218 通过、0 失败、3 跳过；`pnpm verify:pre-push`（8 GiB 堆）通过（含 7 项前置测试全部通过），`verify:release-inputs --source=HEAD` 为 `3119 inputs verified; 19 recorded material gaps retained`。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- 新建附注 tag `v4.1.2`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；不移动或覆盖既有 tag。GitHub 侧按 tag 先、cfworker 后的顺序推送，该顺序不替代分支推送。分支未在本版推送时须如实记录，不得声称已推送。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交，cfworker-remote 的 `public` 与主仓库构建产物一致；若同时推送了分支，则 `origin/main`（git.lemon.vin）应等于同一提交。

### v3.30.1 输出 token 限制发现与供应商模型配置发行（2026-11-25）

- 根 `package.json` 的桌面版本由 `3.28.9` 更新为 `3.30.1`（用户指定的跨版本升级）。
- 发行包含 `v3.28.9` 之后、尚未推送到 `origin/main` 的全部 2 个提交（范围合计 44 文件、+1426/-131）：`5ab54991` 限制 DeepSeek Flash free 变体的建议输出，`ad2f81d9` 跨 API 协议发现输出 token 限制。
- 本版范围改写了 OAuth Worker 产物：`worker-source.ts` 的 HEAD blob 由 `232429b1…` 变为 `bb7eccc1…`，SHA-256 由 `c7801f3e…` 变为 `fb98b65d…`，源文件 3021543 字节（内嵌 2983720 字节）；库存中 19 处 Worker 引用已随该产物在范围内同步更新。连续两次 `node scripts/build-auth-plugin-worker.mjs` 重建的 Git blob 均为 `bb7eccc1…`，与 HEAD 一致且工作树保持干净，说明前序提交已同步生成产物，本版无需单独提交 Worker。基线 `verify-release-inputs --source=HEAD` 为 `3119 inputs verified; 19 recorded material gaps retained`。
- 版本升级后重生成库存，差异应只应为根 manifest 摘要随版本字段变化一行；库存条目数、Worker 产物哈希与其余包版本／复制组件／原生归档计数保持不变，超出此范围的差异须停下核对（若确为前序遗漏生成或工具链差异，须定位具体产物与内嵌引用后再判断）。
- 提交内验证：`pnpm lint` 0 warning/0 error（4972 文件）；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5781 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm test:release`（8 GiB 堆）221 项中 218 通过、0 失败、3 跳过；`pnpm verify:pre-push`（8 GiB 堆）通过（含 7 项前置测试全部通过），`verify:release-inputs --source=HEAD` 为 `3119 inputs verified; 19 recorded material gaps retained`。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- 新建附注 tag `v3.30.1`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；不移动或覆盖既有 tag。GitHub 侧按 tag 先、cfworker 后的顺序推送，该顺序不替代分支推送。分支未在本版推送时须如实记录，不得声称已推送。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交，cfworker-remote 的 `public` 与主仓库构建产物一致；若同时推送了分支，则 `origin/main`（git.lemon.vin）应等于同一提交。

### v3.28.9 模型流恢复与路由反馈稳定化发行（2026-11-25）

- 根 `package.json` 的桌面版本由 `3.28.8` 更新为 `3.28.9`（补丁版本）。
- 发行包含 `v3.28.8` 之后、尚未推送到 `origin/main` 的全部 1 个提交（范围合计 26 文件、+504/-67）：`3a470a3a` 稳定模型流恢复与路由反馈。
- 本版范围未改写 OAuth Worker 产物：`worker-source.ts` 的 HEAD blob 与工作树同为 `232429b1…`，SHA-256 与库存中 19 处引用同为 `c7801f3e…`，源文件 3021063 字节，与 `v3.28.8` 一致。虽然 `apps/lcode-cli/packages/adapters` 与 `bootstrap` 下有模型流相关文件变化，但连续两次 `node scripts/build-auth-plugin-worker.mjs` 重建的 Git blob 均为 `232429b1…`，与 HEAD 一致且工作树保持干净，库存中 Worker 引用也未发生变化，说明前序提交已同步生成产物，本版无需单独提交 Worker。基线 `verify-release-inputs --source=HEAD` 为 `3119 inputs verified; 19 recorded material gaps retained`。
- 版本升级后重生成库存，差异应只应为根 manifest 摘要随版本字段变化一行；库存条目数、Worker 产物哈希与其余包版本／复制组件／原生归档计数保持不变，超出此范围的差异须停下核对（若确为前序遗漏生成或工具链差异，须定位具体产物与内嵌引用后再判断）。
- 提交内验证：`pnpm lint` 0 warning/0 error（4969 文件）；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5787 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm test:release`（8 GiB 堆）221 项中 218 通过、0 失败、3 跳过；`pnpm verify:pre-push`（8 GiB 堆）通过（含 7 项前置测试全部通过），`verify:release-inputs --source=HEAD` 为 `3119 inputs verified; 19 recorded material gaps retained`。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- 新建附注 tag `v3.28.9`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；不移动或覆盖既有 tag。GitHub 侧按 tag 先、cfworker 后的顺序推送，该顺序不替代分支推送。分支未在本版推送时须如实记录，不得声称已推送。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交，cfworker-remote 的 `public` 与主仓库构建产物一致；若同时推送了分支，则 `origin/main`（git.lemon.vin）应等于同一提交。

### v3.28.8 桌面与供应商恢复稳定化发行（2026-11-25）

- 根 `package.json` 的桌面版本由 `3.28.7` 更新为 `3.28.8`（补丁版本）。
- 发行包含 `v3.28.7` 之后、尚未推送到 `origin/main` 的全部 2 个提交（范围合计 36 文件、+1234/-230）：`51b18c8d` 在工作区恢复期间展示完整方案，`56bf3d9d` 稳定桌面与供应商恢复。
- 本版范围改写了 OAuth Worker 产物：`worker-source.ts` 的 HEAD blob 由 `efcba5e3…` 变为 `232429b1…`，SHA-256 由 `a2f4b216…` 变为 `c7801f3e…`，源文件 3021063 字节；库存中 19 处 Worker 引用已随该产物在范围内同步更新。连续两次 `node scripts/build-auth-plugin-worker.mjs` 重建的 Git blob 均为 `232429b1…`，与 HEAD 一致且工作树保持干净，说明前序提交已同步生成产物，本版无需单独提交 Worker。基线 `verify-release-inputs --source=HEAD` 为 `3119 inputs verified; 19 recorded material gaps retained`。
- 版本升级后重生成库存，差异应只应为根 manifest 摘要随版本字段变化一行；库存条目数、Worker 产物哈希与其余包版本／复制组件／原生归档计数保持不变，超出此范围的差异须停下核对（若确为前序遗漏生成或工具链差异，须定位具体产物与内嵌引用后再判断）。
- 提交内验证：`pnpm lint` 0 warning/0 error（4969 文件）；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5787 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm test:release`（8 GiB 堆）221 项中 218 通过、0 失败、3 跳过；`pnpm verify:pre-push`（8 GiB 堆）通过（含 7 项前置测试全部通过），`verify:release-inputs --source=HEAD` 为 `3119 inputs verified; 19 recorded material gaps retained`。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- 新建附注 tag `v3.28.8`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；不移动或覆盖既有 tag。GitHub 侧按 tag 先、cfworker 后的顺序推送，该顺序不替代分支推送。分支未在本版推送时须如实记录，不得声称已推送。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交，cfworker-remote 的 `public` 与主仓库构建产物一致；若同时推送了分支，则 `origin/main`（git.lemon.vin）应等于同一提交。

### v3.28.7 实时恢复补齐与陈旧轮次隔离发行（2026-11-25）

- 根 `package.json` 的桌面版本由 `3.28.6` 更新为 `3.28.7`（补丁版本）。
- 发行包含 `v3.28.6` 之后、尚未推送到 `origin/main` 的全部 1 个提交（范围合计 17 文件、+435/-66）：`50232cb4` 完成实时恢复并隔离陈旧轮次。
- 本版范围未改动 OAuth Worker 产物或其输入：`worker-source.ts` 与相关 `provider-auth`/`shared`/构建脚本在 `v3.28.6..HEAD` 无变更，HEAD blob 与工作树同为 `efcba5e3…`，SHA-256 与库存中 19 处引用同为 `a2f4b216…`，源文件 3020970 字节，与已发行版本一致。基线 `verify-release-inputs --source=HEAD` 为 `3119 inputs verified; 19 recorded material gaps retained`。
- 版本升级后重生成库存，差异应只应为根 manifest 摘要随版本字段变化一行；库存条目数、Worker 产物哈希与其余包版本／复制组件／原生归档计数保持不变，超出此范围的差异须停下核对。
- 提交内验证：`pnpm lint` 0 warning/0 error（4969 文件）；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5786 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm test:release`（8 GiB 堆）221 项中 218 通过、0 失败、3 跳过；`pnpm verify:pre-push`（8 GiB 堆）通过，`verify:release-inputs --source=HEAD` 为 `3119 inputs verified; 19 recorded material gaps retained`。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- 新建附注 tag `v3.28.7`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；不移动或覆盖既有 tag。GitHub 侧按 tag 先、cfworker 后的顺序推送，该顺序不替代分支推送。分支未在本版推送时须如实记录，不得声称已推送。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交，cfworker-remote 的 `public` 与主仓库构建产物一致；若同时推送了分支，则 `origin/main`（git.lemon.vin）应等于同一提交。

### v3.28.6 完成前实时会话输出与缺失事件区间恢复发行（2026-11-24）

- 根 `package.json` 的桌面版本由 `3.28.5` 更新为 `3.28.6`（补丁版本）。
- 发行包含 `v3.28.5` 之后、尚未推送到 `origin/main` 的全部 2 个提交（范围合计 26 文件、+986/-156）：`d9fdb58e` 恢复完成前的实时会话输出、`ccf66284` 恢复缺失的实时事件区间与工具输出。
- 本版范围未改动 OAuth Worker 产物或其输入：`worker-source.ts` 与相关 `provider-auth`/`shared`/构建脚本在 `v3.28.5..HEAD` 无变更，HEAD blob 与工作树同为 `efcba5e3…`，SHA-256 与库存中 19 处引用同为 `a2f4b216…`，源文件 3020970 字节，与已发行版本一致。基线 `verify-release-inputs --source=HEAD` 为 `3119 inputs verified; 19 recorded material gaps retained`。
- 版本升级后重生成库存，差异应只应为根 manifest 摘要随版本字段变化一行；库存条目数、Worker 产物哈希与其余包版本／复制组件／原生归档计数保持不变，超出此范围的差异须停下核对。
- 提交内验证：`pnpm lint` 0 warning/0 error（4969 文件）；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5786 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm test:release`（8 GiB 堆）221 项中 218 通过、0 失败、3 跳过；`pnpm verify:pre-push`（8 GiB 堆）通过，`verify:release-inputs --source=HEAD` 为 `3119 inputs verified; 19 recorded material gaps retained`。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- 新建附注 tag `v3.28.6`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；不移动或覆盖既有 tag。GitHub 侧按 tag 先、cfworker 后的顺序推送，该顺序不替代分支推送。分支未在本版推送时须如实记录，不得声称已推送。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交，cfworker-remote 的 `public` 与主仓库构建产物一致；若同时推送了分支，则 `origin/main`（git.lemon.vin）应等于同一提交。

### v3.28.5 归档组合独立删除与切换项目保留桌面宠物发行（2026-11-24）

- 根 `package.json` 的桌面版本由 `3.28.4` 更新为 `3.28.5`（补丁版本）。
- 发行包含 `v3.28.4` 之后、尚未推送到 `origin/main` 的全部 2 个提交（范围合计 49 文件、+1112/-316）：`8b77fc81` 切换项目时保留桌面宠物可见、`71b46d2c` 允许独立删除已归档的项目组合。
- 本版范围**改动了 OAuth Worker 的输入**：前序提交 `71b46d2c` 同时更新了 worker 输入与 `worker-source.ts`。发行前连续重建两次，产物 blob 均为 `efcba5e3…`（2983147 字节构建输出），与 HEAD 已提交 blob 一致，工作树保持干净，说明前序提交已同步生成 Worker，本版无需单独提交生成产物。当前 `worker-source.ts` 源文件 3020970 字节，SHA-256 与库存中 19 处引用同为 `a2f4b216…`。前序提交已一并更新 `third-party/inventory.json`（19 处条目变化）；基线 `verify-release-inputs --source=HEAD` 为 `3119 inputs verified; 19 recorded material gaps retained`。
- 版本升级后重生成库存，差异应只叠加根 manifest 摘要随版本字段变化一行；前序提交已产生的 19 处库存条目变化不属于本版发行提交。若出现额外差异，须先定位到具体产物与内嵌引用再继续。
- 提交内验证：`pnpm lint` 0 warning/0 error（4969 文件）；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5786 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm test:release`（8 GiB 堆）221 项中 218 通过、0 失败、3 跳过；`pnpm verify:pre-push`（8 GiB 堆）通过，`verify:release-inputs --source=HEAD` 为 `3119 inputs verified; 19 recorded material gaps retained`。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- 新建附注 tag `v3.28.5`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；不移动或覆盖既有 tag。GitHub 侧按 tag 先、cfworker 后的顺序推送，该顺序不替代分支推送。分支未在本版推送时须如实记录，不得声称已推送。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交，cfworker-remote 的 `public` 与主仓库构建产物一致；若同时推送了分支，则 `origin/main`（git.lemon.vin）应等于同一提交。

### v3.28.4 历史助手标题与反馈回路发行（2026-11-24）

- 根 `package.json` 的桌面版本由 `3.28.3` 更新为 `3.28.4`（补丁版本）。
- 发行包含 `v3.28.3` 之后、尚未推送到 `origin/main` 的全部 2 个提交（范围合计 13 文件、+287/-107）：`d0b614a1` 记录历史助手反馈回路改进计划、`8fc727a4` 停止放大历史助手标题。
- 本版范围未改动 OAuth Worker 产物或其输入：`worker-source.ts` 与相关 `provider-auth`/`shared`/构建脚本在 `v3.28.3..HEAD` 无变更，HEAD blob 与工作树同为 `8df28f11…`，SHA-256 与库存中 19 处引用同为 `3d49aec7…`，源文件 3020729 字节，与已发行版本一致。基线 `verify-release-inputs --source=HEAD` 为 `3119 inputs verified; 19 recorded material gaps retained`。
- 版本升级后重生成库存，差异应只应为根 manifest 摘要随版本字段变化一行；库存条目数、Worker 产物哈希与其余包版本／复制组件／原生归档计数保持不变，超出此范围的差异须停下核对。
- 提交内验证：`pnpm lint` 0 warning/0 error（4967 文件）；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5784 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm test:release`（8 GiB 堆）221 项中 218 通过、0 失败、3 跳过；`pnpm verify:pre-push`（8 GiB 堆）通过，`verify:release-inputs --source=HEAD` 为 `3119 inputs verified; 19 recorded material gaps retained`。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- 新建附注 tag `v3.28.4`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；不移动或覆盖既有 tag。GitHub 侧按 tag 先、cfworker 后的顺序推送，该顺序不替代分支推送。分支未在本版推送时须如实记录，不得声称已推送。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交，cfworker-remote 的 `public` 与主仓库构建产物一致；若同时推送了分支，则 `origin/main`（git.lemon.vin）应等于同一提交。

### v3.28.3 成员工作树选择、源目录排序与 macOS 差量进度发行（2026-11-24）

- 根 `package.json` 的桌面版本由 `3.28.2` 更新为 `3.28.3`（补丁版本）。
- 发行包含 `v3.28.2` 之后、尚未推送到 `origin/main` 的全部 3 个提交（范围合计 70 文件、+1861/-352）：`f5d316ed` 支持成员工作树选择并恢复限定历史、`fbd01876` 紧凑化源目录排序控件、`ce311067` 修正 macOS 差量下载进度。
- 本版范围**改动了 OAuth Worker 的输入**：前序提交 `f5d316ed` 同时更新了 worker 输入与 `worker-source.ts`。发行前连续重建两次，产物 blob 均为 `8df28f11…`（2982906 字节构建输出），与 HEAD 已提交 blob 一致，工作树保持干净，说明前序提交已同步生成 Worker，本版无需单独提交生成产物。当前 `worker-source.ts` 源文件 3020729 字节，SHA-256 与库存中 19 处引用同为 `3d49aec7…`。前序提交已一并更新 `third-party/inventory.json`（19 处条目变化）；基线 `verify-release-inputs --source=HEAD` 为 `3119 inputs verified; 19 recorded material gaps retained`。
- 版本升级后重生成库存，差异应只叠加根 manifest 摘要随版本字段变化一行；前序提交已产生的 19 处库存条目变化不属于本版发行提交。若出现额外差异，须先定位到具体产物与内嵌引用再继续。
- 提交内验证：`pnpm lint` 0 warning/0 error（4967 文件）；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5784 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm test:release`（8 GiB 堆）221 项中 218 通过、0 失败、3 跳过；`pnpm verify:pre-push`（8 GiB 堆）通过，`verify:release-inputs --source=HEAD` 为 `3119 inputs verified; 19 recorded material gaps retained`。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- 新建附注 tag `v3.28.3`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；不移动或覆盖既有 tag。GitHub 侧按 tag 先、cfworker 后的顺序推送，该顺序不替代分支推送。分支未在本版推送时须如实记录，不得声称已推送。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交，cfworker-remote 的 `public` 与主仓库构建产物一致；若同时推送了分支，则 `origin/main`（git.lemon.vin）应等于同一提交。

### v3.28.2 第三方 Responses 消息类型与用户消息气泡发行（2026-11-24）

- 根 `package.json` 的桌面版本由 `3.28.1` 更新为 `3.28.2`（补丁版本）。
- 发行包含 `v3.28.1` 之后、尚未推送到 `origin/main` 的全部 2 个提交（范围合计 15 文件、+455/-100）：`5ae2dfd2` 优化用户消息气泡、`3b67a88a` 补齐第三方 Responses 请求的消息类型。
- 本版范围未改动 OAuth Worker 产物或其输入：`worker-source.ts` 与相关 `provider-auth`/`shared`/构建脚本在 `v3.28.1..HEAD` 无变更，HEAD blob 与工作树同为 `c2f6208…`，SHA-256 与库存中 19 处引用同为 `4d457bcd…`，源文件 3020099 字节，与已发行版本一致。基线 `verify-release-inputs --source=HEAD` 为 `3119 inputs verified; 19 recorded material gaps retained`。
- 版本升级后重生成库存，差异应只应为根 manifest 摘要随版本字段变化一行；库存条目数、Worker 产物哈希与其余包版本／复制组件／原生归档计数保持不变，超出此范围的差异须停下核对。
- 提交内验证：`pnpm lint` 0 warning/0 error（4961 文件）；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5777 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm test:release`（8 GiB 堆）221 项中 218 通过、0 失败、3 跳过；`pnpm verify:pre-push`（8 GiB 堆）通过，`verify:release-inputs --source=HEAD` 为 `3119 inputs verified; 19 recorded material gaps retained`。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- 新建附注 tag `v3.28.2`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；不移动或覆盖既有 tag。GitHub 侧按 tag 先、cfworker 后的顺序推送，该顺序不替代分支推送。分支未在本版推送时须如实记录，不得声称已推送。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交，cfworker-remote 的 `public` 与主仓库构建产物一致；若同时推送了分支，则 `origin/main`（git.lemon.vin）应等于同一提交。

### v3.28.1 Quick 0.1.7 升级与工作流子会话流式恢复发行（2026-11-24）

- 根 `package.json` 的桌面版本由 `3.28.0` 更新为 `3.28.1`（补丁版本）。
- 发行包含 `v3.28.0` 之后、尚未推送到 `origin/main` 的全部 2 个提交（范围合计 53 文件、+1702/-364）：`83f7c076` 升级 Quick 0.1.7 并修复长对话预算与流响应、`5bae933b` 恢复工作流子会话流式输出。
- 本版范围**改动了 OAuth Worker 的输入**：Quick vendor 源、`manifest.json`、patch 脚本与构建脚本在 `v3.28.0..HEAD` 有变更，`worker-source.ts` 也随之前提交更新。发行前连续重建两次，产物 blob 均为 `c2f6208…`（2982276 字节构建输出），与 HEAD 已提交 blob 一致，工作树保持干净，说明前序提交已同步生成 Worker，本版无需单独提交生成产物。当前 `worker-source.ts` 源文件 3020099 字节，SHA-256 与库存中 19 处引用同为 `4d457bcd…`。前序提交已一并更新 `THIRD-PARTY-NOTICES.md` 与 `third-party/inventory.json`（vendor/复制组件/原生归档计数相应变化）；基线 `verify-release-inputs --source=HEAD` 为 `3119 inputs verified; 19 recorded material gaps retained`。
- 版本升级后重生成库存，差异应只叠加根 manifest 摘要随版本字段变化一行；前序提交已产生的库存变化不属于本版发行提交。若出现额外差异，须先定位到具体产物与内嵌引用再继续。
- 提交内验证：`pnpm lint` 0 warning/0 error（4959 文件）；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5774 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm test:release`（8 GiB 堆）221 项中 218 通过、0 失败、3 跳过；`pnpm verify:pre-push`（8 GiB 堆）通过，`verify:release-inputs --source=HEAD` 为 `3119 inputs verified; 19 recorded material gaps retained`。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- 新建附注 tag `v3.28.1`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；不移动或覆盖既有 tag。GitHub 侧按 tag 先、cfworker 后的顺序推送，该顺序不替代分支推送。分支未在本版推送时须如实记录，不得声称已推送。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交，cfworker-remote 的 `public` 与主仓库构建产物一致；若同时推送了分支，则 `origin/main`（git.lemon.vin）应等于同一提交。

### v3.28.0 项目组合侧栏归属与删除安全收尾发行（2026-11-24）

- 根 `package.json` 的桌面版本由 `3.27.9` 更新为 `3.28.0`（次版本）。
- 发行包含 `v3.27.9` 之后、尚未推送到 `origin/main` 的全部 2 个提交（范围合计 41 文件、+751/-226）：`ac35bed1` 修复同源项目组合的侧栏与导航归属、`b898e2ef` 允许项目删除安全收尾后台上下文压缩。
- 本版范围未改动 OAuth Worker 产物或其输入：`worker-source.ts` 与相关 `provider-auth`/`shared`/构建脚本在 `v3.27.9..HEAD` 无变更，HEAD blob 与工作树同为 `f9c47885…`，SHA-256 与库存中 19 处引用同为 `effd7f78…`，源文件 3015800 字节，与已发行版本一致。基线 `verify-release-inputs --source=HEAD` 为 `3119 inputs verified; 19 recorded material gaps retained`。
- 版本升级后库存差异只应为根 manifest 摘要随版本字段变化；库存条目数、Worker 产物哈希与其余包版本／复制组件／原生归档计数保持不变，超出此范围的差异须停下核对。
- 提交内验证：`pnpm lint` 0 warning/0 error（4958 文件）；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5772 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm test:release`（8 GiB 堆）221 项中 218 通过、0 失败、3 跳过；`pnpm verify:pre-push`（8 GiB 堆）通过，`verify:release-inputs --source=HEAD` 为 `3119 inputs verified; 19 recorded material gaps retained`。
- 新建附注 tag `v3.28.0`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；不移动或覆盖既有 tag。GitHub 侧按 tag 先、cfworker 后的顺序推送，该顺序不替代分支推送。分支未在本版推送时须如实记录，不得声称已推送。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交，cfworker-remote 的 `public` 与主仓库构建产物一致；若同时推送了分支，则 `origin/main`（git.lemon.vin）应等于同一提交。

### v3.27.9 侧栏同主目录项目编辑修复发行（2026-11-23）

- 根 `package.json` 的桌面版本由 `3.27.8` 更新为 `3.27.9`（补丁版本）。
- 发行包含 `v3.27.8` 之后、尚未推送到 `origin/main` 的全部 1 个提交（范围合计 5 文件、+133/-24）：`bec46d39` 修复侧栏编辑同主目录项目时选错项目。
- 本版范围未改动 OAuth Worker 产物或其输入：`worker-source.ts` 与相关 `provider-auth`/`shared`/构建脚本在 `v3.27.8..HEAD` 无变更，HEAD blob 与工作树同为 `f9c47885…`，SHA-256 与库存中 19 处引用同为 `effd7f78…`，源文件 3015800 字节，与已发行版本一致。基线 `verify-release-inputs --source=HEAD` 为 `3119 inputs verified; 19 recorded material gaps retained`。
- 版本升级后库存差异只应为根 manifest 摘要随版本字段变化；库存条目数、Worker 产物哈希与其余包版本／复制组件／原生归档计数保持不变，超出此范围的差异须停下核对。
- 提交内验证：`pnpm lint` 0 warning/0 error（4956 文件）；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5770 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm test:release`（8 GiB 堆）221 项中 218 通过、0 失败、3 跳过；`pnpm verify:pre-push`（8 GiB 堆）通过，`verify:release-inputs --source=HEAD` 为 `3119 inputs verified; 19 recorded material gaps retained`。
- 新建附注 tag `v3.27.9`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；不移动或覆盖既有 tag。GitHub 侧按 tag 先、cfworker 后的顺序推送，该顺序不替代分支推送。分支未在本版推送时须如实记录，不得声称已推送。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交，cfworker-remote 的 `public` 与主仓库构建产物一致；若同时推送了分支，则 `origin/main`（git.lemon.vin）应等于同一提交。

### v3.27.8 OAuth 中文工作区重试修复发行（2026-11-23）

- 根 `package.json` 的桌面版本由 `3.27.7` 更新为 `3.27.8`（补丁版本）。
- 发行包含 `v3.27.7` 之后、尚未推送到 `origin/main` 的全部 2 个提交（范围合计 16 文件、+307/-210）：`0fa2a186` 移除会话中的实际运行指令列表、`ac8b9468` 修复 OAuth 中文工作区请求反复重试。
- 本版范围未改动 OAuth Worker 产物或其输入：`worker-source.ts` 与相关 `provider-auth`/`shared`/构建脚本在 `v3.27.7..HEAD` 无变更，HEAD blob 与工作树同为 `f9c47885…`，SHA-256 与库存中 19 处引用同为 `effd7f78…`，源文件 3015800 字节，与已发行版本一致。基线 `verify-release-inputs --source=HEAD` 为 `3119 inputs verified; 19 recorded material gaps retained`。
- 版本升级后库存差异只应为根 manifest 摘要随版本字段变化；库存条目数、Worker 产物哈希与其余包版本／复制组件／原生归档计数保持不变，超出此范围的差异须停下核对。
- 提交内验证：`pnpm lint` 0 warning/0 error（4956 文件）；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5770 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm test:release`（8 GiB 堆）221 项中 218 通过、0 失败、3 跳过；`pnpm verify:pre-push`（8 GiB 堆）通过，`verify:release-inputs --source=HEAD` 为 `3119 inputs verified; 19 recorded material gaps retained`。
- 新建附注 tag `v3.27.8`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；不移动或覆盖既有 tag。GitHub 侧按 tag 先、cfworker 后的顺序推送，该顺序不替代分支推送。分支未在本版推送时须如实记录，不得声称已推送。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交，cfworker-remote 的 `public` 与主仓库构建产物一致；若同时推送了分支，则 `origin/main`（git.lemon.vin）应等于同一提交。

### v3.27.7 Quick 输入错误与 OAuth Host 诊断发行（2026-11-23）

- 根 `package.json` 的桌面版本由 `3.27.6` 更新为 `3.27.7`（补丁版本）。
- 发行包含 `v3.27.6` 之后、尚未推送到 `origin/main` 的全部 1 个提交（范围合计 10 文件、+365/-30）：`0831d81f` 修正 Quick 输入错误与 OAuth Host 故障诊断，涉及 `vendor-aws-quick-patch.mjs`、Quick Worker 测试与生成产物。
- 本版范围改动了被内嵌进 OAuth Worker 的插件，但前序提交已同步重生成：发行前连续两次重建均得到 `Embedded plugin worker: 2977997 bytes`、源文件 `3015800 bytes`、git blob `f9c47885…`、SHA-256 `effd7f78…`，与 HEAD 已提交产物逐字节一致，工作树保持干净。因此本版无需单独提交 `worker-source.ts`；库存中 19 处 Worker 哈希引用（1 处 `inputs` 键 + 18 处内嵌 `sha256`）已由前序提交同步为 `effd7f78…`，基线 `verify-release-inputs --source=HEAD` 为 `3119 inputs verified; 19 recorded material gaps retained`。
- 版本升级后库存差异只应为根 manifest 摘要随版本字段变化；库存条目数、Worker 产物哈希与其余包版本／复制组件／原生归档计数保持不变，超出此范围的差异须停下核对。
- 提交内验证：`pnpm lint` 0 warning/0 error（4956 文件）；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5770 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm test:release`（8 GiB 堆）221 项中 218 通过、0 失败、3 跳过；`pnpm verify:pre-push`（8 GiB 堆）通过，`verify:release-inputs --source=HEAD` 为 `3119 inputs verified; 19 recorded material gaps retained`。
- 新建附注 tag `v3.27.7`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；不移动或覆盖既有 tag。GitHub 侧按 tag 先、cfworker 后的顺序推送，该顺序不替代分支推送。分支未在本版推送时须如实记录，不得声称已推送。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交，cfworker-remote 的 `public` 与主仓库构建产物一致；若同时推送了分支，则 `origin/main`（git.lemon.vin）应等于同一提交。

### v3.27.6 目录规则与桌面引用恢复发行（2026-11-23）

- 根 `package.json` 的桌面版本由 `3.27.5` 更新为 `3.27.6`（补丁版本）。
- 发行包含 `v3.27.5` 之后、尚未推送到 `origin/main` 的全部 3 个提交（范围合计 29 文件、+786/-95）：`6b28e495` 完善目录误读与搜索失败恢复、`a4e0d668` 移除会话中的本轮目录规则来源、`427d58f8` 修复桌面控制应用引用查找与错误恢复。
- 本版范围未改动 OAuth Worker 产物或其输入：`worker-source.ts` 与相关 `provider-auth`/`shared`/构建脚本在 `v3.27.5..HEAD` 无变更，HEAD blob 与工作树同为 `838c70a6…`，SHA-256 与库存中 19 处引用同为 `88f728b7…`，源文件 3015261 字节，与已发行版本一致。基线 `verify-release-inputs --source=HEAD` 为 `3119 inputs verified; 19 recorded material gaps retained`。
- 版本升级后库存差异只应为根 manifest 摘要随版本字段变化；库存条目数、Worker 产物哈希与其余包版本／复制组件／原生归档计数保持不变，超出此范围的差异须停下核对。
- 提交内验证：`pnpm lint` 0 warning/0 error（4955 文件）；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5768 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm test:release`（8 GiB 堆）221 项中 218 通过、0 失败、3 跳过；`pnpm verify:pre-push`（8 GiB 堆）通过，`verify:release-inputs --source=HEAD` 为 `3119 inputs verified; 19 recorded material gaps retained`。
- 新建附注 tag `v3.27.6`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；不移动或覆盖既有 tag。GitHub 侧按 tag 先、cfworker 后的顺序推送，该顺序不替代分支推送。分支未在本版推送时须如实记录，不得声称已推送。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交，cfworker-remote 的 `public` 与主仓库构建产物一致；若同时推送了分支，则 `origin/main`（git.lemon.vin）应等于同一提交。

### v3.27.5 打包插件图标发行（2026-11-23）

- 根 `package.json` 的桌面版本由 `3.27.4` 更新为 `3.27.5`（补丁版本）。
- 发行包含 `v3.27.4` 之后、尚未推送到 `origin/main` 的全部 1 个提交（范围合计 26 文件、+518/-89）：`c214e79f` 为打包插件渲染图标，涉及共享协议 `packages/shared/src/plugin-icon.ts`、`lcode-protocol` 与 Worker 产物。
- 本版范围改动了被内嵌进 OAuth Worker 的共享协议与插件，但前序提交已同步重生成：发行前连续两次重建均得到 `Embedded plugin worker: 2977458 bytes`、源文件 `3015261 bytes`、git blob `838c70a6…`、SHA-256 `88f728b7…`，与 HEAD 已提交产物逐字节一致，工作树保持干净。因此本版无需单独提交 `worker-source.ts`；库存中 19 处 Worker 哈希引用（1 处 `inputs` 键 + 18 处内嵌 `sha256`）已由前序提交同步为 `88f728b7…`，基线 `verify-release-inputs --source=HEAD` 为 `3119 inputs verified; 19 recorded material gaps retained`。
- 版本升级后库存差异只应为根 manifest 摘要随版本字段变化；库存条目数、Worker 产物哈希与其余包版本／复制组件／原生归档计数保持不变，超出此范围的差异须停下核对。
- 提交内验证：`pnpm lint` 0 warning/0 error（4955 文件）；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5768 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm test:release`（8 GiB 堆）221 项中 218 通过、0 失败、3 跳过；`pnpm verify:pre-push`（8 GiB 堆）通过，`verify:release-inputs --source=HEAD` 为 `3119 inputs verified; 19 recorded material gaps retained`。
- 新建附注 tag `v3.27.5`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；不移动或覆盖既有 tag。GitHub 侧按 tag 先、cfworker 后的顺序推送，该顺序不替代分支推送。分支未在本版推送时须如实记录，不得声称已推送。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交，cfworker-remote 的 `public` 与主仓库构建产物一致；若同时推送了分支，则 `origin/main`（git.lemon.vin）应等于同一提交。

### v3.27.4 Amazon Quick 社区供应商与项目规则发行（2026-11-23）

- 根 `package.json` 的桌面版本由 `3.27.3` 更新为 `3.27.4`（补丁版本）。
- 发行包含 `v3.27.3` 之后、尚未推送到 `origin/main` 的全部 12 个提交（范围合计 180 文件、+13677/-871），按主题：
  - **社区供应商与 OAuth 插件**：`19ad9c80` 接入 Amazon Quick 社区供应商并复核 DuMate 更新、`9cff0cba` 吸收六个 OAuth 插件修复并保持 Host 边界。
  - **项目规则与目录解析**：`56ba2aec` 重整项目规则标签与文件弹框、`75a84594` 自动解析项目与成员目录规则、`3bdbc771` 将项目常驻规则方案调整为自动解析、`cb202f2e` 补充项目常驻规则优化方案、`ca5e3264` 修复同目录项目的提示词设置归属。
  - **提示词绑定与界面**：`3870c9a8` 跨项目共享提示词模型绑定、`11bee4ed` 在帮助菜单隐藏文档与社区入口、`191d7b89` 精简 IMPORTANT 提示为用户指令 directive、`18c13e4c` 简化 agent 安全指引。
  - **格式修正**：`0c1a89e4` 用 oxfmt 修正 `75a84594` 引入的 prompt-run-history e2e 测试格式问题，使 `fmt:check` 通过。
- 本版范围改动了被内嵌进 OAuth Worker 的供应商源与插件，但前序提交已同步重生成：发行前连续两次重建均得到 `Embedded plugin worker: 2976952 bytes`、源文件 `3014754 bytes`、git blob `32bdf608…`、SHA-256 `bc5541c0…`，与 HEAD 已提交产物逐字节一致，工作树保持干净。因此本版无需单独提交 `worker-source.ts`；库存中 19 处 Worker 哈希引用（1 处 `inputs` 键 + 18 处内嵌 `sha256`）已由前序提交同步为 `bc5541c0…`，基线 `verify-release-inputs --source=HEAD` 为 `3119 inputs verified; 19 recorded material gaps retained`。
- 版本升级后库存差异只应为根 manifest 摘要随版本字段变化；库存条目数、Worker 产物哈希与其余包版本／复制组件／原生归档计数保持不变，超出此范围的差异须停下核对。
- 提交内验证：`pnpm lint` 0 warning/0 error（4953 文件）；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5765 文件格式正确（格式修正提交后复跑通过）；`pnpm typecheck`（8 GiB 堆）通过；`pnpm test:release`（8 GiB 堆）221 项中 218 通过、0 失败、3 跳过；`pnpm verify:pre-push`（8 GiB 堆）通过，`verify:release-inputs --source=HEAD` 为 `3119 inputs verified; 19 recorded material gaps retained`。
- 新建附注 tag `v3.27.4`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；不移动或覆盖既有 tag。GitHub 侧按 tag 先、cfworker 后的顺序推送，该顺序不替代分支推送。分支未在本版推送时须如实记录，不得声称已推送。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交，cfworker-remote 的 `public` 与主仓库构建产物一致；若同时推送了分支，则 `origin/main`（git.lemon.vin）应等于同一提交。

### v3.27.3 独立项目组合与项目目录选择发行（2026-11-22）

- 根 `package.json` 的桌面版本由 `3.27.2` 更新为 `3.27.3`（补丁版本）。
- 发行包含 `v3.27.2` 之后、尚未推送到 `origin/main` 的全部 5 个提交（范围合计 89 文件、+1674/-676），按主题：
  - **项目组合与目录选择**：`05f7661f` 支持同一主目录的独立项目组合、`a682d218` 将已有项目目录选择移入项目工具栏、`ac0c23d8` 修复项目弹框子页切换时闪屏。
  - **CLI**：`7589fef0` 修正 Bash 常驻服务后台启动与等待提示。
  - **格式修正**：`8d32378f` 用 oxfmt 修正前序提交引入的侧边栏与会话面板格式问题，使 `fmt:check` 通过。
- 本版范围的提交改动了被内嵌进 OAuth Worker 的共享协议与 Worker 产物，但前序提交已同步重生成：发行前连续两次重建均得到 `Embedded plugin worker: 2888135 bytes`、git blob `08f15973…`、SHA-256 `ff01d559…`，与 HEAD 已提交产物一致，工作树保持干净。因此本版无需单独提交 `worker-source.ts`；库存中 18 处 Worker 哈希引用已由前序提交从 `2e4f0d4d…` 同步为 `ff01d559…`，本版版本升级后的库存差异只应为根 manifest 摘要变化。
- 版本升级后库存差异只应为根 manifest 摘要随版本字段变化（`package.json` 哈希 `fda54865… → 新值`）；库存条目数、Worker 产物哈希与其余包版本／复制组件／原生归档计数保持不变，超出此范围的差异须停下核对。
- 提交内验证：`pnpm lint` 0 warning/0 error（4920 文件）；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5725 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm test:release`（8 GiB 堆）221 项中 218 通过、0 失败、3 跳过；`pnpm verify:pre-push`（8 GiB 堆）通过，`verify:release-inputs --source=HEAD` 为 `3103 inputs verified; 19 recorded material gaps retained`。
- 新建附注 tag `v3.27.3`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；不移动或覆盖既有 tag。GitHub 侧按 tag 先、cfworker 后的顺序推送，该顺序不替代分支推送。分支未在本版推送时须如实记录，不得声称已推送。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交，cfworker-remote 的 `public` 与主仓库构建产物一致；若同时推送了分支，则 `origin/main`（git.lemon.vin）应等于同一提交。

### v3.27.2 项目提示词请求链路与 Worker/库存同步发行（2026-11-22）

- 根 `package.json` 的桌面版本由 `3.27.1` 更新为 `3.27.2`（补丁版本）。
- 发行包含 `v3.27.1` 之后、尚未推送到 `origin/main` 的全部 9 个提交（范围合计 46 文件、+1711/-350），按主题：
  - **提示词请求链路**：`1897ae2a` 将项目模型提示词放入 system 前缀、`c4392c2b` 在输入准入时解析项目提示词、`3c0afbcd` 执行模型切换时重载绑定提示词。
  - **提示词绑定与会话路径**：`51248a33` 在模型菜单刷新项目提示词绑定、`f46568fe` 在会话中就地确认已应用提示词、`d28ae6ef` 在兼容 Responses 请求中保留项目提示词、`c93b0a78` 在编辑后重提时携带项目提示词、`603eed54` 在提示词折叠处显示指针光标。
  - **生成产物同步**：`c0d594c1` 单独提交重生成的 OAuth Worker 与库存哈希同步，修复 `603eed54` 改动 `styles.css` 但未同步库存导致的核验失败。
- 本版范围改动了被内嵌进 OAuth Worker 的共享协议（`packages/shared/src/index.ts`），但前序提交未同步重生成产物；发行前连续两次重建均得到 `Embedded plugin worker: 2887689 bytes`、git blob `21c78275…`、SHA-256 `2e4f0d4d…`，与 HEAD 已提交的 `f5a2aff4…` 不一致。按「生成产物应重建、勿手改」规则提交重生成版本，库存中 18 处 `worker-source.ts` 哈希引用由 `2f1fe28e…` 同步为 `2e4f0d4d…`；同时把 `603eed54` 已提交的 `styles.css` 哈希在 2 处引用由 `0fb33956…` 同步为 `dbf990a7…`，修复该提交留下的库存漂移。产物字节数保持 `2887689`，其余包版本／复制组件／原生归档计数不变。生成产物提交前后 `--source=index`、`--source=HEAD` 均为 `3103 inputs verified; 19 recorded material gaps retained`。
- 版本升级后库存差异只应为根 manifest 摘要随版本字段变化（`package.json` 哈希 `89594699… → 新值`）；库存条目数、Worker 产物哈希与其余包版本／复制组件／原生归档计数保持不变，超出此范围的差异须停下核对。
- 提交内验证：`pnpm lint` 0 warning/0 error（4919 文件）；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5723 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm test:release`（8 GiB 堆）221 项中 218 通过、0 失败、3 跳过；`pnpm verify:pre-push`（8 GiB 堆）通过，`verify:release-inputs --source=HEAD` 为 `3103 inputs verified; 19 recorded material gaps retained`。
- 新建附注 tag `v3.27.2`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；不移动或覆盖既有 tag。GitHub 侧按 tag 先、cfworker 后的顺序推送，该顺序不替代分支推送。分支未在本版推送时须如实记录，不得声称已推送。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 从 tag 提交树重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交，cfworker-remote 的 `public` 与主仓库构建产物一致；若同时推送了分支，则 `origin/main`（git.lemon.vin）应等于同一提交。

### v3.27.1 项目提示词管理与共享协议 Worker 重生成发行（2026-11-22）

- 根 `package.json` 的桌面版本由 `3.27.0` 更新为 `3.27.1`（补丁版本）。
- 发行包含 `v3.27.0` 之后、尚未推送到 `origin/main` 的全部 6 个提交（范围合计 85 文件、+4261/-111），按主题：
  - **项目提示词计划与实时指令**：`6959f24f` 管理项目提示词计划与实时指令、`2340e9e0` 将提示词整理为两级设置目录。
  - **提示词绑定与版本管理**：`4c88de32` 将项目提示词绑定选定 provider 模型、`5bbca2ea` 厘清提示词设置并管理提示词版本、`d736992a` 将提示词编辑合并到单一弹窗。
  - **Worker 重生成准备**：`53859328` 单独提交重生成的 OAuth Worker 与同步后的库存哈希。
- 本版范围的前 5 个提交改动了被内嵌进 OAuth Worker 的共享协议文件（`packages/shared` 下的指令文件契约、lcode-protocol-v4 命令、输入意图、prompt 管理等），但未同步重生成产物；发行前连续两次重建均得到 `Embedded plugin worker: 2887689 bytes`、git blob `f5a2aff4…`、SHA-256 `2f1fe28e…`，与 HEAD 已提交的 `ff8cb306…` 不一致。按「生成产物应重建、勿手改」规则提交重生成版本，库存中 18 处 `worker-source.ts` 哈希引用（1 处 `inputs` 键 + 17 处内嵌 `sha256`）已由库存生成器由 `a86bd783…` 同步为 `2f1fe28e…`；产物字节由 `2884790` 变为 `2887689`，其余包版本／复制组件／原生归档计数不变。Worker 重生成提交前后 `--source=index`、`--source=HEAD` 均为 `3103 inputs verified; 19 recorded material gaps retained`。
- 版本升级后库存差异只应为根 manifest 摘要随版本字段变化（`package.json` 哈希 `f398c0cc… → 新值`）；库存条目数、Worker 产物哈希与其余包版本／复制组件／原生归档计数保持不变，超出此范围的差异须停下核对。
- 提交内验证：`pnpm lint` 0 warning/0 error（4917 文件）；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5721 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm test:release`（8 GiB 堆）221 项中 218 通过、0 失败、3 跳过；`pnpm verify:pre-push`（8 GiB 堆）通过，`verify:release-inputs --source=HEAD` 为 `3103 inputs verified; 19 recorded material gaps retained`。
- 新建附注 tag `v3.27.1`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；不移动或覆盖既有 tag。GitHub 侧按 tag 先、cfworker 后的顺序推送，该顺序不替代分支推送。分支未在本版推送时须如实记录，不得声称已推送。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交，cfworker-remote 的 `public` 与主仓库构建产物一致；若同时推送了分支，则 `origin/main`（git.lemon.vin）应等于同一提交。

### v3.27.0 工作区 Agent 驻留回收与 Provider 请求头设置 UI 发行（2026-11-21）

- 根 `package.json` 的桌面版本由 `3.26.9` 更新为 `3.27.0`（次版本，本轮含工作区 Agent 生命周期调整与设置 UI 改动）。
- 发行包含 `v3.26.9` 之后、尚未推送到 `origin/main` 的全部 5 个提交（范围合计 32 文件、+849/-255），按主题：
  - **工作区 Agent 驻留与冷启动**：`41454465` 延迟空闲检查后回收工作区、`798e0f09` 消除被动启动触发并追踪需求、`72968910` 冷发送前恢复有作用域的会话（v4 gateway 命令、`session-resident-pool`、`workspace-idle-state`、`lcodeAgentProcessManager` 与协议测试）。
  - **Provider 请求头设置 UI**：`ccdff512` 改为弹窗打开请求头并去掉多余滚动、`4e5aa442` 用共享组件统一样式（含 zh-CN/en-US 文案、E2E fixture 与 spec）。
- 提交内验证：`pnpm lint` 0 warning/0 error（4895 文件）；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5698 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm test:release`（8 GiB 堆）221 项中 218 通过、0 失败、3 跳过；`pnpm verify:pre-push`（8 GiB 堆）通过，`verify:release-inputs --source=HEAD` 为 `3103 inputs verified; 19 recorded material gaps retained`。
- 本版范围确实改动了内嵌 OAuth Worker 的输入与产物：`worker-source.ts` 的 git blob 由 `a4f393c5…` 变为 `ff8cb306…`、SHA-256 由 `9d4af372…` 变为 `a86bd783…`，产物字节由 `2884767` 变为 `2884790`；该变化已由前序提交 `41454465` 同步生成，库存中 18 处 `worker-source.ts` 哈希引用（1 处 `inputs` 键 + 17 处内嵌 `sha256`）已同步更新。连续两次重建均得到 `Embedded plugin worker: 2884790 bytes`、blob `ff8cb306…`、SHA-256 `a86bd783…`，与 HEAD 已提交产物逐字节一致，工作树保持干净，本版无需单独提交 `worker-source.ts`。差异只落在 Worker 产物与其内嵌引用上，其余包版本／复制组件／原生归档计数不变，符合「前序提交已同步生成 Worker」的处理规则。
- 版本升级后库存差异只应为根 manifest 摘要随版本字段变化（`package.json` 哈希 `908272cd… → 新值`）；库存条目数、Worker 产物哈希与其余包版本／复制组件／原生归档计数保持不变，超出此范围的差异须停下核对。
- 新建附注 tag `v3.27.0`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；不移动或覆盖既有 tag。GitHub 侧按 tag 先、cfworker 后的顺序推送，该顺序不替代分支推送。分支未在本版推送时须如实记录，不得声称已推送。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。

### v3.26.9 API 请求头覆盖、远端大响应与工作流历史恢复发行（2026-11-20）

- 根 `package.json` 的桌面版本由 `3.26.8` 更新为 `3.26.9`（补丁版本）。
- 发行包含 `v3.26.8` 之后、尚未推送到 `origin/main` 的全部 4 个提交（范围合计 58 文件、+2168/-786），按主题：
  - **API Provider 请求头**：`a706d192` 支持 API provider 请求头覆盖；`b56d57db` 使请求头与 key 控制项对齐（含设置 UI 与 i18n）。
  - **远控大响应**：`a81d2ef4` 保留较大的远程控制 RPC 响应（帧泵/隧道分片与桌面控制调整）。
  - **工作流历史恢复**：`f9e1bfcb` 在工作流所有权受阻时仍保持历史可用（v4 gateway 查询/订阅与桥接）。
- 提交内验证：`pnpm lint` 0 warning/0 error（4895 文件）；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5698 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm test:release`（8 GiB 堆）221 项中 218 通过、0 失败、3 跳过；`pnpm verify:pre-push`（8 GiB 堆）通过，`verify:release-inputs --source=HEAD` 为 `3103 inputs verified; 19 recorded material gaps retained`。
- 本版范围确实改动了内嵌 OAuth Worker 的输入与产物：`worker-source.ts` 的 git blob 由 `544f8b79…` 变为 `a4f393c5…`、SHA-256 由 `69c3b287…` 变为 `9d4af372…`，产物字节由 `2884674` 变为 `2884767`；该变化已由前序提交 `f9e1bfcb` 同步生成，库存中 18 处 `worker-source.ts` 哈希引用（1 处 `inputs` 键 + 17 处内嵌 `sha256`）已同步更新。连续两次重建均得到 `Embedded plugin worker: 2884767 bytes`、blob `a4f393c5…`、SHA-256 `9d4af372…`，与 HEAD 已提交产物逐字节一致，工作树保持干净，本版无需单独提交 `worker-source.ts`。差异只落在 Worker 产物与其内嵌引用上，其余包版本／复制组件／原生归档计数不变，符合「前序提交已同步生成 Worker」的处理规则。
- 版本升级后库存差异只应为根 manifest 摘要随版本字段变化（`package.json` 哈希 `da0b2b40… → 新值`）；库存条目数、Worker 产物哈希与其余包版本／复制组件／原生归档计数保持不变，超出此范围的差异须停下核对。
- 新建附注 tag `v3.26.9`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；不移动或覆盖既有 tag。GitHub 侧按 tag 先、cfworker 后的顺序推送，该顺序不替代分支推送。分支未在本版推送时须如实记录，不得声称已推送。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。

### v3.26.8 Agent 工具往返与上下文精简发行（2026-11-19）

- 根 `package.json` 的桌面版本由 `3.26.7` 更新为 `3.26.8`（补丁版本）。
- 发行包含 `v3.26.7` 之后、尚未推送到 `origin/main` 的全部 1 个提交（范围合计 18 文件、+351/-56）：`828ba6e5 perf(agent): reduce tool round trips and repeated context`，减少工具往返与重复上下文注入（含 bash 验证输出、工具结果策略、上下文分节与会话投影同步的调整）。
- 提交内验证：`pnpm lint` 0 warning/0 error（4893 文件）；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5694 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm test:release`（8 GiB 堆）221 项中 218 通过、0 失败、3 跳过；`pnpm verify:pre-push`（8 GiB 堆）通过，`verify:release-inputs --source=HEAD` 为 `3103 inputs verified; 19 recorded material gaps retained`。
- 本版范围改动了被内嵌进 Worker 产物的参考文件 `.agents/skills/feature-boundary-planner/references/lcode-feature-graph.yaml`，但连续两次重建 `worker-source.ts` 均得到 `Embedded plugin worker: 2884674 bytes`、git blob `544f8b79…`、SHA-256 `69c3b287…`，与 HEAD 已提交产物逐字节一致，工作树保持干净。说明该参考文件改动未进入 Worker 产物，无需重新生成 `worker-source.ts`，也不产生新的内嵌哈希引用差异；若重建与 HEAD 不一致，才按生成产物规则处理后重核库存。
- 版本升级后库存差异只应为根 manifest 摘要随版本字段变化（`package.json` 哈希 `0c61acde… → 新值`）；库存条目数、Worker 产物哈希与其余包版本／复制组件／原生归档计数保持不变，超出此范围的差异须停下核对。
- 新建附注 tag `v3.26.8`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；不移动或覆盖既有 tag。GitHub 侧按 tag 先、cfworker 后的顺序推送，该顺序不替代分支推送。分支未在本版推送时须如实记录，不得声称已推送。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。

### v3.26.7 工作区 Agent 冷启动与空驻留回收发行（2026-11-19）

- 根 `package.json` 的桌面版本由 `3.26.6` 更新为 `3.26.7`（补丁版本）。
- 发行包含 `v3.26.6` 之后、尚未推送到 `origin/main` 的全部 2 个提交（范围合计 36 文件、+900/-93），按主题：
  - **空驻留回收**：`b209b035` 回收无需求的本地工作区 Agent。
  - **冷启动加速**：`3f4afbd3` 缩短工作区 Agent 冷打开时间。
- 提交内验证：`pnpm lint` 0 warning/0 error（4893 文件）；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5694 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm test:release`（8 GiB 堆）221 项中 218 通过、0 失败、3 跳过；`pnpm verify:pre-push`（8 GiB 堆）通过，`verify:release-inputs --source=HEAD` 为 `3103 inputs verified; 19 recorded material gaps retained`。
- 本版范围确实改动了内嵌 OAuth Worker 的输入与产物：`worker-source.ts` 的 git blob 由 `3b80625d…` 变为 `544f8b79…`、SHA-256 由 `e66f6b96…` 变为 `69c3b287…`，产物字节由 `2884563` 变为 `2884674`；该变化已由前序提交 `b209b035` 同步生成，库存中 18 处 `worker-source.ts` 哈希引用（1 处 `inputs` 键 + 17 处内嵌 `sha256`）已同步更新。连续两次重建均得到 `Embedded plugin worker: 2884674 bytes`、blob `544f8b79…`、SHA-256 `69c3b287…`，与 HEAD 已提交产物逐字节一致，工作树保持干净，本版无需单独提交 `worker-source.ts`。差异仅落在 Worker 产物与其内嵌引用上，其余包版本／复制组件／原生归档计数不变，符合「前序提交已同步生成 Worker」的处理规则。
- 版本升级后库存差异只应为根 manifest 摘要随版本字段变化（`package.json` 哈希 `bd8491a4… → 新值`）；库存条目数、Worker 产物哈希与其余包版本／复制组件／原生归档计数保持不变，超出此范围的差异须停下核对。
- 新建附注 tag `v3.26.7`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；不移动或覆盖既有 tag。GitHub 侧按 tag 先、cfworker 后的顺序推送，该顺序不替代分支推送。分支未在本版推送时须如实记录，不得声称已推送。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交，cfworker-remote 的 `public` 与主仓库构建产物一致；若同时推送了分支，则 `origin/main`（git.lemon.vin）应等于同一提交。

### v3.26.6 执行位置优先级与工作区 Agent 驻留发行（2026-11-19）

- 根 `package.json` 的桌面版本由 `3.26.5` 更新为 `3.26.6`（补丁版本）。
- 发行包含 `v3.26.5` 之后、尚未推送到 `origin/main` 的全部 3 个提交（范围合计 24 文件、+793/-157），按主题：
  - **项目执行规则区分**：`648a25eb` 在设置中区分项目级执行规则。
  - **执行位置布局抖动**：`d9d16199` 防止 composer 执行位置切换时的布局跳动。
  - **工作区 Agent 驻留**：`76176a09` 按需求绑定工作区 Agent 驻留，避免无需求时常驻。
- 提交内验证：`pnpm lint` 0 warning/0 error（4892 文件）；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5692 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm test:release`（8 GiB 堆）221 项中 218 通过、0 失败、3 跳过；`pnpm verify:pre-push`（8 GiB 堆）通过，`verify:release-inputs --source=HEAD` 为 `3103 inputs verified; 19 recorded material gaps retained`。
- 本版范围未触及内嵌 OAuth Worker 的输入（`worker.mjs`、vendor 源、manifest、构建脚本均未变化），`worker-source.ts` 在 `v3.26.5..HEAD` 间 blob 保持不变；连续两次重建均得到 `Embedded plugin worker: 2884563 bytes`、git blob `3b80625d…`，与 HEAD 已提交产物逐字节一致，工作树保持干净，本版无需提交 `worker-source.ts`。
- 版本升级后库存差异只应为根 manifest 摘要随版本字段变化（`package.json` 哈希 `b4ae91d3… → 新值`）；库存条目数、Worker 产物哈希与其余包版本／复制组件／原生归档计数保持不变，超出此范围的差异须停下核对。
- 新建附注 tag `v3.26.6`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支推送到自建 `origin`（git.lemon.vin）的 `main`。本版分支推送携带 `v3.26.5` 发行提交 `16f6fdb` 之后的 3 个提交；不移动或覆盖既有 tag。GitHub 侧按 tag 先、cfworker 后的顺序推送，该顺序不替代分支推送。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemonllhon/Code` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.26.5 无项目会话分流与桌面差量升级发行（2026-11-19）

- 根 `package.json` 的桌面版本由 `3.26.4` 更新为 `3.26.5`（补丁版本）。
- 发行包含 `v3.26.4` 之后、尚未推送到 `origin/main` 的全部 4 个提交（范围合计 51 文件、+2274/-450），按主题：
  - **项目无关会话与 agy 登录流程拆分**：`83a5815c` 分离无项目会话与 agy 登录流程（1 提交）。
  - **桌面差量升级**：`e6510c86` 客户端差量下载桌面更新，保留完整包兜底（1 提交）。
  - **许可证快照遍历修正**：`8b77047d` 遍历 pnpm 快照而不展开依赖树（1 提交）。
  - **新会话执行位置优先级**：`373b2b83` 设置中优先展示新会话执行位置（1 提交）。
- 提交内验证：`pnpm lint` 0 warning/0 error（4889 文件）；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5687 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm test:release`（8 GiB 堆）221 项中 218 通过、0 失败、3 跳过；`pnpm verify:pre-push`（8 GiB 堆）通过，`verify:release-inputs --source=HEAD` 为 `3103 inputs verified; 19 recorded material gaps retained`。
- 本版范围确实改动了内嵌 OAuth Worker 的输入：`vendor-agy-patch.mjs` 与相关 vendor patch 变化，前序提交已同步重生成产物；连续两次重建均得到 `Embedded plugin worker: 2884563 bytes`、git blob `3b80625d…`、SHA-256 `e66f6b96…`，与 HEAD 已提交产物逐字节一致，工作树保持干净，本版无需单独提交 `worker-source.ts`。范围内 `worker-source.ts` 哈希已由 `89685d68…` 更新为 `e66f6b96…`，库存中 17 处内嵌 `sha256` 引用同步更新；差异仅落在 Worker 产物与其内嵌引用、根 manifest 摘要上，其余包版本／复制组件／原生归档计数不变，符合「前序提交已同步生成 Worker」的处理规则。
- 版本升级后库存差异共两处、均已核对合法：① 根 manifest 摘要随版本字段变化（`package.json` 哈希 `8b7541a0… → b4ae91d3…`）；② `notInstalled` 中两条原生归档条目（`@napi-rs/canvas-android-arm64`、`@napi-rs/canvas-linux-riscv64-gnu`，版本均 `0.1.100`）顺序互换。②由本版范围内的 `8b77047d` 许可证扫描器修正（遍历 pnpm 快照而不展开依赖树）引起，连续三次重生成顺序一致（`linux-riscv64-gnu`、`android-arm64`），为确定性产物；两条目的集合与版本完全不变、仅顺序不同，属良性。除此之外库存条目数、Worker 产物哈希与其余包版本／复制组件／原生归档计数均保持不变；超出此范围的差异须停下核对。重生成前已连续两次确定性重建 Worker 并与 HEAD 比对一致，扫描器捕获的 `worker-source.ts` 哈希即为最终产物哈希。
- 新建附注 tag `v3.26.5`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。本版分支推送携带 `v3.26.4` 发行提交 `2e38fb0` 之后的 4 个提交；不移动或覆盖既有 tag。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemonllhon/Code` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.26.4 历史助手旁白上下文隔离发行（2026-11-19）

- 根 `package.json` 的桌面版本由 `3.26.3` 更新为 `3.26.4`（补丁版本）。
- 发行包含 `v3.26.3` 之后、尚未推送到 `origin/main` 的全部 1 个提交（范围合计 28 文件、+922/-98）：`24ba9790` 将历史助手旁白折叠并隔离为独立段落索引，避免其污染实时模型上下文与记忆召回的可信来源，并为该边界补充回归测试与规格说明。
- 提交内验证：`pnpm lint` 0 warning/0 error（4885 文件）；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5682 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm test:release`（8 GiB 堆）223 项中 220 通过、0 失败、3 跳过；`pnpm verify:pre-push`（8 GiB 堆）通过，`verify:release-inputs --source=HEAD` 为 `3103 inputs verified; 19 recorded material gaps retained`。
- 本版范围未触及内嵌 OAuth Worker 的输入（`worker.mjs`、vendor 源、manifest、构建脚本均未变化）；连续两次重建仍得到 `Embedded plugin worker: 2884158 bytes`、git blob `4e72a5f4…`，与 HEAD 已提交产物逐字节一致，工作树保持干净，本版无需提交 `worker-source.ts`。
- 版本升级后库存差异只应为根 manifest 摘要随版本字段变化（`package.json` 哈希 `2d0d1a80… → 新值`）；库存条目数、Worker 产物哈希与其余包版本／复制组件／原生归档计数保持不变，超出此范围的差异须停下核对。
- 新建附注 tag `v3.26.4`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。本版分支推送携带 `v3.26.3` 发行提交 `0eca7dbf` 之后的 1 个提交；不移动或覆盖既有 tag。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemonllhon/Code` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.26.3 Antigravity CLI 自动下载与 OAuth 代理热更新发行（2026-11-18）

- 根 `package.json` 的桌面版本由 `3.26.2` 更新为 `3.26.3`（补丁版本）。
- 发行包含 `v3.26.2` 之后、尚未推送到 `origin/main` 的全部 2 个提交（范围合计 64 文件、+5273/-459），按主题：
  - **登录时自动下载缺失的 Antigravity CLI**：`3da31c2e` 在登录时下载缺失的 Antigravity CLI（29 文件、+1773/-82）。
  - **热更新 provider 代理连接并诊断 ACP 启动失败**：`b2eea821` 热更新 provider 代理连接并诊断 ACP 启动失败（45 文件、+3537/-414）。
- 提交内验证：`pnpm lint` 0 warning/0 error（4885 文件）；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5681 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm test:release`（8 GiB 堆）223 项中 220 通过、0 失败、3 跳过；`pnpm verify:pre-push`（8 GiB 堆）通过，`verify:release-inputs --source=HEAD` 为 `3103 inputs verified; 19 recorded material gaps retained`（因新增 agy-cli 安装／启动／网络租约输入，输入数由 `3099` 增至 `3103`）。
- 内嵌 OAuth Worker 产物已在本版范围内由前序提交同步，无需本版单独提交：本版范围确实改动了 Worker 输入（`worker.mjs`、`agy-cli-install.mjs`、`connection.ts`、`tool-continuation.ts`、多个 vendor patch），但前序提交已重新生成产物；连续两次重建均得到 `Embedded plugin worker: 2884158 bytes`、git blob `4e72a5f4…`、SHA-256 `89685d68…`，与 HEAD 已提交产物逐字节一致，工作树保持干净。范围内 `worker-source.ts` 哈希已由 `68fd1b96…` 更新为 `4e72a5f4…`，库存中 16 处内嵌 `sha256` 引用由 `79f8f7bf…` 同步更新为 `89685d68…`；符合「Worker 输入变化不等于产物漂移，前序提交已同步生成 Worker」的处理规则。
- 版本升级后库存差异只应为根 manifest 摘要随版本字段变化（`package.json` 哈希 `41106378… → 新值`）；库存条目数、Worker 产物哈希与其余包版本／复制组件／原生归档计数保持不变，超出此范围的差异须停下核对。
- 新建附注 tag `v3.26.3`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。本版分支推送携带 `v3.26.2` 发行提交 `3d06d351` 之后的 2 个提交；不移动或覆盖既有 tag。上一版 `v3.26.2` 的 tag 曾因 `github.com:443` 连接超时未能推送，本版推送完成后须逐项核对远端实际对象。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemonllhon/Code` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.26.2 Antigravity CLI 供应商升级发行（2026-11-18）

- 根 `package.json` 的桌面版本由 `3.26.1` 更新为 `3.26.2`（补丁版本）。
- 发行包含 `v3.26.1` 之后、尚未推送到 `origin/main` 的全部 7 个提交（范围合计 166 文件、+18768/-1674），按主题：
  - **改进侧边栏标签导航与可见性**：`10ed3ccf` 改进侧边栏标签导航与可见性（13 文件、+437/-101）。
  - **吸收上游更新并加入本地 agy CLI**：`c52f4703` 吸收上游供应商更新并新增本地 agy CLI（76 文件、+15678/-258）。
  - **读取 Linux agy 登录态并诊断 keyring 前置条件**：`4bc53508` 读取 Linux 端 agy 登录信息并诊断 keyring 前置条件（17 文件、+464/-44）。
  - **桌面各平台以 Node 模式启动 agy MCP**：`01674144` 在桌面各平台以 Node 模式启动 agy MCP（18 文件、+314/-30）。
  - **移除旧 Antigravity HTTP 通道**：`b664e505` 移除遗留的 Antigravity HTTP 通道（60 文件、+643/-1283）。
  - **agy-cli 改名为 antigravity-cli**：`9cda728a` 将 agy-cli 重命名为 antigravity-cli（54 文件、+1379/-159）。
  - **桌面 agent 解析 provider auth 身份**：`caefb1e4` 修复桌面 agent 中 provider auth 身份的解析（3 文件、+54/-0）。
- 提交内验证：`pnpm lint` 0 warning/0 error（4859 文件）；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5649 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm test:release`（8 GiB 堆）223 项中 220 通过、0 失败、3 跳过；`pnpm verify:pre-push`（8 GiB 堆）通过，`verify:release-inputs --source=HEAD` 与 `--source=index` 均为 `3099 inputs verified; 19 recorded material gaps retained`（因新增 agy-cli vendor 输入，输入数由 `3078` 增至 `3099`）。
- 内嵌 OAuth Worker 产物已在本版范围内由前序提交同步，无需本版单独提交：本版范围确实改动了 Worker 输入（`worker.mjs`、agy-cli vendor 源、多个 patch），但前序提交已重新生成产物；连续两次重建均得到 `Embedded plugin worker: 2869034 bytes`、git blob `68fd1b96…`、SHA-256 `79f8f7bf…`，与 HEAD 已提交产物逐字节一致，工作树保持干净。范围内 `worker-source.ts` 哈希已由 `8f35fb43…` 更新为 `68fd1b96…`，库存中 16 处内嵌 `sha256` 引用同步更新；符合「Worker 输入变化不等于产物漂移，前序提交已同步生成 Worker」的处理规则。
- 版本升级后库存差异只应为根 manifest 摘要随版本字段变化（`package.json` 哈希 `e48b17f8… → 41106378…`）；本版前序提交另已同步新增 agy-cli vendor 输入、复制组件数由 `43` 增至 `45`、`THIRD-PARTY-NOTICES.md` 由 `2038769` 增至 `2040837` 字节，这些均在范围内提交中完成，版本升级本身只改根 manifest 摘要；超出此范围的差异须停下核对。
- 新建附注 tag `v3.26.2`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。本版分支推送携带 `v3.26.1` 发行提交 `460433d6` 之后的 7 个提交；不移动或覆盖既有 tag。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。上一版 `v3.26.1` 的 tag 与分支均已推送并远端核对一致，cfworker-remote 的 `main` 亦已核对。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemonllhon/Code` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.26.1 工作集成员复用与侧边栏仓库预览发行（2026-11-18）

- 根 `package.json` 的桌面版本由 `3.26.0` 更新为 `3.26.1`（补丁版本）。
- 发行包含 `v3.26.0` 之后、尚未推送到 `origin/main` 的全部 4 个提交（范围合计 59 文件、+1562/-199），按主题：
  - **复用源项目执行集成员**：`471402e3` 从源项目复用执行集成员（29 文件、+630/-95）。
  - **复用成员会话保留在源项目下**：`ebc6a803` 将复用的成员会话保留在其源项目下（27 文件、+294/-28）。
  - **任务索引校验保留工作集引用**：`ebfdb374` 在任务索引校验时保留工作集引用（11 文件、+259/-39）。
  - **侧边栏工作集仓库预览不挤占会话**：`55089f53` 预览工作集仓库时不挤占聊天会话（10 文件、+435/-93）。
- 提交内验证：`pnpm lint` 0 warning/0 error（4842 文件）；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5625 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm test:release`（8 GiB 堆）222 项中 219 通过、0 失败、3 跳过；`pnpm verify:pre-push`（8 GiB 堆）通过，`verify:release-inputs --source=HEAD` 与 `--source=index` 均为 `3078 inputs verified; 19 recorded material gaps retained`。
- 内嵌 OAuth Worker 产物已在本版范围内由前序提交同步，无需本版单独提交：连续两次重建均得到 `Embedded plugin worker: 2629377 bytes`、git blob `8f35fb43…`、SHA-256 `54cbc3d0…`，与 HEAD 已提交产物逐字节一致，工作树保持干净。范围内 `worker-source.ts` 哈希已由 `b86dcc73…` 更新为 `54cbc3d0…`，库存中 16 处内嵌 `sha256` 引用同步更新，其余包版本／复制组件／原生归档计数保持不变；符合「前序提交已同步生成 Worker」的处理规则。
- 版本升级后库存差异只应为根 manifest 摘要随版本字段变化（`package.json` 哈希 `21b07b02… → e48b17f8…`）；库存条目数、Worker 产物哈希与其余包版本／复制组件／原生归档计数保持不变，超出此范围的差异须停下核对。
- 新建附注 tag `v3.26.1`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。本版分支推送携带 `v3.26.0` 发行提交 `8b6bbba1` 之后的 4 个提交；不移动或覆盖既有 tag。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。上一版 `v3.26.0` 的 tag 与分支均已推送并远端核对一致，cfworker-remote 的 `main` 亦已核对。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemonllhon/Code` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.26.0 工作树仓库恢复与工作集删除发行（2026-11-18）

- 根 `package.json` 的桌面版本由 `3.25.9` 更新为 `3.26.0`（次版本）。
- 发行包含 `v3.25.9` 之后、尚未推送到 `origin/main` 的全部 4 个提交（范围合计 103 文件、+3672/-605），按主题：
  - **长会话反馈与发行核验增强**：`b9326217` 改进长会话反馈与发行核验（28 文件、+852/-208）。
  - **隐藏不可用工作集模式并缩短草稿提示**：`3981b1c4` 隐藏不可用的工作集模式并缩短草稿提示（9 文件、+118/-35）。
  - **支持工作集删除并保留项目范围**：`26280501` 支持工作集删除并在删除后保留项目范围（51 文件、+1492/-168）。
  - **恢复已删除仓库并管理共享工作集**：`55dde747` 恢复已删除仓库并管理共享工作集（46 文件、+1262/-246）。
- 提交内验证：`pnpm lint` 0 warning/0 error（4837 文件）；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5619 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm test:release`（8 GiB 堆）222 项中 219 通过、0 失败、3 跳过；`pnpm verify:pre-push`（8 GiB 堆）通过，`verify:release-inputs --source=HEAD` 与 `--source=index` 均为 `3078 inputs verified; 19 recorded material gaps retained`。
- 内嵌 OAuth Worker 产物已在本版范围内由前序提交同步，无需本版单独提交：连续两次重建均得到 `Embedded plugin worker: 2629133 bytes`、git blob `a95da398…`、SHA-256 `b86dcc73…`，与 HEAD 已提交产物逐字节一致，工作树保持干净。范围内 `worker-source.ts` 哈希已由 `15c792e7…` 更新为 `b86dcc73…`，库存中 16 处内嵌 `sha256` 引用同步更新，其余包版本／复制组件／原生归档计数保持不变；符合「前序提交已同步生成 Worker」的处理规则。
- 版本升级后库存差异只应为根 manifest 摘要随版本字段变化（`package.json` 哈希 `8e6a8654… → 21b07b02…`）；库存条目数、Worker 产物哈希与其余包版本／复制组件／原生归档计数保持不变，超出此范围的差异须停下核对。
- 新建附注 tag `v3.26.0`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。本版分支推送携带 `v3.25.9` 发行提交 `f19d33b4` 之后的 4 个提交；不移动或覆盖既有 tag。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。上一版 `v3.25.9` 的 tag 与分支均已推送并远端核对一致，cfworker-remote 的 `main` 亦已核对。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemonllhon/Code` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.25.9 Git 凭证结算与陈旧运行时上下文修复发行（2026-11-17）

- 根 `package.json` 的桌面版本由 `3.25.8` 更新为 `3.25.9`（补丁版本）。
- 发行包含 `v3.25.8` 之后、尚未推送到 `origin/main` 的全部 3 个提交（范围合计 35 文件、+1167/-178），按主题：
  - **命令完成后释放待处理 Git 凭证**：`54f696b4` 修复 Git 凭证执行在命令完成后释放待处理凭证，将 `gitCredentialRequestSchema` 的 `operation` 扩展为 `get/approve/reject/release` 并补齐结算约束（18 文件、+727/-150），同步 `specs/git-account-routing.md` 与 `packages/services/src/git-management/CONTRACT.md`。
  - **停止传播陈旧运行时描述**：`58ac8ef0` 阻止过时运行时／模型描述进入记忆召回与请求上下文（16 文件、+422/-10），同步 `specs/request-context-quality-optimization-plan.md`。
  - **同步内嵌 OAuth Worker 与库存**：`9e3a3d9d` 提交确定性重生成的 `worker-source.ts` 与 `third-party/inventory.json`（2 文件、+18/-18）。
- 提交内验证：`pnpm lint` 0 warning/0 error；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5603 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm test:release`（8 GiB 堆）218 项中 215 通过、0 失败、3 跳过；`pnpm verify:pre-push`（8 GiB 堆）通过，`verify:release-inputs --source=HEAD` 为 `3078 inputs verified; 19 recorded material gaps retained`。
- 内嵌 OAuth Worker 产物本版更新一次（`9e3a3d9d`）：连续两次重生成均得到 `Embedded plugin worker: 2628928 bytes`、`worker-source.ts` SHA-256 `15c792e7…`（git blob `06b5effd…`），确定性成立。范围内 `plugins/`、`worker.mjs`、`manifest.json`、vendor 源、patch 与构建脚本均未变；但构建脚本注明 shared 协议会进入 Worker 打包（`checkin-reply.mjs` 从 `@lcode/shared` 导入 schema），而 `54f696b4` 改动了共享凭证 schema（`gitAuthentication.ts` 与 `lcode-protocol/index.ts`），产物字节由上一版 `2628900` 增至 `2628928`。差异只落在 Worker 产物本身与其 16 处内嵌 `sha256` 引用（`62092c63… → 15c792e7…`），其余包版本／复制组件／原生归档计数保持不变；超出此范围须停下核对。
- 版本升级后库存差异只应为根 manifest 摘要随版本字段变化（`package.json` 哈希 `279c3c4a… → 60cdbb67…`）；库存条目数、Worker 产物哈希与其余包版本／复制组件／原生归档计数保持不变，超出此范围的差异须停下核对。
- 新建附注 tag `v3.25.9`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。本版分支推送携带 `v3.25.8` 发行提交 `aa5e042b` 之后的 `54f696b4`、`58ac8ef0` 与发行提交；不移动或覆盖既有 tag。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。上一版 `v3.25.8` 的 tag 已推送并在远端核对一致，但 cfworker-remote 的 `main` 推送此前因系统凭据封锁未完成，本版需一并补齐并逐项核对远端对象。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemonllhon/Code` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.25.8 工作树项目协作与草稿工作集发行（2026-11-17）

- 根 `package.json` 的桌面版本由 `3.25.7` 更新为 `3.25.8`（补丁版本）。
- 发行包含 `v3.25.7` 之后、尚未推送到 `origin/main` 的全部 7 个提交（范围合计 99 文件、+3495/-537），按主题：
  - **浏览器工作树访客路由到原工作区**：`f286e823` 修正工作树访客的 origin workspace 路由（12 文件、+436/-10）。
  - **工作树管理范围与设置分栏**：`6af0d8af` 关联管理范围并拆分设置标签页（15 文件、+551/-174）。
  - **对账已移除与缺失的项目工作树**：`3bd7c2c2` 协调执行集已移除／缺失工作树（45 文件、+1189/-276）。
  - **刷新内嵌 Worker 与库存哈希**：`8db0cdd5` 同步生成的 Worker 与库存摘要（2 文件、+18/-18）。
  - **灵活草稿工作集选择与项目身份保留**：`c10833cf` 编辑输入时允许灵活选择草稿工作集并保留项目身份（17 文件、+587/-27）。
  - **空归档工作集与隐藏归档选项**：`3982b957` 管理空归档工作集并隐藏归档选项（30 文件、+725/-43）。
  - **同步内嵌 OAuth Worker 与库存**：`79891acc` 同步生成的 Worker 与库存摘要（2 文件、+18/-18）。
- 提交内验证：`pnpm lint` 0 warning/0 error；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5603 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm test:release`（8 GiB 堆）218 项中 215 通过、0 失败、3 跳过；`pnpm verify:pre-push`（8 GiB 堆）通过，`verify:release-inputs --source=HEAD` 为 `3078 inputs verified; 19 recorded material gaps retained`、desktop-agent-sync 7/7、lint 0/0、architecture 0 violation。
- 内嵌 OAuth Worker 产物在范围内两次更新（`8db0cdd5`、`79891acc`），均为构建工具链 minify 差异（case 2）：worker 输入文件（`worker.mjs`、`manifest.json`、vendor 源、patch、构建脚本）自上一版均未变，连续两次重生成均得到 `Embedded plugin worker: 2628900 bytes`、`worker-source.ts` SHA-256 `62092c63…`，确定性成立；差异只落在 Worker 产物本身与其 16 处内嵌 `sha256` 引用（`02ada729… → 62092c63…`），其余包版本／复制组件／原生归档计数保持不变。发行前基线 `node scripts/verify-release-inputs.mjs --source=HEAD` 为 `3078 inputs verified; 19 recorded material gaps retained`。
- 版本升级后库存差异只应为根 manifest 摘要随版本字段变化（`package.json` 哈希 `14069456… → 279c3c4a…`）；库存条目数、Worker 产物哈希与其余包版本／复制组件／原生归档计数保持不变，超出此范围的差异须停下核对。
- 新建附注 tag `v3.25.8`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。`v3.25.7` 的分支推送此前因 git.lemon.vin SSH 端口连接中断未完成，本版分支推送将携带该累计状态；不移动或覆盖既有 tag。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemonllhon/Code` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.25.7 Windows 原生归档解压修复发行（2026-11-17）

- 根 `package.json` 的桌面版本由 `3.25.6` 更新为 `3.25.7`（补丁版本）。
- 发行包含 `v3.25.6` 之后、尚未推送到 `origin/main` 的唯一 1 个提交（范围合计 4 文件、+143/-1）：`7faf9ab4` 隔离 Windows ZIP 解压与 PowerShell 模块（4 文件、+143/-1），修复 win-arm64 job 中 `Expand-Archive` 误加载 PowerShell 7 Archive 模块导致原生搜索工具准备失败；详见下方「Windows ZIP 解压与 PowerShell 模块隔离」段落。
- 提交内验证：`pnpm lint` 0 warning/0 error；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5587 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm test:release`（8 GiB 堆）218 项中 215 通过、0 失败、3 跳过；`pnpm verify:pre-push`（8 GiB 堆）通过，`verify:release-inputs --source=HEAD` 为 `3078 inputs verified; 19 recorded material gaps retained`、desktop-agent-sync 7/7、lint 0/0、architecture 0 violation。
- 内嵌 OAuth Worker 已在前序提交同步且本版未变：连续两次重建均得到 `Embedded plugin worker: 2628223 bytes`、`worker-source.ts` SHA-256 `ed61344a…`，与 HEAD 已提交产物一致且工作树保持干净，本版无需单独提交 `worker-source.ts`。发行前基线 `node scripts/verify-release-inputs.mjs --source=HEAD` 为 `3078 inputs verified; 19 recorded material gaps retained`。
- 版本升级后库存差异只应为根 manifest 摘要随版本字段变化（`package.json` 哈希 `4287b450… → 14069456…`）；库存条目数、Worker 产物哈希与其余包版本／复制组件／原生归档计数保持不变，超出此范围的差异须停下核对。
- 新建附注 tag `v3.25.7`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。不移动或覆盖既有 tag。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemonllhon/Code` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### Windows ZIP 解压与 PowerShell 模块隔离（2026-11-17）

- 已确认 `v3.25.6` 的 `win-arm64` job 在准备原生搜索工具时失败：`powershell.exe` 继承 runner 的 PowerShell 7 模块路径，`Expand-Archive` 加载了 PowerShell 7 的 Archive 模块并调用 .NET Framework 不支持的三参数解压重载；非终止错误后继续报找不到 `ugrep.exe`。日志来自 Actions run `43920158310`、job `133487066192`。
- `scripts/prebuilt-binary-extract.mjs` 是预编译归档校验、临时解压、目标二进制验证和最终复制的唯一入口。Windows ZIP 不依赖自动发现的 Archive 模块，改用系统 PowerShell 可用的 .NET `ZipFile` 双参数解压接口；解压异常必须使子进程非零退出，保留原始解压错误，不再伪装为二进制缺失。
- 继续先检查固定归档 SHA-256，在唯一临时目录解压，验证目标架构成功后才覆盖正式文件；路径按 PowerShell 字符串字面量转义。不改变 Unix unzip/tar 路径、发布矩阵、原生工具版本及归档。失败不覆盖原目标文件；清理失败不掩盖主错误。
- 验收：注入不兼容的高版本 Archive 模块后仍正确解压包含空格、中文、单引号的 ZIP 路径；损坏 ZIP 返回原解压失败并保留已有目标；验证拒绝不覆盖目标；用仓库内真实 win32-arm64 ugrep/ripgrep 归档完成 SHA 和 PE 架构验证。回归进入 `test:release`。
- 本轮只修复源码与本地提交；既有 tag 的重跑仍使用原提交，不自动修改 tag、发布版本或重新调度发行。
- 验证记录：注入不兼容 Archive 模块的专项修改前失败、修改后 4/4 通过；真实 Windows ARM64 两个归档通过 SHA 与 PE 校验。`pnpm test:release` 218 项中 215 通过、0 失败、3 因宿主平台跳过；根 `pnpm typecheck`、`pnpm lint`、本次格式与架构检查通过（baseline/new 均 0）。未在远端 runner 重跑整包，不能把本地通过等同于 GitHub 六平台发布完成。

### v3.25.6 工作树项目管理、草稿分支拆分与项目成员同步发行（2026-11-17）

- 根 `package.json` 的桌面版本由 `3.25.4` 更新为 `3.25.6`（补丁版本）。基线时工作区存在并行会话留下的 `3.25.5` 版本升级草稿（仅改 `package.json` 与本发行 spec），`v3.25.5` 从未打 tag 或推送、不构成已发布版本；按用户明确要求直接升至 `3.25.6`。
- 发行包含 `v3.25.4` 之后、尚未推送到 `origin/main` 的全部 5 个提交（范围合计 79 文件、+3215/-361），按主题：
  - **拆分草稿 base refs 与新分支名**：`4645221f` 分离草稿基线引用与新分支命名（31 文件、+706/-102），同步 `specs/worktree-branch-naming.md`、`specs/worktree-explicit-draft-branch.md`。
  - **输入准入时同步新增项目成员**：`d39b496b` 在输入准入阶段同步新增的项目成员（32 文件、+1051/-37），同步 `specs/execution-set-project-sync.md`、`specs/sidebar-project-collaboration-enhancement.md`；`.gitignore` 新增 1 行放行 `!/packages/web/test/sidebar-execution-set-sync.test.mjs`。
  - **编辑输入时刷新项目 scope**：`78f2b1fa` 编辑输入时刷新项目作用域（5 文件、+132/-5），同步 `specs/execution-set-project-sync.md`。
  - **管理已保存项目与协作工作树**：`b626e0e8` 管理已保存项目与协作工作树（22 文件、+1309/-200），同步 `specs/worktree-management-projects.md`、`specs/worktree-management-settings.md`；`.gitignore` 新增 4 行放行 `worktree-management-projects` 测试、`worktree-management-audit` 夹具与 `worktreeManagementProjects` 源码／测试。
  - **同步内嵌 OAuth Worker 与库存**：`6a7f0bb6` 提交重生成的 `worker-source.ts` 与 `third-party/inventory.json`（2 文件、+18/-18），内嵌字节 `2626839 → 2628223`、`sha256` 引用 `0d13c17e… → ed61344a…`。
  - `.gitignore` 在范围内合计新增 5 行反向放行规则。
- 提交内验证：`pnpm lint` 0 warning/0 error；`pnpm architecture:check --changed` 0 violation（baseline 0、new 0）；`pnpm fmt:check` 5586 文件格式正确；`pnpm typecheck`（8 GiB 堆）通过；`pnpm test:release`（8 GiB 堆）214 项中 211 通过、0 失败、3 跳过；`pnpm verify:pre-push`（8 GiB 堆）通过，`verify:release-inputs --source=HEAD` 为 `3078 inputs verified; 19 recorded material gaps retained`、desktop-agent-sync 7/7、lint 0/0、architecture 0 violation。
- 内嵌 OAuth Worker 已在前序提交 `6a7f0bb6` 同步：本版连续两次重建均得到 `Embedded plugin worker: 2628223 bytes`、`worker-source.ts` SHA-256 `ed61344a…`，与 HEAD 已提交产物一致且工作树保持干净，确认「Worker 输入变化本身不等于产物漂移」，本版无需再单独提交 `worker-source.ts`。发行前基线 `node scripts/verify-release-inputs.mjs --source=HEAD` 为 `3078 inputs verified; 19 recorded material gaps retained`。
- 版本升级后库存差异只应为根 manifest 摘要随版本字段变化（`package.json` 哈希 `9ea4879d… → 4287b450…`）；库存条目数、Worker 产物哈希与其余包版本／复制组件／原生归档计数保持不变，超出此范围的差异须停下核对。
- 新建附注 tag `v3.25.6`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。不移动或覆盖既有 tag。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemonllhon/Code` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.25.4 OAuth 供应商升级、DuMate 接入与隐私强化发行（2026-11-16）

- 根 `package.json` 的桌面版本由 `3.25.3` 更新为 `3.25.4`（补丁版本）。
- 发行包含 `v3.25.3` 之后、尚未推送到 `origin/main` 的全部 4 个提交（范围合计 116 文件、+17538/-716），按主题：
  - **吸收上游审阅后的 OAuth 改进**：`1c713956` 升级并修复现有 OAuth 供应商（55 文件、+12395/-609），同步 `specs/oauth-provider-upgrade-2026-11-16.md`、`specs/upstream-absorption-2026-11-16-lcode.md` 与 `specs/upstream-absorption-2026-11-16/` 下的提交／文件／包固定清单。
  - **接入社区百度 DuMate 认证**：`c200fb3d` 新增 DuMate 供应商（39 文件、+3163/-41），同步 `specs/dumate-provider-2026-11-16.md`；`.gitignore` 新增 1 行放行 `!/packages/web/test/provider-dumate.test.mjs`。
  - **Magpie 脱敏改进评估**：`4567903d` 记录下一轮上游隐私审阅（1 文件、+186），同步 `specs/upstream-absorption-2026-11-16-privacy-review.md`。
  - **强化秘密检测与媒体控件**：`235a0ae4` 加强隐私处理（33 文件、+1842/-114），同步 `specs/privacy-enhancement-2026-11-16.md`、`specs/privacy-reasoning-replay.md`、`specs/provider-management-context-privacy-redesign.md` 与 `specs/upstream-absorption-2026-11-16-privacy-review.md`。
- 提交内验证：上述各提交均带对应单测／夹具并通过。发行门禁按 lint、架构检查（`--changed`）、格式检查、typecheck（8 GiB 堆）、发行回归的顺序实跑，全部通过：`pnpm lint`（0 warning / 0 error，4798 文件）、`pnpm architecture:check --changed`（编辑前后各一次，均 `violations: 0` / `baseline: 0` / `new: 0`）、`pnpm fmt:check`（5571 文件全部格式正确）、`pnpm typecheck`（exit 0）、`pnpm test:release`（214 项，211 通过 / 0 失败 / 3 跳过）、`pnpm verify:pre-push`（exit 0，其中 `--source=HEAD` 为 `3078 inputs verified; 19 recorded material gaps retained`、desktop-agent-sync 7/7、lint 0/0、架构 0 违规）。架构无新增违规；本机无 `gh` CLI、WebFetch 未暴露，未连接用户真实 SSH 主机做在线验收。
- 内嵌 OAuth Worker 产物已在本范围内重生成（非漏生成）：`1c713956`／`c200fb3d` 改动了被内嵌进 Worker 的 `worker.mjs`、`manifest.json`、`vendor/*` 源与 `dumate` 新增包，并同步提交了 `worker-source.ts`、`third-party/inventory.json`、`THIRD-PARTY-NOTICES.md`、`third-party/copied-components.json`。本版重生成前连续两次构建均得到 `Embedded plugin worker: 2626839 bytes`、`worker-source.ts` SHA-256 `0d13c17e…`，与 HEAD 已提交产物完全一致，重生成后工作区无差异，确认确定性且无遗漏；Worker 内嵌字节由 `v3.25.3` 的 `2523161` 增至 `2626839`。按「生成产物应重建、勿手改」的硬规则，无需再改动 Worker。基线 `--source=HEAD` 为 `3078 inputs verified; 19 recorded material gaps retained`，许可证检查通过（`1714` 个实装包、构建依赖复核 26 项）。
- 工作区本次干净，无并行会话未提交改动；因本版提交已完整重生成库存输入与 Worker，版本升级后重生成库存应只在根 manifest 摘要随版本字段变化（`package.json` 哈希 `d4779eef…` → 新值），库存条目数、`worker-source` 哈希与其他计数保持不变；实跑确认库存仅 1 行变化（`package.json` 哈希 `d4779eef… → 9ea4879d…`），证书声明 `1205` 包版本／`43` 复制组件／`18` 原生归档、`2038769 bytes` 无变化；若出现额外差异先停下核对。
- 新建附注 tag `v3.25.4`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。不移动或覆盖既有 tag。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemonllhon/Code` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.25.3 MCP 版本探测超时可配置与远端重连会话收敛发行（2026-11-11）

- 根 `package.json` 的桌面版本由 `3.25.2` 更新为 `3.25.3`（补丁版本）。
- 发行包含 `v3.25.2` 之后、尚未推送到 `origin/main` 的全部 4 个提交（范围合计 44 文件、+1479/-121），按主题：
  - **更新器下载前复核最新版本**：`ee83e2ad` 在下载前重新核对最新 Release（6 文件、+450/-66），同步 `specs/desktop-direct-update.md`。
  - **远端重连后会话同步收敛**：`5ac091e9` 让会话同步在重连后收敛（8 文件、+480/-18），同步 `specs/remote-workspace-connection-lifecycle.md`。
  - **MCP 版本协商探测超时可配置**：`5ef30fae` 新增 `versionProbeTimeoutMs` 配置（23 文件、+465/-10），改动 `packages/shared/src/mcp.ts`、`packages/shared/src/lcode-protocol/index.ts` 与 CLI 协议层（`protocol-mcp-config.ts` 等），同步 `specs/mcp-client-compatibility.md`。
  - **MCP 超时配置文档**：`ec264820` 补充版本探测超时配置说明（8 文件、+88/-31），同步 `specs/lcode-guide-builtin-plugin.md`。
  - `.gitignore` 在范围内新增 3 行反向放行规则（`mcp-version-probe` 相关测试与夹具）。
- 提交内验证：上述各提交均带对应单测／夹具并通过。发行门禁按 lint、架构检查（`--changed`）、格式检查、typecheck（8 GiB 堆）、发行回归的顺序实跑，全部通过：`pnpm lint`（0 warning / 0 error，4785 文件）、`pnpm architecture:check --changed`（编辑前后各一次，均 `violations: 0` / `baseline: 0` / `new: 0`）、`pnpm fmt:check`（5553 文件全部格式正确）、`pnpm typecheck`（exit 0）、`pnpm test:release`（214 项，211 通过 / 0 失败 / 3 跳过）、`pnpm verify:pre-push`（exit 0，其中 `--source=HEAD` 为 `3057 inputs verified; 19 recorded material gaps retained`、desktop-agent-sync 7/7、lint 0/0、架构 0 违规）。架构无新增违规；本机无 `gh` CLI、WebFetch 未暴露，未连接用户真实 SSH 主机做在线验收。
- 本版内嵌 OAuth Worker 产物补重生成（case 1）：`5ef30fae` 改动了被内嵌进 Worker 的共享协议 schema（`packages/shared/src/mcp.ts` +9 行、`packages/shared/src/lcode-protocol/index.ts` +2 行），新增 `versionProbeTimeoutMs` 字段，但没有同步重生成 `worker-source.ts`。本版重生成后 Worker 产物字节由 `2,523,039` 增至 `2,523,161`（+122），`worker-source.ts` 文件长度 `2,553,219 → 2,553,341`；逐字符比对确认差异仅为新增的 `versionProbeTimeoutMs` schema 字段；连跑两次重生成，产物 SHA-256 均为 `176cd5b8…`，确定性成立。vendor `manifest.json`、patch、`worker.mjs`、构建脚本与锁文件自 `v3.25.2` 起均无变化，排除构建工具链 minify 差异。按「生成产物应重建、勿手改」的硬规则，重生成的 `worker-source.ts` 随本版发行提交一并提交。库存生成器同步更新 `worker-source.ts` 输入哈希 `6293fb57… → 176cd5b8…` 与 15 处内嵌 `sha256` 引用（共 16 组差异），差异只落在受影响的 Worker 产物与其内嵌引用上；其余包版本／复制组件／原生归档计数保持 1203 / 38 / 18，`THIRD-PARTY-NOTICES.md` 无变化，库存输入总数保持 3057。本版库存再叠加根 manifest 的版本摘要变化（`package.json` 哈希 `f358c5f6… → d4779eef…`，仅随版本字段更新）。
- 工作区本次干净，无并行会话未提交改动，`fmt:check` 全库通过。
- 新建附注 tag `v3.25.3`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。不移动或覆盖既有 tag。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemonllhon/Code` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.25.2 远端重连归属保持与大批量调用栈安全发行（2026-11-11）

- 根 `package.json` 的桌面版本由 `3.25.1` 更新为 `3.25.2`（补丁版本）。
- 发行包含 `v3.25.1` 之后、尚未推送到 `origin/main` 的全部 5 个提交（范围合计 46 文件、+2348/-141），按主题：
  - **搜索容量与运行时内存准入**：`613d2a12` 扩大搜索容量并按运行时内存自适应 Agent 准入（10 文件、+564/-35），同步 `specs/adaptive-runtime-memory.md` 与 `specs/search-capacity-admission.md`。
  - **远端重连归属保持**：`80f76818` 在重连后保留 task owner，新增远端 Host 连接注册与附件路由（26 文件、+1268/-85），改动 `packages/shared/src/handshake.ts`、`validation.ts` 与 Desktop/Server/UI 多处，同步 `specs/remote-provider-account-relay.md` 与 `specs/remote-workspace-connection-lifecycle.md`；该提交同步重生成 `worker-source.ts` 与库存。
  - **关闭边界与 relay 状态刷新**：`236a111b` 为远端关闭过程加边界并在重连时刷新 relay 状态（8 文件、+210/-9）。
  - **大批量 diff 与会话恢复调用栈安全**：`430f3e55` 避免大型 diff 与会话恢复时的调用栈溢出（9 文件、+190/-16），同步 `specs/large-batch-call-stack-safety.md`。
  - **在线历史水合回归**：`abe4ac60` 用实时历史水合验证上述调用栈修复（3 文件、+121/-1）。
  - `.gitignore` 在范围内新增 3 行放行规则。
- 提交内验证：上述各提交均带对应单测／夹具并通过；发行门禁依次通过（`lint` 0 warnings / 0 errors、架构检查 `--changed` 0/0/0、`fmt:check` 全库 5548 文件通过、`typecheck` 通过、`test:release` 205 项中 202 通过 / 0 失败 / 3 跳过、`verify:pre-push` 退出码 0）；无新增架构违规；未连接用户真实 SSH 主机做在线验收。
- 工作区本次干净，无并行会话未提交改动，`fmt:check` 全库通过。
- 内嵌 OAuth Worker 产物与库存（case 1 补重生成，已由 `80f76818` 提交）：`80f76818` 改动了被内嵌进 Worker 的共享握手／校验依赖（`handshake.ts`、`validation.ts`），重生成 `worker-source.ts`（字节由 `2,522,993` 增至 `2,523,039`，+46），并同步 `third-party/inventory.json`：`worker-source.ts` 输入哈希 `e04656e3… → 6293fb57…`，以及 15 处内嵌 `sha256` 引用（共 16 组差异）。本版重生成 Worker 产出 `2,523,039` 字节、与已提交内容逐字节一致（无 git diff），`.agents/skills/feature-boundary-planner/references/` 下参考文件自 `v3.25.1` 起无变化。按「额外差异须定位到具体产物与内嵌引用」的规则核对：已提交差异只落在受影响的 Worker 产物与其内嵌引用上，属合法补重生成；其余包版本／复制组件／原生归档计数保持 1203 / 38 / 18，库存输入总数保持 3057。本版库存仅再叠加根 manifest 的版本摘要变化（`package.json` 哈希 `4d194ece… → f358c5f6…`），`THIRD-PARTY-NOTICES.md` 无变化；发行前 `node scripts/verify-release-inputs.mjs --source=HEAD` 已覆盖 3057 个输入、保留 19 项已登记材料缺口。
- 新建附注 tag `v3.25.2`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。不移动或覆盖既有 tag。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemonllhon/Code` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.25.1 同主机跨项目会话引用发行（2026-11-11）

- 根 `package.json` 的桌面版本由 `3.25.0` 更新为 `3.25.1`（补丁版本）。
- 发行包含 `v3.25.0` 之后、尚未推送到 `origin/main` 的全部 1 个提交：`c341d2d8 fix(session-reference): allow explicit cross-project references on the same host`，允许同一 Host 下显式跨项目引用会话，更新 `apps/lcode-cli/packages/core/src/session-context/`（`context-capsule.ts`、新增 `referenced-session-read.ts` 与 218 行单测）、`tool/handlers/read-session-context.ts`、UI（`TaskListItem.tsx`、`v4/sessionReferenceDragDrop.ts` 与测试）、`web` 会话引用拖拽夹具（新增 `session-reference-drag.ts`、`session-reference-drag.test.mjs`，调整 `conversation-send.tsx`），同步 `specs/session-context-workspace-isolation.md` 与 `specs/session-reference-drag.md`，`.gitignore` 新增 2 条反向放行规则以纳入新测试与夹具。共 13 文件、+581/-63。
- 提交内验证：该提交带对应单测／夹具并通过；发行门禁依次通过（`lint` 0 warnings / 0 errors、架构检查 `--changed` 0/0/0、`fmt:check` 全库 5539 文件通过、`typecheck` 通过、`test:release` 205 项中 202 通过 / 0 失败 / 3 跳过）；无新增架构违规；未连接用户真实 SSH 主机做在线验收。
- 工作区存在并行会话留下的未跟踪／未提交改动（搜索容量准入与运行时内存预算相关），与本次发行无关，不纳入发行提交与 tag；按既有约定单独对发行相关文件核对格式，其余门禁照常执行。
- 内嵌 OAuth Worker 产物：本版提交未触及任何库存输入，也未改动被内嵌进 Worker 的参考文件。重生成 `worker-source.ts` 产出与已提交内容一致（无 git diff）；`third-party/inventory.json` 唯一差异为根 manifest 的版本摘要变化（`package.json` 哈希 `6ab62db6… → 4d194ece…`），`worker-source.ts` 输入哈希与内嵌 `sha256` 引用不变，包版本／复制组件／原生归档计数保持 1203 / 38 / 18，库存输入总数保持 3057；`THIRD-PARTY-NOTICES.md` 无变化。发行前 `node scripts/verify-release-inputs.mjs --source=HEAD` 已覆盖 3057 个输入、保留 19 项已登记材料缺口。
- 新建附注 tag `v3.25.1`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。不移动或覆盖既有 tag。
- 发行输入以提交对象为准：提交前用 `node scripts/verify-release-inputs.mjs --source=index` 核验暂存树，发行提交生成后用 `--source=HEAD` 复核；本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemonllhon/Code` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.25.0 工作树偏好暴露与侧边栏子项重排发行（2026-11-11）

- 根 `package.json` 的桌面版本由 `3.24.9` 更新为 `3.25.0`（次版本）。
- 发行包含 `v3.24.9` 之后、尚未推送到 `origin/main` 的全部 3 个提交，按主题：
  - **发行门禁 lint 修正**：`875ce2e7` 修正 `packages/web/test/fixtures/worktree-ui.tsx` 在 `688f24ec` 增至 401 行触发的 `oxlint max-lines`（上限 400；`.oxlintrc.json` 仅豁免 `*.test.ts(x)`/`*.spec.ts(x)` 与 i18n locales，不含 fixtures）。沿用同目录 `sidebar-organization.tsx` 的既有做法，加文件级 `/* eslint-disable max-lines -- ... */` 注释（中文说明原因），单独提交、不放宽业务代码行数约束。该夹具不是库存输入，修正不影响库存哈希。
  - **工作树创建/删除/命名偏好暴露**：`688f24ec` 暴露工作树创建、缺失目录删除与命名语言偏好，更新 `bootstrap/src/lcode-protocol/worktree-task-name.ts`（及测试）、`services/src/lcode-agent/worktreeRequests.ts`（及测试）、`services/src/worktree/*`（CONTRACT 与 `worktreeMissingRemoval.integration.test.ts`）、`shared/src/lcode-protocol/index.ts`、`shared/src/worktreeExecution.ts`/`worktreeManagement.ts`、UI（`WorktreeSidebarRow.tsx`、`useOpenWorktreeSettings.ts`、`i18n/locales/worktreeFlexibility.ts`、`WorktreeGeneralSettings.tsx`、`WorktreeSettingsProject.tsx`、`WorktreeSettingsSection.tsx`、`worktreeSidebarStore.ts`）、`web` 工作树夹具与 `worktree-management-usability.test.mjs`、`sidebar-child-sorting.test.mjs`，同步 `specs/worktree-management-usability.md` 与 `.agents/skills/feature-boundary-planner/references/lcode-feature-graph.yaml`（+7 行）；并重生成 `worker-source.ts`、同步 `third-party/inventory.json`。
  - **项目与工作树聊天可重排**：`bfce049b` 允许在侧边栏重排项目与工作树聊天，更新 `services/src/sidebar-organization/CONTRACT.md`、UI（`TaskList.tsx`、`TaskListItem.tsx`、`SidebarEntryInteraction.tsx`、`SidebarProjectEntry.tsx`、`UnifiedSidebarTree.tsx`、`sidebarChildTimeline.ts`、`useUnifiedSidebarProjection.tsx`、`WorkspaceSidebarItem.tsx`、`WorkspaceTimelineTasksSection.tsx`）、`lib/sidebarChildOrder.ts`（及测试）与 `sidebarOrganization.ts`、`web` 侧边栏夹具与 `sidebar-child-sorting.test.mjs`，同步 `specs/sidebar-sorting.md`。
  - 提交内验证：2 个功能提交均带对应单测/夹具并通过；发行门禁首轮 `lint` 因 `worktree-ui.tsx` 越界失败，按既有约定以单独提交 `875ce2e7` 修正后重跑全部门禁通过（`lint` 0 warnings / 0 errors、架构检查 0/0/0、`fmt:check` 全通过、`typecheck` 通过、`test:release` 202 通过 / 0 失败 / 3 跳过）；无新增架构违规；未连接用户真实 SSH 主机做在线验收。
- 内嵌 OAuth Worker 产物：`688f24ec` 改动了被内嵌进 Worker 的参考文件 `lcode-feature-graph.yaml`（+7 行），该提交已重生成 `worker-source.ts`（字节由 `2,522,862` 增至 `2,522,993`），本次发行重生成脚本产出与已提交内容逐字节一致（仅 CRLF/LF 归一化差异）。对应 `third-party/inventory.json` 已在该提交同步：`worker-source.ts` 输入哈希由 `bbaee466…` 更新为 `e04656e3…`，并同步更新 15 处内嵌 `sha256` 引用（共 16 组差异），其余包版本／复制组件／原生归档计数保持不变（1203 / 38 / 18）。按「额外差异须定位到具体产物与内嵌引用」的规则核对：差异只落在受影响的 Worker 产物与其内嵌引用上，属合法补重生成。本次发行重生成库存仅再叠加根 manifest 的版本摘要变化（`package.json` 哈希 `80bf233e… → 6ab62db6…`），库存输入总数保持 3057。
- 新建附注 tag `v3.25.0`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemonllhon/Code` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.24.9 侧边栏聚焦视图排序稳定性发行（2026-11-11）

- 根 `package.json` 的桌面版本由 `3.24.8` 更新为 `3.24.9`（补丁版本）。
- 发行包含 `v3.24.8` 之后、尚未推送到 `origin/main` 的全部 1 个提交：
  - **侧边栏聚焦视图排序稳定性**：`3edebbf0` 让聚焦视图下的排序稳定一致，更新 `TaskListItem.tsx`、`WorkspaceTimelineTasksSection.tsx`、`WorkspaceSidebar/*`（`SidebarEntryInteraction.tsx`、新增 `SidebarFocusEmpty.tsx`、`SidebarOrganizeChoices.tsx`、`SidebarSectionHeader.tsx`、`SidebarSortContextMenu.tsx`、新增 `sidebarFocusProjection.ts`/`sidebarSectionTimeline.ts` 及 `sidebarFocusProjection.test.ts`、`sidebarText.ts`、`useUnifiedSidebarProjection.tsx`）、`hooks/useSidebarWorktrees.ts`、`lib/sidebarOrganization.ts` 及测试，补齐 `web` 侧边栏排序夹具与 `sidebar-sorting.test.mjs`/`sidebar-sorting-mobile.test.mjs`，同步 `specs/sidebar-sorting.md` 与 `specs/sidebar-organization-redesign.md`。
  - 提交内验证：该提交带对应单测/夹具并通过；根 `typecheck`、`lint`、`fmt:check`、架构检查与提交前检查通过，无新增架构违规；未连接用户真实 SSH 主机做在线验收。
- 内嵌 OAuth Worker 产物：`v3.24.7` 已重生成（`worker-source.ts` 字节 `2,522,862`），本次发行重生成脚本产出与已提交内容逐字节一致（仅 CRLF/LF 归一化差异），库存 `worker-source.ts` 输入条目与内嵌 `sha256` 引用均不变（本提交只触及 UI/侧边栏与 Web 夹具）。库存复制组件 38、包版本 1203、原生归档 18 均不变；根 manifest 摘要随版本字段变化，库存输入总数保持 3057（`inventory.json` 唯一差异即 `package.json` 哈希行）。
- 新建附注 tag `v3.24.9`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemonllhon/Code` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.24.8 失败编辑依据新鲜读取证据恢复发行（2026-11-10）

- 根 `package.json` 的桌面版本由 `3.24.7` 更新为 `3.24.8`（补丁版本）。
- 发行包含 `v3.24.7` 之后、尚未推送到 `origin/main` 的全部 1 个提交：
  - **失败编辑依据新鲜读取证据恢复**：`55469cbc` 在编辑失败时用最新读取状态恢复，更新 `bootstrap/src/lcode-protocol`（`message-mapper.ts` 与 `edit-recovery-metadata.test.ts`）、`core/src/agent/read-file-state-hydrator.ts`、`core/src/runtime/methods/*`（`resume.ts`、`rewind-message.ts`、`turn-tool-result-persistence.ts`、`edit-read-recovery.test.ts`）、`core/src/tool/*`（`read-file-state.ts`、`read-file-state-invalidation.ts`、`execution-context.ts`、`types.ts`）、`core/src/tool/executor/*`（`call-execution-context.ts`、`call-handler-execution.ts`、`call-handler-failure.ts`）与 `core/src/tool/handlers/*`（新增 `edit-read-recovery.ts` 及测试/测试支撑，更新 `edit-replacements.ts`、`edit.ts`），同步 `specs/edit-read-recovery.md`。
  - 提交内验证：该提交带对应单测/夹具并通过；根 `typecheck`、`lint`、`fmt:check`、架构检查与提交前检查通过，无新增架构违规；未连接用户真实 SSH 主机做在线验收。
- 内嵌 OAuth Worker 产物：`v3.24.7` 已重生成（`worker-source.ts` 字节 `2,522,862`），本次发行重生成脚本产出与已提交内容逐字节一致（仅 CRLF/LF 归一化差异），库存 `worker-source.ts` 输入条目与内嵌 `sha256` 引用均不变（本提交未触及 `provider-node`/`network-transport`/vendor 认证源）。库存复制组件 38、包版本 1203、原生归档 18 均不变；根 manifest 摘要随版本字段变化，库存输入总数保持 3057（`inventory.json` 唯一差异即 `package.json` 哈希行）。
- 新建附注 tag `v3.24.8`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemonllhon/Code` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.24.7 远程连接诊断、清单重试边界与嵌套签出幂等发行（2026-11-09）

- 根 `package.json` 的桌面版本由 `3.24.6` 更新为 `3.24.7`（补丁版本）。
- 发行包含 `v3.24.6` 之后、尚未推送到 `origin/main` 的全部 3 个提交，按主题：
  - **远程连接诊断**：`facb8086` 保留失败连接日志并诊断 SSH 握手各阶段，更新 `server/src/remote`（`ssh-backend.ts`、`sshAuth.ts`、`sshHandshake.test.ts`）、UI（`Root.tsx`、`useRemoteDeviceManagement.ts`、`useReconnectingRemoteWorkspaceLogs.ts`、`useRemoteWorkspaceHistory.ts`、`RemoteDevicesSection.tsx`）与 `web` 夹具/测试，同步 `specs/remote-device-management.md`。
  - **清单重试边界与 Host 代理诊断**：`b2508fca` 为远程清单请求加上重试上限并暴露 Host 代理诊断，更新 `desktop/src/host/index.ts`、`provider-node/src/network-transport.ts` 与重生成的 `worker-source.ts`、`provider-node/src/provider-network.test.ts`、`server/src/remote/*`（`remoteAssetCache.ts`、`remoteAssetInstaller.ts`、`remoteAssetNetwork.ts`、`remoteManifestRequest.ts` 及测试）、`package.json` 的 `test:remote-assets` 脚本，同步 `specs/remote-manifest-request.md` 与 `third-party/inventory.json`。
  - **嵌套签出文件目标幂等**：`35eacf46` 让嵌套签出的文件目标可重复执行，更新 `ui/src/worktreeFileTarget.ts` 及测试、`web` 侧边栏文件树夹具/测试，同步 `specs/sidebar-file-tree-navigation.md`。
  - 提交内验证：上述各提交均带对应单测/夹具并通过；根 `typecheck`、`lint`、`fmt:check`、架构检查与提交前检查通过，无新增架构违规；未连接用户真实 SSH 主机做在线验收。
- 内嵌 OAuth Worker 产物：已在提交 `b2508fca` 随 `network-transport.ts` 更新重生成 `worker-source.ts`（字节由 `2,522,698` 增至 `2,522,862`，来自内嵌网络传输层的重试/代理诊断逻辑），本次发行重生成脚本产出与已提交内容逐字节一致（仅 CRLF/LF 归一化差异），库存 `worker-source.ts` 输入条目随内容变化、内嵌 `sha256` 引用因 vendor 源未变而保持不变。库存复制组件 38、包版本 1203、原生归档 18 均不变；根 manifest 摘要随版本字段变化，库存输入总数保持 3057。
- 新建附注 tag `v3.24.7`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemonllhon/Code` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.24.6 MCP 工具发现与提供商策略遵从、对话内宠物控件清理发行（2026-11-09）

- 根 `package.json` 的桌面版本由 `3.24.5` 更新为 `3.24.6`（补丁版本）。
- 发行包含 `v3.24.5` 之后、尚未推送到 `origin/main` 的全部 2 个提交，按主题：
  - **MCP 工具发现与提供商策略遵从**：`fc9b6897` 在上下文运行时发现 MCP 工具并遵从提供商策略，更新 `adapters/src/logging`（`serialize.ts` 与用量序列化测试）、`contracts/src/tools/capability-discovery.ts`、`core/src/runtime/*`（capability-exposure、capability-groups、turn-loop、compact、subagent、embedded-search-branch、runtime-tools）、`core/src/tool/*`（capability-mcp 测试、tool-search）、`ui/src/settings/model-provider-section/ProviderPolicyPanel.tsx`、`ui/src/i18n/locales/providerManagement.ts` 与 `web` 夹具/测试（`provider-context-policy.test.mjs`、`provider-management.tsx`），同步 `specs/context-compression-and-provider-errors.md`、`specs/on-demand-capability-recall-plan.md`、`specs/provider-management-context-privacy-redesign.md`。
  - **对话内宠物控件清理**：`652ec389` 移除对话中遗留的桌面宠物控件，更新 `desktop/scripts/*`（宠物窗口/市场 e2e 夹具）、`ui/src/hooks/useDesktopPetWindow.ts`、`ui/src/i18n/locales/petMarket.ts`、`ui/src/pet-market/*`（`DesktopPetSurface.tsx`、`PetMarketDialog.tsx`）、`ui/src/quick-conversation/QuickConversationSurface.tsx` 与 `web` 夹具/测试、对应 e2e，同步 `specs/desktop-pet-window.md`、`specs/pet-display-preferences.md`、`specs/pet-market*.md`、`specs/quick-conversation*.md`。
  - 提交内验证：上述各提交均带对应单测/夹具并通过；根 `typecheck`、`lint`、`fmt:check`、架构检查与提交前检查通过，无新增架构违规；未连接用户真实 SSH 主机做在线验收。
- 内嵌 OAuth Worker 产物：`v3.24.5` 已重生成（`worker-source.ts` 字节 `2,522,698`），本次发行重生成脚本产出与已提交内容逐字节一致（仅 CRLF/LF 归一化差异），库存 `worker-source.ts` 输入条目与内嵌 `sha256` 引用均不变。库存复制组件 38、包版本 1203、原生归档 18 均不变；根 manifest 摘要随版本字段变化，库存输入总数保持 3057。
- 新建附注 tag `v3.24.6`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemonllhon/Code` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.24.5 11 月上游 OAuth 吸收、桌面宠物收敛与 MCP 预连接恢复发行（2026-11-09）

- 根 `package.json` 的桌面版本由 `3.24.4` 更新为 `3.24.5`（补丁版本）。
- 发行包含 `v3.24.4` 之后、尚未推送到 `origin/main` 的全部 3 个提交，按主题：
  - **11 月上游 OAuth 吸收**：`354ab400` 吸收 11 月上游提供商更新，更新 `provider-auth/vendor` 下多家 `.mjs.source`（cline、cursor、devin、grok、kiro、qoder、trae、workbuddy、zcode、zed、zen-free）与 `vendor-november-patch.mjs`/`vendor-current-provider-patch.mjs` 等补丁、native 侧 `google-wire.ts`/`google-schema.ts` 与兼容补丁，并同步重生成 `worker-source.ts`；新增上游吸收记录 `specs/upstream-absorption-2026-11-09-lcode.md`、Magpie/plugins 提交与文件清单（`.tsv`）及 `package-pins.tsv`、`specs/oauth-provider-upgrade-2026-11-09.md`。
  - **桌面宠物收敛到桌面端与快捷对话**：`3e6da694` 将桌面宠物仅保留在桌面端与快捷对话，更新 `shared/src/petMarket.ts`、`shared/src/petDisplay.ts`、`services/src/setting/petDisplay.test.ts`、`ui/src/i18n/locales/petMarket.ts` 与 `QuickConversationSurface.tsx`，同步 `specs/desktop-pet-window.md`、`specs/desktop-pet-task-bubble.md`、`specs/pet-display-preferences.md`、`specs/pet-market-codex-source.md`、`specs/quick-conversation-native-window.md` 及对应 e2e。
  - **MCP 预连接失败恢复与工具结果保留**：`51f5fd2a` 恢复 MCP 预连接失败并重试、保留工具产出与错误反馈，更新 `packages/adapters/src/mcp/*`（`adapter-calls.ts`、`adapter-transport.ts`、`call-recovery-fetch.ts`）、`apps/lcode-cli/packages/core/src/mcp/*`（`index.ts`、`result-content.ts`）、工具执行器（`call-handler-failure.ts`、`validation.ts`、`malformed-input-guidance.ts`）与 `specs/mcp-client-compatibility.md`、`specs/tool-failure-recovery.md`、`specs/tool-input-validation-feedback.md` 及对应单测。
  - 提交内验证：上述各提交均带对应单测/夹具并通过；根 `typecheck`、`lint`、`fmt:check`、架构检查与提交前检查通过，无新增架构违规；未连接用户真实 SSH 主机做在线验收。
- 内嵌 OAuth Worker 产物：已在提交 `354ab400` 随 11 月 vendor 认证源更新重生成 `worker-source.ts`（字节由 `2,508,563` 增至 `2,522,698`，来自多家提供商 vendor 源与兼容补丁的更新），本次发行重生成脚本产出与已提交内容逐字节一致（仅 CRLF/LF 归一化差异），库存 `worker-source.ts` 输入条目随内容变化、内嵌 `sha256` 引用随 vendor 源一并更新。库存复制组件由 36 增至 38（+2），包版本 1203、原生归档 18 不变；根 manifest 摘要随版本字段变化，库存输入总数由 3055 增至 3057。
- 新建附注 tag `v3.24.5`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemonllhon/Code` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.24.4 壁纸最小化保持与 OAuth 目录/能力对齐发行（2026-11-05）

- 根 `package.json` 的桌面版本由 `3.24.3` 更新为 `3.24.4`（补丁版本）。
- 发行包含 `v3.24.3` 之后、尚未推送到 `origin/main` 的全部 2 个提交，按主题：
  - **壁纸在窗口最小化/恢复后保持**：`dd14da23` 修复窗口最小化再恢复后壁纸丢失的问题，更新 `WallpaperImages.tsx`、`WorkspaceWallpaper.tsx` 与 Web 夹具（`wallpaper-visibility-electron.cjs`、`wallpaper-visibility.test.mjs`、`wallpaper-transition.tsx`），同步 `specs/appearance-wallpaper.md`。
  - **OAuth 提供商目录与客户能力对齐**：`7a6f697e` 对齐各提供商目录与客户能力，新增 `native/antigravity-client-version.ts`、`native/catalog-capabilities.ts`、`native/google-capabilities.ts`、`native/catalog-metadata.ts` 及对应单测，更新 `google-models.ts`/`google-wire.ts`/`google.ts` 与 `import-drivers`/`quota-http` 夹具；插件侧更新 `checkin-reply.mjs`、`compatibility.mjs`、`model-details.mjs` 与 `oauth-upgrade` 夹具，并在 `worker.mjs` 的签到回复归一化中补传 `workerData.channel`（同步重生成 `worker-source.ts`）。更新 `scripts/test-provider-routing.mjs`、`specs/oauth-catalog-consistency-2026-11-05.md`、`specs/oauth-provider-integration.md` 与上游吸收记录 `specs/upstream-absorption-2026-11-05-oauth-catalogs.md`。
  - 提交内验证：上述各提交均带对应单测/夹具并通过；根 `typecheck`、`lint`、`fmt:check`、架构检查与提交前检查通过，无新增架构违规；未连接用户真实 SSH 主机做在线验收。
- 内嵌 OAuth Worker 产物：`worker.mjs` 补传 `workerData.channel` 后已在提交 `7a6f697e` 重生成 `worker-source.ts`（字节由 `2,507,701` 增至 `2,508,563`，仅签到回复归一化入参变化），本次发行重生成脚本产出与已提交内容逐字节一致（仅 CRLF/LF 归一化差异），库存 `worker-source.ts` 输入条目与内嵌 `sha256` 引用保持不变。库存复制组件由 35 增至 36（2 个提交新增 1 个复制组件），包版本 1203、原生归档 18 不变；根 manifest 摘要随版本字段变化，库存输入总数由 3051 增至 3055。
- 新建附注 tag `v3.24.4`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemonllhon/Code` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.24.3 账户登录修正、MCP 服务编辑器与媒体/搜索增强发行（2026-11-04）

- 根 `package.json` 的桌面版本由 `3.24.2` 更新为 `3.24.3`（补丁版本）。
- 发行包含 `v3.24.2` 之后、尚未推送到 `origin/main` 的全部 9 个提交，按主题：
  - **运行时拒收媒体请求恢复**：`6a79dff8` 在用户描述触发拒收媒体请求时恢复流程，更新运行时媒体处理与回归。
  - **模型路由与钱包拒绝处理**：`41288124` 将表头结果推迟到最终路由反馈；`c513aec0` 一致处理钱包请求拒绝。
  - **账户登录与上游协议吸收**：`62be4ce2` 区分 CLI 前置条件与正确登录方式；`2a3b9d71` 吸收上游协议并稳定账户身份，涉及 `provider-auth` 的 native 与 plugins（含 `worker.mjs` 与 `vendor` 多个 `.mjs.source`：qoder +586、zen-free provider +1179、workbuddy +381、zcode +274、devin +211 等）并把 `worker-source.ts` 一并重生成。
  - **工作流离线洞察与可验证媒体投递**：`33dc743a` 新增离线洞察与可验证媒体投递。
  - **搜索保留大小写敏感来源链接**：`2321ff8d` 保留可信的大小写敏感来源链接。
  - **MCP 服务编辑器与浏览器截图准备恢复**：`74a22b52` 新增 MCP 服务编辑器并恢复浏览器截图准备。
  - **上游变更评审与吸收规划**：`9a41c63a` 评审上游变更并规划 LCode 吸收（文档）。
  - 提交内验证：上述各提交均带对应单测/夹具并通过；根 `typecheck`、`lint`、`fmt:check`、架构检查与提交前检查通过，无新增架构违规；未连接用户真实 SSH 主机做在线验收。
- 内嵌 OAuth Worker 产物：`worker-source.ts` 已在上述 9 个提交中随 vendor 认证源更新重生成，本次发行重生成脚本产出与已提交内容逐字节一致（仅 CRLF/LF 归一化差异），不另行改动 Worker 字节；库存 `worker-source.ts` 输入条目与既有内嵌 `sha256` 引用保持不变。库存复制组件由 34 增至 35（9 个提交新增 1 个复制组件），包版本 1203、原生归档 18 不变；根 manifest 摘要随版本字段变化，库存输入总数随新增复制组件相应变化。
- 新建附注 tag `v3.24.3`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemonllhon/Code` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.24.2 MCP 每工具审批、PDF 预览兼容与 CLI 断连恢复发行（2026-11-03）

- 根 `package.json` 的桌面版本由 `3.24.1` 更新为 `3.24.2`（补丁版本）。
- 发行包含 `v3.24.1` 之后、尚未推送到 `origin/main` 的全部 7 个提交，按主题：
  - **MCP 每工具审批与策略治理**：`ee4ada21` 配置 MCP 每工具审批；`307a4895` 对齐服务策略与启动就绪度；`bb464920` 改进工具发现、策略与调用诊断，新增 `McpToolApprovalsEditor`、`McpServerPolicyFields`、`mcpSettingsShared` 与 `mcpStore`/`mcpStoreStatusList` 调整；`850d361b` 在指南中解释每工具审批。补齐 i18n、`mcpSettingsShared.test.ts` 与 `specs/mcp-client-compatibility.md`。
  - **PDF 预览兼容**：`1629cde0` 修复缺少现代 PDF.js API 的浏览器上的 PDF 预览，新增 `pdfJsCMapsPlugin`、`packages/web/test/pdf-preview-compatibility.*` 夹具与 `specs/pdf-preview.md`。
  - **CLI 模型响应断连恢复**：`3731b255` 在模型响应断连与过载时恢复，更新 `specs/provider-routing-hardening.md` 与相关路由逻辑。
  - **Lemon Video Studio 图标**：`8b17c04b` 为 Lemon Video Studio 新增内置图标，更新 `pluginIconSource`、`builtin-plugin-icons.md` 与 `lcode-guide-builtin-plugin.md`。
  - 提交内验证：上述各提交均带对应单测/夹具并通过；根 `typecheck`、`lint`、`fmt:check`、架构检查与提交前检查通过，无新增架构违规；未连接用户真实 SSH 主机做在线验收。
- 内嵌 OAuth Worker 产物由 `2,453,737` 字节（`3C402E77…`）更新为 `2,454,735` 字节（`C2408FBD…`）：差异来自构建工具链（esbuild 版本）的 minify 输出漂移，被内嵌进 Worker 的 vendor 参考文件、兼容性/缓存补丁、`worker.mjs` 与构建脚本自 v3.24.1 起均未改动（pinned `sha256` 校验通过、相关 patch 提交历史为空），仅压缩后的 bundle 字节变化，15 处内嵌 `sha256` 引用（源自 vendor 源）保持不变；库存同步更新该产物输入条目，其余包版本／复制组件／原生归档计数不变（保持 1203 包版本 / 34 复制组件 / 18 原生归档）。根 manifest 摘要随版本字段变化，库存输入总数仍为 3046。
- 新建附注 tag `v3.24.2`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemon-casino/LemonCode` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.24.1 聊天生图与 Lemon Video Studio 插件打包发行（2026-11-03）

- 根 `package.json` 的桌面版本由 `3.24.0` 更新为 `3.24.1`（补丁版本）。
- 发行包含 `v3.24.0` 之后全部 5 个提交，按主题：
  - **聊天生图显式模型选择**：`74aef615` 在聊天中支持从显式选择的模型生成图片，新增 `images-turn-model.ts` 与模型执行/请求链路（`model-execution`、`runner-model-request`、`runner`、`turn-loop*`、契约 `invocation-context`、共享 `model-config` 与 CLI core 类型）；UI 通过 `modelSelectionGroups` 与 `V4ComposerToolbar` 暴露入口，补齐 i18n 与 `composer-image-generation` 回归。
  - **生成图片渐进展示**：`2c983f26` 让助手回复中的生成图片经 `generated-image-placeholder.tsx` 与 `markdown-image.tsx` 逐步显现，新增 `ConversationTimeline` / `SessionPane` 的渐进渲染与 `styles.css` 动画，补齐 i18n 与 Web 夹具；更新 `specs/provider-generated-images.md`。
  - **减弱动效时隐藏图片网格**：`b0899d3d` 在用户偏好减弱动效时隐藏生成图片的网格展示，避免逐图入场动画与无障碍设置冲突，更新 `generated-image-placeholder.tsx` 与 `specs/provider-generated-images.md` 及 Web 夹具。
  - **拒绝仅图片模型发起聊天**：`f5589e47` 在聊天请求前拦截仅支持图片生成的模型，避免无效请求，新增 `model-speed-request` 夹具并登记到 `specs/provider-generated-images.md`。
  - **打包 Lemon Video Studio 插件**：`062652d5` 将 Lemon Video Studio 创建器插件纳入官方插件定义、SEA 官方资源、桌面 Agent 打包与暂存（`official-creator-plugin-definitions`、`sea-official-plugin-assets`、`prepare-agent-node-bundle`、`stage-agent-bundle`、`plugin-identity`、`pluginStoreListing`），新增插件 `package.json` / `plugin.json` / 命令 / 技能与 158 行 `lemon-video-studio.test.mjs`，同步 `pnpm-lock.yaml` 与 `specs/lemon-video-studio.md`、`specs/upstream-absorption-2026-11-03-video-studio.md`。
  - 提交内验证：上述各提交均带对应单测/夹具并通过；根 `typecheck`、`lint`、`fmt:check`、架构检查（0 violations / 0 baseline / 0 new）与提交前检查通过，无新增架构违规；未连接用户真实 SSH 主机做在线验收。
- 内嵌 OAuth Worker 产物由 `2,423,931` 字节（`c7791f9c…`）更新为 `2,424,021` 字节（`7bbbcd16…`）：更早的提交改动了被内嵌进 Worker 产物的参考文件却未重建产物，本版重生成按生成器补齐，库存同步更新该产物输入条目与 15 处内嵌 `sha256` 引用，其余包版本／复制组件／原生归档计数不变（保持 1203 包版本 / 34 复制组件 / 18 原生归档）。根 manifest 摘要随版本字段变化。
- 新建附注 tag `v3.24.1`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemon-casino/LemonCode` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.24.0 会话图片标注与 SSH 上传断连结算发行（2026-11-03）

- 根 `package.json` 的桌面版本由 `3.23.9` 更新为 `3.24.0`（次版本）。
- 发行包含 `v3.23.9` 之后全部 4 个提交，按主题：
  - **SSH 上传断连结算**：`6057498e` 修复 SSHBackend 在认证后 transport `error/end/close` 时仍挂起等待 SFTP 写入的问题。新规则要求首次断线错误立即结算等待中的打开/写入、停止本地读取与进度、保留首次错误，由现有连接注册表创建新 backend；仅存活连接上的 SFTP 能力或写入失败可走原 exec fallback，文件写流未完成视为失败。回环 SSH 注入 ECONNRESET 的 7 项回归通过，server 模块净增 29 行。详见 `specs/local-build-remote-assets.md`「SSH 上传中途断线」。
  - **提供商生成图片在聊天展示**：`38bae22f` 将模型响应里的 `image_generation` 结果按调用 ID 与 `providerExecuted` 关联，CLI 运行时去重后写入既有会话附件仓库，再以 Markdown 图片引用提交助手回复；跳过本地工具卡片与执行器，二进制采用 PNG/JPEG/WebP，缺图或写入失败不发布不可打开引用。新增 99 行 `provider-generated-images.ts` 与回归。详见 `specs/provider-generated-images.md`。
  - **附件预览读取二进制图片**：`1c805d6a` 修复附件预览读端对仓库内二进制图片（含此前写入成功的 PNG）的读取，返回实际 MIME 并沿用字节上限与旧格式兼容。详见 `specs/provider-generated-images.md`「图片预览读取」。
  - **会话内图片标注（feat）**：`9f6442b6` 新增图片预览标注模式，支持鼠标/触控/触控笔画线、逐笔撤销、复制 PNG 到剪贴板与另存 PNG；标注草稿由当前预览的图片编辑器持有，关闭预览/退出标注/切换图片时清空，原图与消息不变。新增 213 行 `image-markup.tsx`、i18n zh-CN/en-US 各 8 行与 60 行回归夹具，更新 40 行 `image-preview-dialog.tsx`。详见 `specs/conversation-image-markup.md`。
  - 提交内验证：上述各提交均带对应单测/夹具并通过；根 `typecheck`、`lint`、`fmt:check`、架构检查（0 violations / 0 baseline / 0 new）与提交前检查通过，无新增架构违规；未修改内嵌 OAuth Worker 产物，未连接用户真实 SSH 主机做在线验收。
  - 另含一个独立格式修正提交 `96866d41`（`style: format conversation-image-markup spec`），仅调整 `specs/conversation-image-markup.md` 的换行，不计入上述 4 个功能提交的功能范围，发行门禁 `fmt:check` 在修正前因该文件暴露格式问题、修正后全仓通过。
- 库存根集合新增 `image-markup.tsx` 一个输入并随 `image-preview-dialog.tsx` 哈希更新；本版重生成未改动内嵌 OAuth Worker 产物（保持 2,423,931 字节、哈希 `c7791f9c…`），差异仅根 `package.json` 摘要随版本字段变化及新增源文件条目。通知为 1203 包版本 / 34 复制组件 / 18 原生归档，记录缺口随新增参考文件相应调整。
- 注：上一版 `v3.23.9` 的 tag 已推送 `lemonllhon/Code`，但其分支因 SSH 链路中断未推送至 `origin`（git.lemon.vin）。本版分支推送 `L-GO:main` 将一并把 `v3.23.9` 发行提交（`20ebc63f`）与本次 4 个提交送到 `origin/main`，与 `lemonllhon/Code` 的 tag 解引用保持一致。
- 新建附注 tag `v3.24.0`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemon-casino/LemonCode` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.23.9 SSH 主机可回收 cgroup 内存计入预算发行（2026-11-02）

- 根 `package.json` 的桌面版本由 `3.23.8` 更新为 `3.23.9`（补丁版本）。
- 发行包含 `v3.23.8` 之后全部 1 个提交，按主题：
  - **SSH 主机可回收 cgroup 内存计入预算**：`67e48d9f` 修复受限 Linux cgroup 下远端 server 误判内存压力而拒绝 Agent 冷启动的问题。原 shared 探测直接以 `memory.current` 扣减，未区分其中的文件缓存；新策略只将 `max(0, inactive_file - dirty - writeback)` 作为保守缓存候选且不超过同层实际用量，不计入 active file、匿名页、shmem、slab 或交换空间。Node 24 的 Linux 可用量在受限 cgroup 下按 `limit/current` 估算，与宿主 `MemAvailable`、各层 `max(0, limit - current + 本层缓存候选)` 取最小值，最终不超过受限总量；各层缓存不相加，父层高用量或高水位不能被子层缓存绕过，未知/损坏/不可读字段不授予缓存额度，返回 0 仍表示真实压力不得用 `freemem()` 覆盖。Windows/macOS 不读取 Linux 文件，不改变其余量和预算规则；原 shared 探测仍唯一入口，原启动窗口、Worker 全额预留、串行 admission、owner/lease 与整树退出结算不变。更新 `specs/adaptive-runtime-memory.md`、`specs/remote-runtime-memory-budget.md` 并新增 183 行 `runtimeMemorySnapshot.test.ts` 与 `scripts/test-adaptive-runtime-memory.mjs` 注入夹具。
  - 提交内验证记录：完整内存/工具入口 66/66（含 16GiB、多进程、Worker OOM 后恢复及取消/退出保护），新增 10 项 Linux/cgroup 与跨平台探测回归先确认旧探测失败再以新入口验证；根 `typecheck`、`lint`、`fmt:check`、架构检查（0 violations / 0 baseline / 0 new）与提交前检查通过，CLI `typecheck` 27/27（25 项缓存）。本轮只修改 shared 探测路径，生产代码净增约 60 行，无新增架构违规。未执行真实 SSH 远端 server 制品部署后的在线消息验收。
- 库存根集合仍为 3042 项；本版重生成未改动内嵌 OAuth Worker 产物（保持 2,423,931 字节、哈希 `c7791f9c…`），差异仅根 `package.json` 摘要随版本字段变化。通知为 1203 包版本 / 34 复制组件 / 18 原生归档，19 项记录缺口保留。
- 新建附注 tag `v3.23.9`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemon-casino/LemonCode` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.23.8 启动内存准入与壁纸幻灯片切换发行（2026-11-02）

- 根 `package.json` 的桌面版本由 `3.23.7` 更新为 `3.23.8`（补丁版本）。
- 发行包含 `v3.23.7` 之后全部 2 个提交，按主题：
  - **启动准入与堆增长上限分离**：`a38d00ad` 修复 16 GiB Windows 上打开会话被 `RUNTIME_MEMORY_BUDGET_EXCEEDED` 提前阻断的问题。原策略把每个 Agent 的整个 old-space 上限加运行开销长期预留，且 plugin / mcp-status 与聊天使用同档；新策略区分 V8 安全上限、启动准入预留、当前 RSS 与增长余量，不把最大堆额度当作已承诺的物理内存。shared 预算单例继续唯一拥有串行 admission / lease，ProcessManager 持有原租约直到整树退出；主聊天使用 `agent`，plugin 与 mcp-status 通过同一入口使用 `auxiliary-agent`（默认 512 MiB，小于等于 2 GiB 主机为 256 MiB，可降至 256 MiB，不继承更大的堆选项）。主进程启动预留最多 704 MiB、辅助最多 448 MiB；有样本后按 `max(启动额度, RSS + 192 MiB)` 计费，RSS 下降按新样本结算、不累积永久峰值。一次性搜索/REPL Worker 保持完整堆预留与既有并发限制；系统/cgroup 探测、Host RSS 下限、系统余量、堆选项规范化、取消/代际保护不变。拒绝附带有界数值决策（系统上限/可用量、Host RSS、未兑现预留、已计费总额、容量、所需最小启动额及角色/拒绝类别），不记录 cwd、环境变量、消息或凭据。更新 `specs/adaptive-runtime-memory.md` 及辅助生命周期、桌面/远端内存规格。
  - **壁纸幻灯片连续切换**：`9339e3fd` 修复自选壁纸自动翻页时旧媒体先卸载、出现空帧、背景激活属性短暂移除和 0 ms 过渡的问题。切换时保留已就绪旧图及背景激活状态，下一张加载并解码完成后用 600 ms 透明度动画覆盖；旧图全程保持不透明，`animationend` 后才卸载并撤销对象 URL，首张图片就绪后直接展示。`wallpaperStore` 继续唯一拥有来源、图集、当前目标 ID、轮播代次与持久化，`WallpaperImages` 只拥有展示层的已展示图片与加载/淡化进度；每个图片层通过 `useWallpaperMedia` 拥有其对象 URL，最多保留已展示图与当前目标图两层。快速换图只完成最新目标，晚到解码结果不能恢复已卸载层；新图加载失败保留旧图；关闭、清空、切换来源、后台、隐藏、启动阶段及卸载立即取消过渡并释放资源；减少动态效果时直接替换，过渡中改变偏好也会完成清理；GIF / 动画 AVIF 保留原始 Blob。更新 `specs/appearance-wallpaper.md`，新增 `wallpaper-transition` 8 项浏览器回归。
  - 提交内验证记录：预算及 ProcessManager 18/18（真实 stdio 六个 workspace identity 冷启动与整树清理）、`test-adaptive-runtime-memory` 56/56、辅助空闲回收 5/5；壁纸新增回归 8/8（旧实现先失败）、既有外观 1/1、store 与 slideshow 18/18、思考强度 5/5；根 `typecheck`、`lint`、`fmt:check`、`verify:pre-push` 与架构检查（0 violations / 0 baseline / 0 new）通过。生产代码净增 64 行（runtime）与 90 行（ui）。16 GiB 为注入预算，未做安装包实机内存复测。
- 库存根集合仍为 3042 项；本版重生成未改动内嵌 OAuth Worker 产物（保持 2,423,931 字节、哈希 `c7791f9c…`），差异仅根 `package.json` 摘要随版本字段变化。通知为 1203 包版本 / 34 复制组件 / 18 原生归档，19 项记录缺口保留。
- 新建附注 tag `v3.23.8`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemon-casino/LemonCode` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.23.7 OAuth 上游吸收与壁纸动画隔离发行（2026-11-02）

- 根 `package.json` 的桌面版本由 `3.23.6` 更新为 `3.23.7`（补丁版本）。
- 发行包含 `v3.23.6` 之后全部 3 个提交，按主题：
  - **上游吸收流程**：`11a4ae53` 新增 `.agents/skills/upstream-absorption` 技能、执行标准与轮次模板，覆盖 Magpie/plugins 增量审阅、落点映射、回归验证与自动提交边界，并在 `AGENTS.md` 链接该流程；纯文档，不改产品行为。
  - **壁纸与思考动画隔离**：`7e60881d` 将工作区壁纸与峰值思考动画分层隔离（`WorkspaceWallpaper`、`ThoughtLevelSliderPopover`、`thoughtLevelSlider.css`），壁纸不参与思考滑块的动画/遮罩层叠；补充 `specs/appearance-wallpaper.md`、`specs/composer-thought-slider.md`，并新增 297 行 `wallpaper-thought-interaction` 浏览器回归与夹具，`.gitignore` 纳入对应测试文件。
  - **OAuth 供应商吸收**：`3616a79a` 按 `specs/upstream-absorption-2026-11-02.md` 吸收 Magpie `541102eb` 与 plugins `53d48137` 的成熟改进：升级 CommandCode 0.1.21、Cursor 0.2.37、Devin 0.1.32、Grok 0.2.3、Kiro 0.1.25、Qoder 0.2.52、Trae 0.2.26、WorkBuddy 0.2.11、ZCode 0.1.41、Zed 0.1.14 共 10 个 OAuth 插件，Cline/Factory/MiniMax/MiMo 保持原 pin；Copilot 适配官方可选 Experimental 与 OAuth 失效/恢复事实。原 Host/Runner/Quotas/Recovery/Registry 仍是准入、重试与结算的唯一 owner，每次物理 attempt 仍只发送一次模型请求：WorkBuddy 双窗口 credits 不再被旧汇总覆盖，Kiro bonus 按源顺序参与校正，Trae 按字段存在性合并，Devin 保留 Messages/cache 边界与取消，Qoder nameless 重试交回 Runner，ZCode inactive 有限重查交回签到 owner。未接入新供应商、后台推理 keepalive、磁盘 wire trace 或新的付费路径；Zen Free 等暂缓项留待下一轮。新增 `specs/oauth-provider-upgrade-2026-11-02.md` 与日期式 fixtures，并纳入 `pnpm test:provider-routing`。
  - 提交内验证记录：原生适配 163/163、`pnpm test:remote-providers` 21/21、隐私 54/54、新 OAuth Worker fixtures 9/9、`pnpm test:provider-routing` 1544/1544、全部插件测试 489/489 通过；根 `typecheck`、`lint`、`fmt:check` 与架构检查（0 violations / 0 baseline / 0 new）通过。Worker 构建为 2,423,931 字节，notices 为 1203 包版本 / 34 复制组件 / 18 原生归档，库存 3042 项。未执行真实厂商账号在线调用或安装包 UI 验收。
- 库存根集合由 3039 项增至 3042 项（本轮新增复制组件与 vendor 输入）；`3616a79a` 已按生成器重建内嵌 OAuth Worker（2,423,931 字节，哈希 `c7791f9c…`）并同步更新库存、`THIRD-PARTY-NOTICES.md` 与 `third-party/copied-components.json`，本版重生成未再改动该产物，差异仅根 `package.json` 摘要随版本字段变化。通知为 1203 包版本 / 34 复制组件 / 18 原生归档，19 项记录缺口保留。
- 新建附注 tag `v3.23.7`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemon-casino/LemonCode` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.23.6 会话可靠性修复、隐私恢复边界与文件范围发行（2026-11-02）

- 根 `package.json` 的桌面版本由 `3.23.5` 更新为 `3.23.6`（补丁版本）。
- 发行包含 `v3.23.5` 之后全部 7 个提交，按主题：
  - **会话可靠性边界**：`208d9b3c` 在 `specs/session-error-reliability.md` 新增 2026-11-02 根因与实施边界表，逐项区分已确认根因与证据边界（隐私恢复预算、reasoning 缓冲、未知占位符、长周期 429、MCP `isError`、失效子会话、Git 审核 `ZodError`、`cargo ENOENT`），明确只修可由当前源码复现的缺陷，编译/网络探测非零退出、未读/过期写等保护性拒绝继续保留；同步修正 `specs/privacy-reasoning-replay.md` 的缓冲边界描述。
  - **隐私恢复边界**：`377449e9` 稳定前缀改为有界稀疏替换记录（`privacy-prefix.ts`），不再为每份命中文本保存完整投影；旧快照可读、旧完整投影无损压缩，不删除映射、不跨 scope 恢复。合法已知映射还原出的字面前缀不再二次解释，真正未知/畸形工具占位符仍拒绝。Reasoning 缓冲改为按 UTF-8 编码不超过 8 MB 的分段存储（`privacy-reasoning-buffer.ts`），不再以 20000 个 provider 分片作为硬停止；保留晚到签名、原事件顺序、取消与 iterator 清理语义。
  - **长周期限额**：`b80fb1da` 仅在已确认 WorkBuddy 身份下把供应商业务码 6004 归为本次请求不可重试（terminal），不再走通用 429 重试；其他供应商同码、普通 429 与瞬时过载保持原策略。
  - **MCP 返回失败**：`311a2ddb` 用 ToolEntry 的可信 `outputError` 解释返回值，executor 只执行一次 failure hook 并发出 `success=false` 的 `ToolCallResult`，沿既有结果序列化、artifact 与媒体持久化通道保留错误内容、图像与结构化信息，不重复执行工具；冷恢复的 error tool part 可带原媒体附件布局，模型 `isError`、用量状态与 V4 投影一致，无数据库表变更。
  - **Git 审核诊断**：`b8e2daf4` 新增有界、脱敏的 schema code/path 诊断（`gitCommitReviewDiagnostics.ts`），未知字段与候选校验保持严格，不增加模型重试。
  - **子智能体中途输出**：`a7a13fd3` 新增中途订阅回归（97 行），验证生产 gateway 两种交付模式下打开前正文、打开后增量与具体工具结果连续可读，且不创建新 runtime；`specs/subagent-history-and-resume-ownership.md` 明确截图现场尚未复现，不把基础链路通过写成故障已修复。
  - **会话文件范围**：`0ff216bb` Host 从 SessionStore 的 `parentID` 关系枚举同一 workspace identity 的实际执行后代（含已归档但仍持久化的 Agent / workflow / nested workflow），返回可选 `fileScopeSessionIds`；UI 不再合并历史投影或预分配 actor ID，改由 `useSessionCommitMessageFiles` 按持久化谱系读取各会话 `rowsRange` 与 `fileChanges`（revision/logEpoch、回滚过滤），再与当前 Git dirty 文件相交。selection side chat、fork 与其他 workspace 排除；真实读取错误仍失败关闭；旧 Host 缺少能力时明确禁用该范围。同步 shared `server-operations` 协议与 `specs/session-error-reliability.md`，新增文件范围单测、父过滤测试与 5 项浏览器 E2E。
- 提交内验证记录：模型与隐私回归 99 项、执行器/MCP/冷恢复与 stale branch 112 项、生产 App/Runner/隐私矩阵/子会话/Host 文件谱系 48 项、Git 审核与提交 helper 27 项、新增浏览器 E2E 5 项通过；根 `typecheck`、`lint`、`fmt:check` 与架构检查（0 violations / 0 baseline / 0 new）通过，CLI `typecheck` 27 任务、`lint` 14 任务通过。扩展执行集合另有 8 项通过、3 项失败（`deps.getMode is not a function`），该失败链与 HEAD 一致，未记为通过。未执行 macOS/Linux 或手机实机回归。
- 库存根集合仍为 3039 项；`0ff216bb` 已按生成器重建内嵌 OAuth Worker（2382280 字节，哈希 `79d77ee9…` → `0b81622b…`）并同步更新库存中该产物输入条目与 13 处内嵌 `sha256` 引用，本版重生成未再改动该产物，差异仅根 `package.json` 摘要随版本字段变化。通知仍为 1203 包版本 / 32 复制组件 / 18 原生归档，19 项记录缺口保留。
- 新建附注 tag `v3.23.6`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemon-casino/LemonCode` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.23.5 计量证据、取消语义与辅助对话投影修复发行（2026-11-01）

- 根 `package.json` 的桌面版本由 `3.23.4` 更新为 `3.23.5`（补丁版本）。
- 发行包含 `v3.23.4` 之后全部 5 个提交，按主题：
  - **辅助结果计量证据**：`cfe30fa7` 依据长会话只读调查新增 `specs/session-error-reliability.md`；`lcodeWorkspaceGenerateTextResultSchema` 严格接受同一结果的 `cacheReadTokensReported` / `cacheWriteTokensReported` 计量证据，缺失保持缺失、false 不等同于缓存命中为零、未知字段与错误类型仍拒绝，旧 CLI 不带新字段仍兼容，同一 Host 服务向 Desktop 与手机提供结果。6 份此前被协议拒绝的真实自动 Git 审核/纪要响应修复后全部通过协议与正文校验。
  - **正常取消语义**：`5c65e875` Model adapter、Core network logger、turn outcome 与 V4 prompt 收尾对用户正常取消（编辑输入、立即切模型、立即发送等）记录 `info / status=cancelled`；取消的 retry 决策降为 `debug` 且不计作网络重试。真实模型故障仍 `warn/error`，iterator 清理的独立异常保留 `warn`；取消不重试、不吞异常。
  - **自动记忆提取预算**：`4c9aa137` 自动 incremental profile 的生成/核验总输出上限提升为 8192/4096（全量手动 review 保持 4096/2048），页式证据窗口使用同档位并分别按模型输出上限与 `contextWindow/8` 截小，输入窗口按较大生成上限预留；最低公开推理档、两阶段验证、取消与 CAS 不变，不新增请求、不重试历史，`length` 即使含合法片段仍整体拒绝。
  - **辅助对话快照恢复**：`5350229b` 回退历史中 parent 用户消息不在活动分支时，selection context 逻辑读取在首个引用缺失 parent 的 assistant 前插入同源 ID 的零正文隐藏 user 锚点，再统一重映射为 child-local 身份；相同缺失只产生一个锚点，已有 parent 不替换。不放宽普通 fork 的严格引用校验、不改冻结正文、无需 migration；两个真实受影响 child 只读恢复为完整 transcript 且缺失引用为 0。
  - **继承通知与界面投影隔离**：`784102c1` V4 hydration host 仅当当前持久会话是 `selection_side_chat` 时，在现有读取结果上派生一次投影消息列表，排除 `metadata.forkOrigin.sessionId` 为有效外部 session 的继承消息；父任务通知不再生成辅助对话 rows，自己的输入/回复/通知与创建边界保留。模型读取、配置与用量仍用完整逻辑历史；普通 fork 与主会话投影规则不变，Desktop continuous 与手机 replayable 共用同一 host 投影入口。
- 库存根集合仍为 3039 项；`cfe30fa7` 改动了内嵌进 OAuth Worker 的共享协议（`packages/shared/src/lcode-protocol/index.ts`）但提交时未重建产物，本版重生成按生成器补齐：Worker 由 2382151 字节更新为 2382198 字节（哈希 `091027da…` → `79d77ee9…`），库存同步更新该产物输入条目与 13 处内嵌 `sha256` 引用，并随版本字段更新根 `package.json` 摘要。通知仍为 1203 包版本 / 32 复制组件 / 18 原生归档，19 项记录缺口保留。
- 新建附注 tag `v3.23.5`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemon-casino/LemonCode` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.23.4 单层资源导航与辅助对话创建性能发行（2026-10-31）

- 根 `package.json` 的桌面版本由 `3.23.3` 更新为 `3.23.4`（补丁版本）。
- 发行包含 `v3.23.3` 之后全部 1 个提交：
  - **单层资源导航**：`d832b167` 将右侧面板的双层「类别 + 资源」导航收敛为单层资源标签，Git、辅助对话、文件、浏览器、终端等已打开资源直接并列，Git 激活不再隐藏资源栏；全部标签列表与「＋」各保留一处，辅助对话菜单明确为「新建辅助对话」，切换已有标签只激活对应资源、不创建会话。工具动作区、Windows/Linux 窗控与窗口拖拽区域保持固定位置；标签单行收缩、标题截断并横向滚动，当前项保持可见；390px 手机 Web 沿用同一语义与全部标签列表。以新方案替换 `specs/right-side-workbench-and-git-review.md` 的类别导航展示规则，Git 子页、独立窗口与冷恢复不变量继续沿用。
  - **辅助对话创建性能**：点击后立即呈现创建占位，创建状态由既有 `pendingCommandRegistry` 的命令生命周期派生，并新增 `createSelectionSideSession` 的持久查询与恢复绑定；V4 创建走专用注册快路径，不再等待 legacy snapshot 构建。会话存储新增增量 migration `0026-selection-context`：继承历史按源 message/part 内容摘要保存为不可变快照，child 只保存一个快照 attachment 并做 child-local 身份重映射，同 revision 与稳定边界直接复用清单，首次冻结后 `loadedDataBytes=0`；`store-fork` 改为事务内批量写入，删除遮罩在同一 SQL 事务内推进 child revision；bounded transcript、历史发现与输入证据仍只读取 child 物理内容。源正文解码缓存归 SQLite store 所有，最多 4 个快照、64 MiB，store 关闭时清空。新增 `specs/side-pane-navigation-and-side-chat-performance-plan.md`。
  - **验证与基准**：`pnpm test:side-pane-windows` 40/40、`pnpm test:side-chat` 36/36 通过；`pnpm benchmark:side-chat` 以 1500 条消息、6000 个 parts、13,447,560 字节合成正文测得 30 次创建 p95 由 301.17 ms 降至 51.09 ms（-83.0%），每个 child 的物理 part JSON 由 13,448,048 B 降至 488 B；1/5/10 child 的共享快照路径 heapUsed/RSS 均低于物理复制。feature graph 127 个节点与新增 6 个源码 seed 校验通过。根/CLI typecheck、lint、架构检查（baseline/new/violations 均为 0）与格式检查通过；本轮 62 个变更/新增文件，约 +3,500/-700 行。
- 库存根集合仍为 3039 项；`d832b167` 已同步更新根 `package.json`（新增 `test:side-chat` 与 `benchmark:side-chat` 脚本）和 `packages/ui/src/styles.css` 的库存摘要，本版重生成未改动内嵌 Worker 产物（保持 2382151 字节、哈希 `091027da…`），差异仅根 `package.json` 摘要随版本字段变化。通知仍为 1203 包版本 / 32 复制组件 / 18 原生归档，19 项记录缺口保留。
- 新建附注 tag `v3.23.4`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemon-casino/LemonCode` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.23.3 运行中编辑隔离、空状态浮层与 Codex 指令迁移发行（2026-10-31）

- 根 `package.json` 的桌面版本由 `3.23.2` 更新为 `3.23.3`（补丁版本）。
- 发行包含 `v3.23.2` 之后的全部 4 个提交，按主题：
  - **运行中编辑隔离**：`33665f47` 运行中编辑重发或重试在目标、正文、附件与引用校验通过后，先通过现有 `preemptActiveTurnAndWait` 停止并等待 Core 前台执行完全释放（含 execution ID 已释放但仍在 finalization 的阶段）再执行 workspace/conversation rewind；每轮 `TurnRequestState` 捕获 Runtime 的 `branchGeneration` 作为不可变写入资格，跨分支迟到的 assistant/tool result 不再追加到 canonical `MessageHistory` 或本轮 provider history，也不触发 capability exposure、checkpoint、follow-up 与结果广播；普通 Stop 不切分支时仍闭合全部 sibling tool results。更新 `specs/conversation-history-edit-model-selection.md`，新增 handler、真实 Bash 集成与结果分支测试。
  - **空状态浮层**：`3a1b52e8` 无 Git 仓库、Git 摘要暂缺，且没有待办、目标、计划、活动工作与可打开历史目录时隐藏整个状态浮层，覆盖 none/auto/inline 布局与 auto/panel/mini 形态及桌面、手机 Web；隐藏只影响 DOM 展示，同 scope 的 `GitActionMenu` 控制器保持挂载，Git 恢复可用或出现其他内容后按当前布局恢复展示。新增 `specs/git-auto-commit-message.md` 空状态边界与浏览器回归。
  - **冷恢复夹具**：`81cc9c66` 补齐 CLI 冷恢复项目记忆测试夹具（仅测试数据，2 行）。
  - **Codex 指令迁移与侧栏可见性**：`aca3a9e3` 迁移第 5 步指令文件跟随会话来源：Claude 读 `~/.claude/CLAUDE.md`，Codex 读当前设备 `CODEX_HOME/AGENTS.md`（缺省 `~/.codex/AGENTS.md`），目标仍为 `~/.lcode/AGENTS.md`；检测、路径展示、缺失提示、覆盖确认与实际复制共用同一 provider，`SettingsSync` 新增通用检测/复制契约并保留旧 Claude 方法委托。导入时优先复用同一执行环境中唯一匹配的已有 LCode 项目并保留其名称、主目录、成员与生命周期，没有匹配时经 `SettingService.mutateProject` 创建来源名称与全部目录的项目；多个匹配或跨 Host 归属不明确时明确失败，不按名称猜测或覆写混合成员。迁移完成后先刷新设置快照、确保目标项目 tab，再按目标 identity/path 去重递增该 scope 的 `taskListVersion` 并失效原缓存，修复导入后侧栏不可见。同步 `specs/external-session-migration.md`、`specs/onboarding-flow.md`，新增项目解析、指令迁移、完成页与真实侧栏浏览器回归。
- 库存根集合仍为 3039 项；`aca3a9e3` 已按生成器重建内嵌 OAuth Worker（2382151 字节，哈希 `091027da…`）与库存摘要，本版重生成未再改动该产物，差异仅根 `package.json` 摘要随版本字段变化。通知仍为 1203 包版本 / 32 复制组件 / 18 原生归档，19 项记录缺口保留。
- 新建附注 tag `v3.23.3`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemon-casino/LemonCode` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.23.2 Codex 会话扫描修正与迁移来源收敛发行（2026-10-31）

- 根 `package.json` 的桌面版本由 `3.23.1` 更新为 `3.23.2`（补丁版本）。
- 发行包含 `v3.23.1` 之后全部 1 个提交：
  - **会话迁移**：`cce4cd1d` 修正 Codex 会话扫描并移除 ChatGPT 导入。Codex 改以只读的 `state_N.sqlite` 线程目录作为会话范围、`thread_history_N.sqlite` 的可见消息作为正文，兼容旧 rollout JSONL；缺少 rollout 但数据库仍有正文的会话不漏扫；没有状态库时回退到 `sessions`、`session_index.jsonl`，显式包含归档时再读 `archived_sessions`。默认只扫描未归档会话，可勾选「包含归档会话」；Codex 项目按 ID、名称与全部根目录分组，同项目多目录合为一个选择项，共用目录的不同项目不合并。移除 ChatGPT 导入的 UI、请求参数与解析器，持久化旧来源标记仅保留读取兼容；按每条会话原始 cwd 导入并归一化 Windows 命名空间路径，时间筛选使用来源索引时间。同提交更新共享请求/候选 schema，按生成器重建内嵌 OAuth Worker（2381932 字节，哈希 `e39881e8…`）与库存摘要，并更新 `specs/external-session-migration.md`、15 项解析/数据库测试与 1 项真实组件浏览器回归。
- 库存根集合仍为 3039 项；本版重生成未再改动内嵌 Worker 产物（保持 2381932 字节、哈希 `e39881e8…`），库存差异仅根 `package.json` 摘要随版本字段变化。通知仍为 1203 包版本 / 32 复制组件 / 18 原生归档，19 项记录缺口保留。
- 新建附注 tag `v3.23.2`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemon-casino/LemonCode` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.23.1 跨版本直接升级、插件图标与欢迎入口发行（2026-10-31）

- 根 `package.json` 的桌面版本由 `3.23.0` 更新为 `3.23.1`（补丁版本）。
- 发行包含 `v3.23.0` 之后的全部 5 个提交，按主题：
  - **跨版本直接升级**：`f9d8dd93` 允许当前安装版本与通道最新版本之间跨任意主/次/补丁版本升级，客户端统一下载最新完整包并禁用差分，不依赖历史 Release 或 blockmap；Main `autoUpdater.ts` 继续唯一拥有检查 generation、通道、下载取消令牌与 ready 状态，后台轮询不再被 `update-available` 阻塞。新增 `specs/desktop-direct-update.md`、单测与 E2E。
  - **插件生命周期**：`d6cd625b` 隐藏内置插件的全部卸载入口并补齐商店启停菜单；独立 `PluginStorePage` 补上 `onSetEnabled`，复用现有 store/service/CLI 写入与 pending、失败回滚，内置卸载的后端拒绝保留，个人插件卸载不变。
  - **内置插件图标**：`2b86904c` 为 Browser Use、Computer Use、Skill Creator、LCode Guide、Lemon Workflow 五个可见内置插件补齐本地透明 SVG 图标；`pluginIconSource.ts` 仍是本地图标映射的唯一所有者，第三方图标与 Blocks 回退沿用原规则。新增 `specs/builtin-plugin-icons.md` 与图标 E2E。
  - **欢迎入口**：`04a3c276` 统一欢迎入口并保留首次引导流程；首次使用仍直接进入四步引导，存量用户从设置侧栏/常规设置进入三选项欢迎页（开始使用、数据迁移向导、重新进行引导）；`useSettingsSync` 以请求序号丢弃迟到的自动检测结果，修复旧空检测关闭刚打开的迁移向导的竞态。新增 `onboarding-entry` 浏览器回归。
  - **UI 清理与长会话历史**：`9b17f6a7` 移除自动化唤醒横幅、过期闲时说明以及新会话/快捷对话的固定推荐入口；长会话保留最新历史尾窗并按需倒序补页，已挂载轮次改用文档流避免动态测高滞后造成正文重叠。同步 `coding-plan-removal`、`conversation-timeline-update-loop`、`quick-conversation` 规格与浏览器回归。
- 库存根集合仍为 3039 项；本版重生成未改动内嵌授权插件 Worker 产物（保持 2381963 字节、哈希不变），库存差异仅根 `package.json` 摘要随版本字段变化。通知仍为 1203 包版本 / 32 复制组件 / 18 原生归档，19 项记录缺口保留。
- 新建附注 tag `v3.23.1`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemon-casino/LemonCode` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.23.0 技能使用模式、远程执行边界与外部会话迁移发行（2026-10-31）

- 根 `package.json` 的桌面版本由 `3.22.9` 更新为 `3.23.0`（次版本号）。
- 发行包含 `v3.22.9` 之后的全部 5 个提交（含 1 个格式修正），按主题：
  - **技能使用模式**：`cdc37221` 为技能新增 automatic / manual-only / disabled 三种使用模式，贯穿配置 schema、协议、服务解析、CLI 命令与设置界面，并补齐单元、UI 夹具与 `specs/skill-usage-modes.md`。
  - **远程执行边界**：`90286ea3` 统一远程 Shell 与账号文件操作边界，修正 WSL/SSH/Docker 后端的身份与 shell 选择，新增原生身份测试与 `specs/remote-execution-user-and-shell.md`。
  - **设置入口**：`6ee945d2` 移除返回项目配置的悬浮按钮，更新设置入口提示与混合项目设备回归。
  - **外部会话迁移**：`9dc015d5` 支持 Codex 与 ChatGPT 历史会话迁移，新增外部会话解析、导入仓库与服务、迁移来源选择 UI 与协议字段，并补齐导入/服务/UI 测试与 `specs/external-session-migration.md`。
  - **格式修正**：`b868935b` 用 oxfmt 修正 `specs/skill-usage-modes.md` 的表格对齐，不改变内容。
- 库存根集合仍为 3039 项；本版重生成时发现 `cdc37221` 修改了内嵌到授权插件 Worker 的技能指南参考却未重新生成产物，因此 `worker-source.ts` 由 2381353 增至 2381963 字节（哈希 `34fe1562…` → `fa912c11…`），库存中该 Worker 的 `inputs` 条目与 10 处内嵌 `sha256` 引用同步更新；除此之外只允许根 manifest 摘要（版本字段与 `90286ea3` 新增脚本）变化。通知仍为 1203 包版本 / 32 复制组件 / 18 原生归档。
- 新建附注 tag `v3.23.0`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemon-casino/LemonCode` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.22.9 隐私推理回放、供应商作用域策略与创建器插件发行（2026-10-31）

- 根 `package.json` 的桌面版本由 `3.22.8` 更新为 `3.22.9`（补丁版本）。
- 发行包含 `v3.22.8` 之后的全部 6 个提交，按主题：
  - **隐私与回放**：`ddbd721d` 保持推理内容完整性并恢复可移植回放，新增推理流与回放测试及 `specs/privacy-reasoning-replay.md`；`f3d4125f` 展示逐请求隐私观察、保留可见上下文样本，并按当前注册表派生供应商筛选，补齐刷新、作用域隔离、删除竞态、主题与移动端回归。
  - **供应商作用域策略**：`073ba81b` 将上下文与掩码覆盖保存到 `providerExecutionPolicy.providers[providerId]`，供应商详情内联编辑、全局对话框继续编辑共享策略；设置写队列合并补丁，CLI 按 `model.providerId` 解析生效策略，删除供应商时经同一队列清理覆盖。
  - **插件创建器**：`81a2189c` 新增 plugin-creator 与 skill-creator 两个内置插件及其命令、技能、脚手架脚本与 SEA 资源，更新官方插件定义、桌面暂存与库存，并写入 `specs/lemon-creator-plugins.md`。
  - **Computer Use**：`43fcbd4b` 稳定截图、IPC 与焦点处理，改进 xa11y 帧契约与图像压缩尺寸保留，并写入 `specs/computer-use-reliability.md`；`68fb52f6` 发布 Lemon CUA v0.1.1 并同步内置插件缓存命名空间与身份验收。
- 库存根集合由 3031 增至 3039 项（新增创建器插件包及其受控输入）；重跑生成器后 `worker-source.ts` 仍为 2381353 字节，库存只允许根 manifest 摘要（版本字段）变化；若出现其他漂移，先停下核对再提交。通知为 1203 包版本 / 32 复制组件 / 18 原生归档。
- 新建附注 tag `v3.22.9`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemon-casino/LemonCode` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.22.8 LCode Guide 内置插件与隐私流事件修复发行（2026-10-31）

- 根 `package.json` 的桌面版本由 `3.22.7` 更新为 `3.22.8`（补丁版本）。
- 发行包含 `v3.22.7` 之后的全部 2 个提交：
  - **插件与诊断**：`19d6824e` 新增 `@lcode/lcode-guide-plugin` 内置内容包（公开身份 `lcode-guide@lcode-plugins-official`，默认启用），提供 `/guide` 命令与六个可独立发现的技能，更新官方插件定义、内置插件种子、SEA 资源与桌面 Agent 打包/暂存，并补齐单元与 e2e 验收。
  - **供应商策略**：`87d35cf6` 改用非 `Array.fromAsync` 的方式收集隐私流事件，补充隐私模型测试与 spec 说明。
- 库存根集合由 3030 增至 3031 项（新增 `lcode-guide-plugin/package.json` 受控输入）；`19d6824e` 已更新 `worker-source.ts` 与库存，重跑生成器后产物仍为 2380969 字节，只允许根 manifest 摘要（版本字段）变化；若出现其他漂移，先停下核对再提交。通知仍为 1203 包版本 / 31 复制组件 / 18 原生归档。
- 新建附注 tag `v3.22.8`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemon-casino/LemonCode` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.22.7 插件缓存隔离、供应商全局策略与托管服务收敛发行（2026-10-31）

- 根 `package.json` 的桌面版本由 `3.22.6` 更新为 `3.22.7`（补丁版本）。
- 发行包含 `v3.22.6` 之后的全部 5 个提交（含 1 个格式修正），按主题：
  - **运行时环境**：`a329fa36` 将 Windows Job Object 收敛到 shared 原生模块并收紧托管服务后代，`321226f0` 在 Host 退出后回收 POSIX 服务组。
  - **供应商策略**：`810f4fb6` 为所有供应商统一全局请求历史、隐私掩码开关与压缩策略，新增隐私引擎、模型与所有者及 v4 运行时偏好协议，重建供应商设置界面，并保持 node_repl 的 Koffi 原生模块外置。
  - **插件与内置资源**：`1af27a5d` 隔离 Lemon 插件缓存命名空间、迁移官方插件缓存并保护内置插件，补齐 browser-use 与 node-repl-host 的 LICENSE/NOTICE 与生命周期验收。
  - **格式修正**：`de9bae91` 用 oxfmt 重排 provider-management 夹具、插件 e2e 测试与隐私 spec，不改变行为。
- 库存根集合仍为 3030 项；`1af27a5d` 已更新 `worker-source.ts` 哈希（`0483fdbb…` → `89a7bb94…`，产物由 2378313 增至 2380835 字节），重跑生成器后只允许根 manifest 摘要（版本字段）变化；若出现其他漂移，先停下核对再提交。通知仍为 1203 包版本 / 31 复制组件 / 18 原生归档。
- 新建附注 tag `v3.22.7`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemon-casino/LemonCode` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.22.6 Node 内置模块与桌面构建存活修复发行（2026-10-30）

- 根 `package.json` 的桌面版本由 `3.22.5` 更新为 `3.22.6`（补丁版本）。
- 发行包含 `v3.22.5` 之后的 1 个提交：`62682e3b` 让 shared boundedWorker 不再静态导入 `node:sea`，改为创建执行单元时按运行时能力读取；Desktop、HTTP Server 与 Server CLI 的 tsup 配置显式保留 `node:` 前缀，并新增构建产物内置模块边界检查；桌面生产构建改用当前 Node 直接运行包内 tsup/Vite CLI，记录阶段启动、PID、完成/失败与心跳；补齐构建脚本类型声明与 `specs/node-builtins-and-desktop-build-liveness.md` 的验收边界。
- 库存根集合仍为 3030 项；该提交未改动任何库存输入，重跑生成器后只允许根 manifest 摘要（版本字段）变化；若出现其他漂移，先停下核对再提交。`worker-source.ts` 重新生成后仍为 2378313 字节，与 v3.22.5 库存一致。
- 本次分支推送将携带 `v3.22.5` 之后的全部提交（含 `v3.22.5` 发行提交 `955edf0d` 与测试夹具修复 `8ad8e6ed`），因为上一轮主仓库分支推送因 SSH 连接被服务器断开而未完成。
- 新建附注 tag `v3.22.6`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemon-casino/LemonCode` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.22.5 工作区、搜索与构建管线修复发行（2026-10-30）

- 根 `package.json` 的桌面版本由 `3.22.4` 更新为 `3.22.5`（补丁版本）。
- 发行包含 `v3.22.4` 之后的全部 18 个提交，按主题：
  - **工作区生命周期**：`cb85bf89` 保留检出与准备恢复、`53453c58` 简化来源模式、`ad4a1902` 隐藏继承设置与草稿弹层、`6dd1d89a` 修复能力提示闪烁、`7efe3eeb` 安全停止孤立托管服务树。
  - **搜索与运行时**：`0a2ac12f` 隔离并限制工作区搜索、`40b962ed` 适配 Agent 内存预算并隔离 Worker 堆、`8d5071f5` 请求超时后保留活跃 Agent、`046d43b4` 仅保留当日诊断日志。
  - **服务与 UI**：`c27c4cbf` 托管服务预览地址换行、`ca298f41` 从 HTTP ESM bundle 外置 socks、`93e4c33e` 桌宠气泡拖拽与透明点击穿透。
  - **OAuth 与供应商**：`da926260` 升级插件并加固账号配额恢复、`8871197c` 刷新内嵌 OAuth worker 与库存、`2952dbe5` 更新供应商图标行尾。
  - **CLI 与构建**：`09cd15ff` 刷新 node repl 声明 sourcemap、`d9cf018e` 统一桌面构建准备与命令参数编码，并在搜索模块的 CJS 编译边界处理 `import.meta`；`8ad8e6ed` 修正桌面 Main 日志测试夹具对共享 Node 保留模块的加载。
- 库存根集合由 3026 增至 3030 项（新增受控输入来自上述提交）；`worker-source.ts` 随 `8871197c` 刷新，哈希由 `1321bae7…` 变为 `0483fdbb…`，已在提交内与库存记录一致。发行提交重跑生成器后只允许根 manifest 摘要（版本字段）变化；若出现其他漂移，先停下核对再提交。
- 新建附注 tag `v3.22.5`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemon-casino/LemonCode` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.22.4 模型流式调用上下文修复发行（2026-10-29）

- 根 `package.json` 的桌面版本由 `3.22.3` 更新为 `3.22.4`（补丁版本）。
- 发行包含 `v3.22.3` 之后的 1 个提交：`719c5d8e` 在创建模型流时保留调用上下文，确保原生压缩候选与运行时时序使用同一份 invocation context；补充契约、Runtime 与原生压缩夹具测试，并登记到上下文压缩回归入口与 Agent 构建溯源。
- 库存根集合仍为 3026 项；该提交未改动任何库存输入，重跑生成器后只允许根 manifest 摘要（版本字段）变化；若出现其他漂移，先停下核对再提交。
- 新建附注 tag `v3.22.4`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemon-casino/LemonCode` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.22.3 macOS Helper 测试物理路径修复发行（2026-10-29）

- 根 `package.json` 的桌面版本由 `3.22.2` 更新为 `3.22.3`（补丁版本）。
- 发行包含 `v3.22.2` 之后的 1 个提交：`d16c607b` 在 macOS Helper 错误架构夹具中按 `realpath` 区分构建 Node 与 PiP，避免临时目录符号链接或 Windows junction 把路径别名误判为架构不符；同步更新 `specs/computer-use-open-replacement.md` 的验收说明。该提交只改测试与规范，不改变产品行为。
- 库存根集合仍为 3026 项；该提交未改动任何库存输入，重跑生成器后只允许根 manifest 摘要（版本字段）变化；若出现其他漂移，先停下核对再提交。
- 本次分支推送将携带 `v3.22.0` 之后的全部提交（含 `v3.22.1`、`v3.22.2`），因为前两轮主仓库分支推送均因 SSH 连接被服务器断开而未完成。
- 新建附注 tag `v3.22.3`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemon-casino/LemonCode` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.22.2 工作区生命周期与压缩验收工具发行（2026-10-29）

- 根 `package.json` 的桌面版本由 `3.22.1` 更新为 `3.22.2`（补丁版本）。
- 发行包含 `v3.22.1` 之后的全部 5 个提交，按主题：
  - **工作区生命周期**：`e2502245` 的独立创建与作用域内生命周期管理、`bf879d4b` 的 setup 失败诊断保留、`1479337f` 的既有检出复用与协作初始化恢复。
  - **桌面签名**：`0e4cd3cc` 在嵌套签名前封装 macOS PiP。
  - **上下文压缩验收工具**：`d1d55501` 的只读诊断命令、Desktop/Agent 日志报告、固定回归入口与手动跨平台 CI 工作流（不触发部署、不使用供应商 secrets）。
- 库存根集合仍为 3026 项；`worker-source.ts` 随供应商回填再次刷新，哈希由 `d7867435…` 变为 `1321bae7…`，已在提交内与库存记录一致。发行提交重跑生成器后只允许根 manifest 摘要（版本字段）变化；若出现其他漂移，先停下核对再提交。
- 本次分支推送将携带 `v3.22.0` 之后的全部提交（含 `v3.22.1`），因为上一轮主仓库分支推送因 SSH 连接被服务器断开而未完成。
- 新建附注 tag `v3.22.2`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemon-casino/LemonCode` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.22.1 上下文压缩生命周期与 macOS 打包身份发行（2026-10-29）

- 根 `package.json` 的桌面版本由 `3.22.0` 更新为 `3.22.1`（补丁版本）。
- 发行包含 `v3.22.0` 之后的全部 5 个提交，按主题：
  - **上下文压缩**：`ce453794` 的原生与后台压缩生命周期（可移植转录、作用域候选、后台候选与持久化存储）、`88e4210d` 的首次发送不阻塞的持久压缩准备（恢复作用域候选、运行时空闲预生成摘要、有界工具结果事实、共享请求字节守卫、Agent 构建溯源）。
  - **用量语义**：`5c56cd46` 区分未上报的缓存用量与真实零，协议快照与用量状态栏同步覆盖。
  - **备份**：`eccdf32d` 大型 Git 归档 JSON 改为流式序列化，避免整包驻留内存。
  - **发行与打包**：`ec82aaf4` 隔离 macOS 应用身份（新增 `macos-app-identity`、`macos-launcher-uuid` 脚本与测试，调整签名、electron-builder 与发布工作流）并刷新 OAuth worker。
- 库存根集合仍为 3026 项；`worker-source.ts` 随供应商回填刷新，哈希由 `0b967124…` 变为 `d7867435…`，已在 tag 后提交内与库存记录一致。发行提交重跑生成器后只允许根 manifest 摘要（版本字段）变化；若出现其他漂移，先停下核对再提交。
- 新建附注 tag `v3.22.1`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemon-casino/LemonCode` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.22.0 上下文边界与模型过载分类发行（2026-10-29）

- 根 `package.json` 的桌面版本由 `3.21.9` 更新为 `3.22.0`（次版本号提升）。
- 发行包含 `v3.21.9` 之后的全部 3 个提交：`1367e543` 的模型过载分类与不可达服务快速提示、`45d261cd` 的活跃历史上界与归档工具结果保留、`f97508fc` 的生产环境跳过调试序列化。v3.21.9 已发布，新版本必须包含其后的源码，不能复用同一提交或仅改版本号。
- 本轮未改动任何库存输入（`package.json` 仅版本字段、锁文件、`third-party/*` 与 `worker-source.ts` 均未变），库存输入仍为 3026；`worker-source.ts` 生成产物在提交内已与库存哈希一致（`0b967124`），发行提交不改动它。重跑生成器后只允许根 manifest 摘要变化；若出现其他漂移，先停下核对再提交。
- 新建附注 tag `v3.22.0`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemon-casino/LemonCode` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.21.9 桌面宿主诊断保留发行（2026-10-29）

- 根 `package.json` 的桌面版本由 `3.21.8` 更新为 `3.21.9`。
- 发行包含 `v3.21.8` 之后的全部 1 个提交：`6dc77b0b` 的桌面 host stderr 与致命诊断保留（启动失败时不再丢失宿主进程的诊断输出）。v3.21.8 已发布，新版本必须包含其后的源码，不能复用同一提交或仅改版本号。
- 本轮未改动任何库存输入（`package.json`、锁文件、`third-party/*` 与 `worker-source.ts` 均未变），库存输入仍为 3026；`worker-source.ts` 生成产物在提交内已与库存哈希一致（`0b967124`），发行提交不改动它。重跑生成器后只允许根 manifest 摘要变化；若出现其他漂移，先停下核对再提交。
- 新建附注 tag `v3.21.9`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemon-casino/LemonCode` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.21.8 能力发现与品牌标识发行（2026-10-28）

- 根 `package.json` 的桌面版本由 `3.21.7` 更新为 `3.21.8`。
- 发行包含 `v3.21.7` 之后的全部 21 个提交，按主题：
  - **上下文与工具**：`088bfd67` 请求级能力发现、`560eb5aa` 会话运行时分分组工具、`1227402a` 按任务上下文选择专家工具、`47f12079` 聚焦调查与阶段化技能加载、`98ab4fca` 无额外检索地观察上下文来源、`d1380db9` 共享聚焦调查指引、`d69363d9` 不依赖 shell 的有界搜索、`d038efd3` 有界调查证据移交、`95ddef63` 同文件替换原子化、`a11253c5` 单次工具调用内自适应上下文、`e3cab1b6` 适用操作前加载阶段指引、`dc0b3858` 避免后续调用时保持连贯上下文、`03f97990` 格式化后的新鲜度限定与版本守卫。
  - **品牌**：`c6bbdfab` 采用火焰回望狐狸标识，新增 `brand:sync` 脚本与 `sharp` 开发依赖。
  - **供应商与运行时**：`e474c0db` 供应商 OAuth 升级与账号自动刷新、`09bda96a` 项目环境投影与字面 cwd 保留。
  - **UI**：`b11b0907` API Key 录入精简与资源管理器本地化同步、`0ee1882a` 设置加载闪烁与空侧栏提示、`f96b2f9e` 项目文件夹行与来源指示紧凑。
  - **生成物与文档**：`c328bb3f` node-repl 声明映射同步、`340e0e02` 工具延迟期间保护自动记忆与历史召回。
- 库存输入由 3025 增至 3026：`package.json` 新增 `sharp` 开发依赖，使依赖图新增一个输入文件（根集合变化），该变化已随 tag 后提交重生成；本次发行重跑生成器后**只同步根 manifest 摘要**，`worker-source.ts` 生成产物在提交内已与库存哈希一致（`0b967124`），发行提交不改动它。
- 许可复核（2026-10-28）：`sharp` 带入 8 个 `@img/sharp-*`（LGPL-3.0-or-later），首次使 `licenses.mjs check` 失败。复核确认它们仅在 `scripts/sync-brand-assets.mjs` 生成品牌图标时使用，属 `devDependencies`、生产依赖图中 0 条，安装包与手机端产物都不含 libvips，LGPL 源码提供义务不随分发产生；按既有 lightningcss 先例在 `WEAK_ALLOW` 登记结论（`weakAllowReason` 对 `isProd` 仍返回 null，进入生产图会重新失败）。
- 新建附注 tag `v3.21.8`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemon-casino/LemonCode` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.21.7 遥测追踪与宠物任务气泡发行（2026-10-26）

- 根 `package.json` 的桌面版本由 `3.21.6` 更新为 `3.21.7`。
- 发行包含 `v3.21.6` 之后的全部 5 个提交：`1c25e39d` 的卸载时清理侧栏宿主、`3b68defd` 的 Responses 工具保留可选参数、`dc3dadfc` 的桌面任务活动宠物气泡、`dd53edb7` 的本地发送准备与 HTTP 发送遥测追踪、`b0807d0f` 的根与 CLI 工作区格式归一。v3.21.6 已发布，新版本必须包含其后的源码，不能复用同一提交或仅改版本号。
- 本轮 `third-party/mise/sources.json`、`native-search/sources.json`、`npm-overrides.json` 已随上游提交刷新（磁盘与 HEAD 一致），但 `copied-components.json` 根集合未变，库存输入仍为 3025；`worker-source.ts` 生成产物在提交内已与库存哈希一致（`f355a131`），发行提交不改动它。生成器重跑后只允许根 manifest 摘要变化；若出现其他漂移，先停下核对再提交。
- 新建附注 tag `v3.21.7`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemon-casino/LemonCode` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.21.6 供应商额度语义与提交审核修复发行（2026-10-26）

- 根 `package.json` 的桌面版本由 `3.21.5` 更新为 `3.21.6`。
- 发行包含 `v3.21.5` 之后的全部 3 个提交：`290029be` 的供应商额度范围、组件失败与计费路径语义修正、`c88295f0` 的设置监听去重与文件图标解析、`d3a71a32` 的手动提交限制、审核侧栏状态与远程会话路由修复。v3.21.5 已发布，新版本必须包含其后的源码，不能复用同一提交或仅改版本号。
- 本轮库存根集合未变（仍为 3025 项），但 `claude.ts`、`claude-quota.ts`、`claude-quota.test.ts`、`vendor-compatibility-patch.mjs` 与生成的 `worker-source.ts` 随供应商回填刷新（worker 由 `ea20f8f5` 变为 `f355a131`）。生成器重跑后只允许根 manifest 摘要变化；若出现其他漂移，先停下核对再提交。
- 新建附注 tag `v3.21.6`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemon-casino/LemonCode` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.21.5 备份管理统一与宠物会话跟随发行（2026-10-26）

- 根 `package.json` 的桌面版本由 `3.21.4` 更新为 `3.21.5`。
- 发行包含 `v3.21.4` 之后的全部 4 个提交：`5ee8866a` 的在途请求跟踪不再使用固定并发上限、`ddaecc8c` 的宠物跟随当前会话活动、`13956fd0` 的备份管理统一与壁纸幻灯片、`360f8b27` 的 WorkBuddy 配额路由可靠恢复。v3.21.4 已发布，新版本必须包含其后的源码，不能复用同一提交或仅改版本号。
- 本轮库存根集合未变（仍为 3025 项），但 `package.json` 新增 `test:appearance:ui` 等测试脚本、`worker-source.ts` 随供应商回填重新生成（`81aadfdf` → `ea20f8f5`）。生成器重跑后只允许根 manifest 摘要变化；若出现其他漂移，先停下核对再提交。
- 新建附注 tag `v3.21.5`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemon-casino/LemonCode` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.21.4 宠物显示模式与模型速度能力发行（2026-10-25）

- 根 `package.json` 的桌面版本由 `3.21.3` 更新为 `3.21.4`。
- 发行包含 `v3.21.3` 之后的全部 2 个提交：`fa40baf7` 的宠物显示模式与远端宠物条目隐藏、`7f80abd9` 的模型速度能力遵循与会话速度继承。v3.21.3 已发布，新版本必须包含其后的源码，不能复用同一提交或仅改版本号。
- 本轮库存根集合未变（仍为 3025 项），但 `packages/provider-node/src/provider-auth/native/openai-request.ts` 与生成的 `worker-source.ts` 内容更新，二者哈希随上游提交同步刷新（worker 由 `ae56575b` 变为 `81aadfdf`）。生成器重跑后只允许根 manifest 摘要变化；若出现其他漂移，先停下核对再提交。
- 新建附注 tag `v3.21.4`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemon-casino/LemonCode` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.21.3 计划更新关机保护发行（2026-10-25）

- 根 `package.json` 的桌面版本由 `3.21.2` 更新为 `3.21.3`，库存只同步该 manifest 的输入摘要；依赖图、锁文件与许可证材料不变。
- 发行包含 `v3.21.2` 之后的全部 1 个提交：`a9d46f95` 的计划更新关机期间避免启动失败（桌面数据库启动中继与宿主进程恢复）。v3.21.2 已发布，新版本必须包含其后的源码，不能复用同一提交或仅改版本号。
- 本轮 `third-party/copied-components.json` 根集合未变，库存输入仍为 3025；`worker-source.ts` 生成产物在提交内已与库存哈希一致（`ae56575b`），发行提交不改动它。
- 新建附注 tag `v3.21.3`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号）；分支按 2026-10-25 分流规则推送到自建 `origin`（git.lemon.vin）的 `main`。不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、`origin/main`（git.lemon.vin）等于同一提交、Actions 在 `lemon-casino/LemonCode` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.21.2 工具输入校验与共享租约修复发行（2026-10-24）

- 根 `package.json` 的桌面版本由 `3.21.1` 更新为 `3.21.2`，库存只同步该 manifest 的输入摘要；依赖图、锁文件与许可证材料不变。
- 发行包含 `v3.21.1` 之后的全部 2 个提交：`8818e227` 的共享租约保留至取消反馈落定、`ddb07553` 的 Git URL 要求澄清与带标签输入错误提示。v3.21.1 已发布，新版本必须包含其后的源码，不能复用同一提交或仅改版本号。
- 本轮 `third-party/copied-components.json` 根集合未变，库存输入仍为 3025；`worker-source.ts` 生成产物在提交内已与库存哈希一致（`ae56575b`），发行提交不改动它。
- 新建附注 tag `v3.21.2`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号），不推送 `L-GO` 分支；不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、Actions 在 `lemon-casino/LemonCode` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.21.1 桌面性能收尾与远程设备复用发行（2026-10-24）

- 根 `package.json` 的桌面版本由 `3.21.0` 更新为 `3.21.1`，库存只同步该 manifest 的输入摘要；依赖图、锁文件与许可证材料不变。
- 发行包含 `v3.21.0` 之后的全部 9 个提交：`c5263338` 的 OAuth 配额路由免手动刷新恢复、`c741e584` 的 Codex 宠物市场与桌面快捷聊天、`57cd732c` 的兼容准备区间暴露、`bf583d6a` 的 Git 仓库事实按需解析、`b869653b` 的常驻指引裁剪并保留编译器契约、`b06ce523` 的自动评审指纹批量与能力回退、`cd663657` 的分阶段延迟验证与构建输入同步、`2faf616d` 的打开项目复用远程设备连接、`db39e344` 的 v3.21.0 重打包记录。v3.21.0 已发布，新版本必须包含其后的源码，不能复用同一提交或仅改版本号。
- 本轮 `third-party/copied-components.json` 根集合未变，库存输入仍为 3025；`worker-source.ts` 生成产物在提交内已与库存哈希一致（`ae56575b`），发行提交不改动它。
- 新建附注 tag `v3.21.1`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号），不推送 `L-GO` 分支；不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、Actions 在 `lemon-casino/LemonCode` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### 远程资源部署夹具与能力契约同步（2026-10-24）

- `v3.21.0` 的 Actions `40067794972` 在 `Remote workspace runtimes` 的 `pnpm test:remote-assets` 失败，39 项中 38 项通过。完整内置部署夹具手写的 Agent 内容只有 `project/native`、`project/routeNative`，缺少已加入生产部署校验的 `lcode_protocol.project_native.independent`；本地定向测试已复现相同错误。
- `scripts/remote-runtime-download.test.mjs` 的成功部署夹具通过既有 `serverRequire` 和 `@lcode/server/remote/remoteBundleCapabilityCheck.js` 公开子路径读取 `PROJECT_NATIVE_AGENT_MARKERS`，将完整标记写入假 Agent。能力要求仍由服务端校验模块唯一维护，临时资源由当前测试创建并清理，不增加运行时状态或写入路径。
- 夹具继续通过真实归档、SHA、内置源、cache 和隔离 SSH backend 执行部署；生产安装后能力检查通过才写成功 marker。保留 `serverBundleDeployCheck.test.ts` 中缺少独立调度能力的旧 Agent 被拒绝的反例，不放宽校验或跳过测试。
- 验证顺序：已有失败场景复现 → 补齐夹具 → 同一场景通过 → 完整 `pnpm test:remote-assets`（含旧 Agent 反例）→ 根 `pnpm typecheck` / `pnpm lint`、changed 架构与改动文件格式检查。只有本地验证通过后提交修复；修复提交创建时既有 tag 仍指向原发行提交，未随修复移动。
- 同日经用户明确授权重新打包 `v3.21.0`：版本号保持 `3.21.0`，以远端旧 tag 对象 `40262bc5` 为 lease 两次核对无并发变化后，删除旧远端 tag 并推送指向本修复提交的新附注 tag（对象 `ace969cc`，解引用 `f78e0f37`），触发 Actions run 44 全新六平台构建，不复用 run 43 的任何产物。重打前在本地复跑 `pnpm test:remote-assets` 39/39 通过，发行输入与生成产物未变（3025 项、worker 哈希 `2555f249`）；手机端产物重建后与 `dfcf326` 字节一致（修复只改测试与规格），cfworker-remote 无需新提交。仅本次授权允许移动 tag；若远端出现并发变化则停止覆盖并重新核查。
- 本轮本地验证：原失败定向场景 1/1、完整远程资源测试 39/39 通过；根 typecheck、lint 和改动文件格式检查通过，架构 baseline 0、新增 0。仅修改非 managed 测试脚本和此规格，测试脚本净增 4 行；未修改生产模块或执行远端发行。

```mermaid
sequenceDiagram
  participant Fixture as 隔离部署夹具
  participant Contract as 服务端能力契约
  participant Deploy as 既有部署流程
  Fixture->>Contract: 读取 PROJECT_NATIVE_AGENT_MARKERS
  Fixture->>Fixture: 写入假 Agent 并重新归档、计算 SHA
  Fixture->>Deploy: 从内置源安装完整资源
  Deploy->>Deploy: 检查能力后写入成功 marker
```

### v3.21.0 工具窗口与用量别名发行（2026-10-24）

- 根 `package.json` 的桌面版本由 `3.20.9` 更新为 `3.21.0`（次版本号提升）。
- 发行包含 `v3.20.9` 之后的全部 8 个提交：`a7cf2729` 的会话级可分离工具窗口、`588662db` 的持久化模型别名进入用量投影、`d9b535dc` 的授权插件更新与月度配额恢复、`2977134c` 的远端原生请求独立调度、`ba39cfa9` 的混合项目双源合并为单图标、`7706675b` 的远控集成检查先准备 CLI 公开包、`16b0154e` 的重复工具警告基于已落定结果、`c82fa693` 的发行验证记录更新。v3.20.9 已发布，新版本必须包含其后的源码，不能复用同一提交或仅改版本号。
- 本轮 `third-party/copied-components.json` 新增 commandcode 0.1.15、grok 0.2.1、qoder 0.2.31、trae 0.2.20 四个供应商插件包的独立归因条目（上游修订以各自 `referenceRevision` 为准），库存输入由 3020 增至 3025；必须重新生成 `THIRD-PARTY-NOTICES.md` 与库存，不能只改 manifest 摘要。
- `worker-source.ts` 生成产物在提交内已与库存哈希一致（`2555f249`），发行提交不改动它。
- 新建附注 tag `v3.21.0`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号），不推送 `L-GO` 分支；不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、Actions 在 `lemon-casino/LemonCode` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### 远控集成检查先准备 CLI 公开包（2026-10-24）

- 已确认 `v3.20.9` 的 Actions `40058361348` 在 Linux x64 的 `pnpm test:remote-control` 失败：`project-native-admission.test.ts` 经真实 Agent server 导入 `@lcode/adapters/exec`，包的生产 exports 指向尚未构建的 `dist/exec/index.js`。该步骤位于 CLI typecheck/build 之前，本地遗留 dist 不能作为验收依据。
- 远控回归包含真实 Agent server 的集成检查，其 CLI 依赖应使用生产公开包入口及 TypeScript 编译产物。保留 `scripts/test-remote-control.mjs`、UI tsconfig、CLI package exports 和原编译语义。
- `.github/workflows/desktop-release.yml` 的 Linux x64 检查步骤先执行既有 `pnpm --dir apps/lcode-cli typecheck`，再执行远控与远程供应商测试。CLI 的 Turbo `typecheck.dependsOn: ["^build"]` 和 `build.dependsOn: ["^build"]` 必须保证公开依赖先构建；`build.outputs` 必须声明 `dist/**`，使冷缓存构建和命中缓存时都提供实际产物。
- 同一检查步骤只执行一次 CLI typecheck；构建/检查失败按原工作流直接失败。该步骤与测试保持相同的 Linux x64 matrix 条件、工作目录和依赖安装结果，不借用其他 job 的文件，不增加独立构建命令、缓存、环境变量或放行分支。
- `scripts/github-actions-environment.test.mjs` 在既有 `pnpm test:release` 内检查该顺序和 Turbo 产物契约，并以倒置顺序、删除前置检查、移除依赖构建或缓存产物的反例证明回归会失败。
- 事件顺序：安装依赖 → 公共发行契约检查 → CLI 依赖构建并类型检查 → 远控/远程供应商测试 → 根类型与 Lint、CLI Lint、架构检查 → 原打包/发布链。这里不修改原桌面持续链路/手机恢复链路、owner/lease、身份键、业务协议或资源所有者。
- 验收按 CI 顺序执行 CLI typecheck、`pnpm test:remote-control`、`pnpm test:remote-providers`、根 `pnpm typecheck` / `pnpm lint` 与架构检查。保留并行本地改动；不移动既有 tag，不把本地验证写成远端六平台已成功。
- 本轮验证：CLI `typecheck --force` 的 27 个任务全部成功、0 缓存；Turbo dry run 确认 Core/Adapters 的 build 依赖包含 Contracts 与 dynamic-workflow；远控 200/200、远程供应商 16/16、依赖安全 11/11；发行回归 175 通过、1 项按平台跳过。根与 CLI lint 成功（CLI 保留既有 warning），完整架构检查 baseline 0、新增 0。
- CI 修复初次验证时，未提交的 `AnimatedSidePanePanel.tsx` 曾有三处 scoped side-tab 回调类型错误；后续保持必填子代理回调、保留可选 workflow 回调的缺席状态后，根 `pnpm typecheck` 已通过。CI 修复提交仅修改工作流、发行回归与此规格（+63/-1，净增 62 行），侧栏修复保留在现有侧栏改动中。修复需由包含新提交的后续发行 tag 使用；旧 `v3.20.9` 运行仍绑定旧提交。

### v3.20.9 桌面优化收尾与依赖清理发行（2026-10-23）

- 根 `package.json` 的桌面版本由 `3.20.8` 更新为 `3.20.9`。
- 发行包含 `v3.20.8` 之后的全部 18 个提交：`fc7438ef` 的桌面优化收尾与遗留特性清理（含依赖图收缩：`pnpm-lock.yaml` 大幅缩减、`npm-overrides.json` 清除过时条目、`release-review-baseline.json` 材料缺口减少）、`c57c2c67` 的 ZCode 插件升级至 0.1.24、`87cdb07d` 的文件失效合并不阻塞事件接收、`c76de99e`/`c7d22949`/`7f2b7a4c` 的混合项目重启恢复、双源图标与原生准入放行、`28564e74` 的终端消费背压与 Windows PTY 回收、以及 `747e7939`/`74abcc70`/`abee40be`/`d14382ea`/`f31b1806`/`baee21f1`/`41895bb1`/`7a40e997`/`ad94b90d`/`7cd31c7a` 等桌面与 UI 资源生命周期优化及其验证记录。v3.20.8 已发布，新版本必须包含其后的源码，不能复用同一提交或仅改版本号。
- 本轮依赖图实际变化：库存输入由 3021 降至 3020（遗留生产依赖移除），`third-party/npm-overrides.json` 与 `release-review-baseline.json` 内容减少。发行提交重新生成库存后应只同步根 manifest 摘要；若生成结果出现其他漂移，先停下核对再提交。
- `worker-source.ts` 生成产物在提交内已与库存哈希一致（`d73f4788`），发行提交不改动它。
- 新建附注 tag `v3.20.9`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号），不推送 `L-GO` 分支；不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、Actions 在 `lemon-casino/LemonCode` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.20.8 Codex 响应保留与项目路由收口发行（2026-10-23）

- 根 `package.json` 的桌面版本由 `3.20.7` 更新为 `3.20.8`，库存只同步该 manifest 的输入摘要；依赖图、锁文件与许可证材料不变。
- 发行包含 `v3.20.7` 之后的全部提交：`b469320d` 的 Codex 最终响应文本保留与空连通性探测拒绝、`2252bc4f` 的后台控制台隐藏并保留进程复用与清理、`fae2d99f` 的 Computer Use 身份迁移与旧插件市场源退役、`41908a7d` 的 macOS helper 安装保留应用包身份、`42b6bd68` 的运行时诊断识别 Node 打包产物、`7a4885ce` 的冷任务头部元数据改读任务索引、`8c6ef354` 的 MCP 选择器移出原生项目路由、`799acaf6` 的项目路由选择器收口与已接受作用域保留。v3.20.7 已发布，新版本必须包含其后的源码，不能复用同一提交或仅改版本号。
- 本轮 `third-party/copied-components.json` 根集合未变，库存输入仍为 3021；`worker-source.ts` 生成产物在提交内已与库存哈希一致（`2b08ae20`），发行提交不改动它。
- 新建附注 tag `v3.20.8`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号），不推送 `L-GO` 分支；不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、Actions 在 `lemon-casino/LemonCode` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.20.7 供应商协议跟进与桌面启动优化发行（2026-10-23）

- 根 `package.json` 的桌面版本由 `3.20.6` 更新为 `3.20.7`。
- 发行包含 `v3.20.6` 之后的全部提交：`4406c614` 的协议兼容加固与 worker 清理、`aa38f4b0` 的侧栏移除与删除前重连、`20dacdc7` 的请求上下文聚焦与 Git 确认去重、`cce2c2a7` 的编辑器发现异步化与去重扫描、`884243e9` 的启动动画开销降低与完整视频帧保留、`1e49315c` 的作用域文件操作与任务菜单错误上报、`0a242dfa` 的取消路由恢复与会话重试隔离、`0eaeb8b7` 的记忆优化计划与证据文档。v3.20.6 已发布，新版本必须包含其后的源码，不能复用同一提交或仅改版本号。
- 本轮 `third-party/copied-components.json` 新增 “Magpie provider protocol follow-up adaptations” 归因条目（上游修订 `1b06308f`），库存输入由 3017 增至 3021；必须重新生成 `THIRD-PARTY-NOTICES.md` 与库存，不能只改 manifest 摘要。
- 新建附注 tag `v3.20.7`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号），不推送 `L-GO` 分支；不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、Actions 在 `lemon-casino/LemonCode` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.20.6 跨平台协议兼容与项目归档发行（2026-10-22）

- 根 `package.json` 的桌面版本由 `3.20.5` 更新为 `3.20.6`。
- 发行包含 `v3.20.5` 之后的全部提交：`8851b4d1` 的跨平台供应商协议兼容回填（Qoder 工具配对/缓存标记/Windows 运行时发现、Devin 空响应识别、Zen Free 增量 ID、Factory 账单行保留、Grok 工具选择）、`07598755` 的 Renderer 契约检查不依赖预构建产物、`33389c13` 的项目永久删除与归档。v3.20.5 已发布，新版本必须包含其后的源码，不能复用同一提交或仅改版本号。
- 本轮 `third-party/copied-components.json` 新增 “Magpie provider cross-platform compatibility backports” 归因条目（上游修订 `7ee60f82`），库存输入由 3014 增至 3017；必须重新生成 `THIRD-PARTY-NOTICES.md` 与库存，不能只改 manifest 摘要。
- 新建附注 tag `v3.20.6`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号），不推送 `L-GO` 分支；不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、Actions 在 `lemon-casino/LemonCode` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.20.5 供应商、CLI 与桌面稳定性发行（2026-10-22）

- 根 `package.json` 的桌面版本由 `3.20.4` 更新为 `3.20.5`。
- 发行包含 `v3.20.4` 之后的全部提交：供应商目录非法响应归一与可操作 check-in 失败不再自动重试、更新进度与供应商配置诊断日志有界、桌面 Renderer 类型检查恢复、CUA 未签名发行与 PiP 恢复、Git 评审 watcher 取消即时生效、Host 资源释放不调用远端代理处置、CLI 统一读取旧版 artifact URI。v3.20.4 已发布，新版本必须包含其后的源码，不能复用同一提交或仅改版本号。
- 本轮 `third-party/copied-components.json` 新增 `packages/provider/src/tool-schema.ts` 归因根，库存输入由 3011 增至 3014；必须重新生成 `THIRD-PARTY-NOTICES.md` 与库存，不能只改 manifest 摘要。
- 新建附注 tag `v3.20.5`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`（fetch/push 均使用 lemonllhon 账号），不推送 `L-GO` 分支；不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。该仓库 fetch/push 均使用 lemon-casino 账号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、Actions 在 `lemon-casino/LemonCode` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.20.4 Git 变更页刷新稳定性发行（2026-10-22）

- 根 `package.json` 的桌面版本由 `3.20.3` 更新为 `3.20.4`，库存只同步该 manifest 的输入摘要；依赖图、锁文件与许可证材料不变。
- 发行包含 `4d2118d0` 的 Git 变更页后台刷新稳定性修复（读取期间保留文件操作控件、Diff 与展开状态不丢失、同来源 Diff 串行与合并）及其浏览器回归，以及 `b05e4866` v3.20.3 之后的全部提交。v3.20.3 已发布，新版本必须包含其后的源码，不能复用同一提交或仅改版本号。
- 同批提交包含 `specs/model-request-failure-lifecycle.md`，它只是排查与待实施方案，未改动行为代码，不构成运行时变更。
- 本轮库存输入条数不变（3011），`worker-source.ts` 生成产物在该提交内已与库存哈希一致，发行提交不改动它。
- 新建附注 tag `v3.20.4`，只推送该 tag 至 `code` remote 对应的 `lemonllhon/Code`，不推送 `L-GO` 分支；不移动或覆盖既有 tag。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。
- 验收远端 tag 解引用后的 SHA 等于该 tag 指向的提交、Actions 在 `lemon-casino/LemonCode` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.20.3 备份生命周期与 Git 上下文整合发行（2026-10-21）

- 根 `package.json` 的桌面版本由 `3.20.2` 更新为 `3.20.3`，库存只同步该 manifest 的输入摘要；依赖图、锁文件与许可证材料不变。
- 发行包含 `def9a10f` 的统一供应商与 Git 自动备份生命周期、`d218770b` 的任务加载提示闪烁修复、`a6dcacdd` 的 Git 与项目记忆实时上下文整合、`85c7347e` 的 SSH 连接设置精简与别名搜索，以及 `9fd44c8a` v3.20.2 之后的全部提交。v3.20.2 已发布，新版本必须包含其后的源码，不能复用同一提交或仅改版本号。
- 本轮库存输入条数不变（3011），`worker-source.ts` 生成产物在该提交内已与库存哈希一致（`98e76f41`），发行提交不改动它。
- 新建附注 tag `v3.20.3`，只推送至 `code` remote 对应的 `lemonllhon/Code`；不移动或覆盖既有 tag。`L-GO` 以快进方式推送到 `code/L-GO`。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。
- 验收远端 tag 解引用后的 SHA 等于 `L-GO` 远端 SHA，Actions 在 `lemon-casino/LemonCode` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.20.2 远端恢复与账号路由修复发行（2026-10-21）

- 根 `package.json` 的桌面版本由 `3.20.1` 更新为 `3.20.2`，库存只同步该 manifest 的输入摘要；依赖图、锁文件与许可证材料不变。
- 发行包含 `85dd33ff` 的统一账号路由与提交评审稳定、`1977b50e` 的工作区连接与任务状态展示、`529d60a4` 的桌面重启后恢复受信任设备，以及 `02074d4d` v3.20.1 之后的全部提交。v3.20.1 已发布，新版本必须包含其后的源码，不能复用同一提交或仅改版本号。
- 本轮库存输入条数不变（3011），`worker-source.ts` 生成产物在该提交内已与库存哈希一致（`f5ca2bb0`），发行提交不改动它。
- 新建附注 tag `v3.20.2`，只推送至 `code` remote 对应的 `lemonllhon/Code`；不移动或覆盖既有 tag。`L-GO` 以快进方式推送到 `code/L-GO`。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。
- 验收远端 tag 解引用后的 SHA 等于 `L-GO` 远端 SHA，Actions 在 `lemon-casino/LemonCode` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.20.1 Git 评审工作台发行（2026-10-21）

- 根 `package.json` 的桌面版本由 `3.20.0` 更新为 `3.20.1`，库存只同步该 manifest 的输入摘要；依赖图、锁文件与许可证材料不变。
- 发行包含 `3c00175a` 的右侧评审工作台与仓库管理（手动/自动评审统一、Git 图、文件操作、远端管理与冲突解决）、跨平台账号发现与浏览器授权、多文件夹项目表单内嵌仓库获取，以及 `e96dd63f` v3.20.0 之后的全部提交。v3.20.0 已发布，新版本必须包含其后的源码，不能复用同一提交或仅改版本号。
- 本轮库存输入条数不变（3011），`worker-source.ts` 生成产物在该提交内已与库存哈希一致（`ea54b57d`），发行提交不改动它。
- 新建附注 tag `v3.20.1`，只推送至 `code` remote 对应的 `lemonllhon/Code`；不移动或覆盖既有 tag。`L-GO` 以快进方式推送到 `code/L-GO`。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。
- 验收远端 tag 解引用后的 SHA 等于 `L-GO` 远端 SHA，Actions 在 `lemon-casino/LemonCode` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.20.0 壁纸市场与启动恢复发行（2026-10-20）

- 根 `package.json` 的桌面版本由 `3.19.9` 更新为 `3.20.0`。
- 发行包含 `d6f8dbaf` 的壁纸市场与背景控制、`289c9cb6` 启动时清理已安装版本缓存、`d44a8289` 启动阶段遗留会话库恢复、`2f7c898d` 自动记忆审查完整响应保留、`f8f6c630` 定时任务仅可删除自身，以及 `169704a8` v3.19.9 之后的全部提交。v3.19.9 已发布，新版本必须包含其后的源码，不能复用同一提交或仅改版本号。
- 本轮 `third-party/copied-components.json` 与库存条目未变动；库存只同步根 manifest 的版本摘要。
- `packages/provider-node/src/provider-auth/plugins/worker-source.ts` 是由 `scripts/build-auth-plugin-worker.mjs` 生成的压缩产物。本地因 esbuild 版本差异重生成的字节不属于发行输入，发布前以 `git stash` 暂存、发布后恢复，提交对象与库存记录的哈希必须保持一致。
- 新建附注 tag `v3.20.0`，只推送至 `code` remote 对应的 `lemonllhon/Code`；不移动或覆盖既有 tag。`L-GO` 以快进方式推送到 `code/L-GO`。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。
- 验收远端 tag 解引用后的 SHA 等于 `L-GO` 远端 SHA，Actions 在 `lemon-casino/LemonCode` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.19.9 供应商插件兼容回填与浅色 Composer 精修发行（2026-10-20）

- 根 `package.json` 的桌面版本由 `3.19.8` 更新为 `3.19.9`。
- 发行包含 `f5ec3418` 的六个上游供应商插件兼容回填，`4a9561f7` 的浅色 Composer 效果与队列用量位置精修，以及 `11cf55d6` v3.19.8 之后的全部提交。v3.19.8 已发布，新版本必须包含其后的源码，不能复用同一提交或仅改版本号。
- 本轮 `third-party/copied-components.json` 新增 “Magpie provider compatibility backports” 条目（上游修订 `5b68df00`），库存因此不止同步根 manifest 摘要：必须执行 `node scripts/licenses.mjs notices` 重新生成 `THIRD-PARTY-NOTICES.md` 与 `third-party/inventory.json`，使新增归因组件及其根文件进入发行输入。
- 新建附注 tag `v3.19.9`，只推送至 `code` remote 对应的 `lemonllhon/Code`；不移动或覆盖既有 tag。`L-GO` 以快进方式推送到 `code/L-GO`。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。
- 验收远端 tag 解引用后的 SHA 等于 `L-GO` 远端 SHA，Actions 在 `lemon-casino/LemonCode` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.19.8 数据目录迁移与全档位火花发行（2026-10-20）

- 根 `package.json` 的桌面版本由 `3.19.7` 更新为 `3.19.8`，库存只同步该 manifest 的输入摘要；依赖图、锁文件与许可证材料不变。
- 发行包含 `e1b58fa4` 的 `.lcode` 数据根整体迁移与 SQLite online backup，`99de7a8c` 的全档位 Composer 火花与强度投影简化，以及 `e2429d4c` v3.19.7 之后的全部提交。v3.19.7 已发布，新版本必须包含其后的源码，不能复用同一提交或仅改版本号。
- 新建附注 tag `v3.19.8`，只推送至 `code` remote 对应的 `lemonllhon/Code`；不移动或覆盖既有 tag。`L-GO` 以快进方式推送到 `code/L-GO`。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。
- 验收远端 tag 解引用后的 SHA 等于 `L-GO` 远端 SHA，Actions 在 `lemon-casino/LemonCode` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.19.7 Composer 模型强调发行（2026-10-20）

- 根 `package.json` 的桌面版本由 `3.19.6` 更新为 `3.19.7`，库存只同步该 manifest 的输入摘要；依赖图、锁文件和许可证材料不变。
- 发行包含 `9d527383` 的 Composer 旗舰/最高思考强调线、提示栏表面样式与整合用量状态栏，以及 `210cc217` 完成轮记忆修复及其之前的提交。`a209fa51` 已作为 v3.19.6 发布，新版本必须包含其之后的源码，不能用同一 commit 或仅改版本号复用旧包。
- 新建附注 tag `v3.19.7`，只推送至 `code` remote 对应的 `lemonllhon/Code`；不移动或覆盖既有 tag。`L-GO` 正在该 tag 之前以快进方式推送到 `code/L-GO`。
- 发行输入以提交对象为准：`node scripts/verify-release-inputs.mjs --source=HEAD` 必须覆盖全部库存输入，本地工作区哈希不作为依据（Windows `core.autocrlf` 会改变工作区字节）。
- cfworker-remote 在桌面构建开始后，以 `LCODE_ENV=production pnpm build:mobile-web` 重新装配 `public`，提交信息记录源码提交 SHA；`public/site` 的发行目录由 Worker 实时代理 GitHub Release，不固化版本号。
- 验收远端 tag 解引用后的 SHA 等于 `L-GO` 远端 SHA，Actions 在 `lemon-casino/LemonCode` 完成六平台构建与公开 Release，cfworker-remote 的 `public` 与主仓库构建产物一致。

### v3.19.6 完成轮记忆修复发行（2026-10-19）

- 根 `package.json` 的桌面版本由 `3.19.5` 更新为 `3.19.6`，库存同步该 manifest 的输入摘要。版本元数据是本次发行提交的变更；依赖图与许可证材料沿用已验证源码提交。
- 发行包含 `210cc217` 的分段记忆提取、断点恢复、长正文与提取调度优化，以及该提交之前的修复。新建附注 tag `v3.19.6`，只推送至 `code` remote 对应的 `lemonllhon/Code`。
- 验收实际版本/tag 契约、暂存和提交快照的发行输入、提交前检查，以及远端 tag 解引用后的 SHA。推送成功后核对 Actions run 的 tag 与源码 SHA；构建开始与安装包发行完成分别记录。
- 源码回归沿用 `210cc217` 已通过的 466 项功能回归、137 项发行回归（1 项环境跳过）、类型、Lint、架构和性能验证；版本元数据变更执行对应发行门禁。

### v3.19.5 会话执行与权限修复发行（2026-10-19）

- 根 `package.json` 是桌面版本唯一所有者，本轮从 `3.19.4` 更新为 `3.19.5`。依赖、锁文件、CLI 独立版本、第三方声明内容和既有材料缺口基线不变；库存只同步根 manifest 的输入摘要。
- 发行提交包含 `e0f86749` 的会话执行、权限切换、记忆与输入预测改动。创建全新附注 tag `v3.19.5`，只将该 tag 推送到 `code` remote 对应的 `lemonllhon/Code`；不移动已有 tag。
- 沿用现有 tag 发行工作流。tag 必须与根版本一致，提交中的全部发行输入必须通过完整性校验；推送成功与六平台构建、公开 Release 完成分别验收。
- 本轮元数据变更验收版本契约、暂存快照与实际提交的发行输入、远端 tag 解引用后的提交 SHA。源码回归证据沿用本次源码提交已执行的 typecheck、Lint、架构检查、权限与发送回归及执行流水线回归。

### v3.19.4 内存修复发行（2026-10-17）

- 根 `package.json` 是桌面版本唯一所有者，本轮从 `3.19.3` 更新为 `3.19.4`；依赖、锁文件、第三方声明内容与既有材料缺口基线不变。库存只同步该版本元数据导致的根 manifest 输入摘要。
- 将包含远端 Agent / Node REPL 按需启动、内存预算、Worker 回收与 SSH 空闲工作区回收的本地 `L-GO` 推送到 `lemonllhon/Code` 的同名分支。创建全新 `v3.19.4`，不移动或覆盖 `v3.19.3`。
- 沿用现有 tag 工作流和配置的发行仓库；六平台桌面产物与四平台远端 manifest/组件全部通过汇总校验后才公开。发布 tag 必须对应本轮源码提交，禁止把上一版本安装包重命名后上传。
- 发布说明记录本轮内存修复及 1 GiB、禁用 swap、2 核受限回归结果，详细证据见 `remote-runtime-memory-regression.md`。不得将普通 JS 回归描述为真实浏览器/桌面设备回归。
- 验收分支与 tag 的远端 SHA、Actions 源码 SHA、全部构建结果、公开 Release 的非空产物、更新清单版本和固定版本远端下载入口。已有不相关本地文档不加入发行提交。

### v3.18.9 平台可选依赖校验修复（2026-10-15）

- Actions `38721114142` 的 Linux x64 发行契约因未安装
  `@napi-rs/canvas-linux-arm64-musl@0.1.100` 失败。根 workspace 配置支持 glibc，
  安装器可以跳过 musl 可选包；不能把锁文件中的全部可选边都解释为本机必装包。
- `pnpm-workspace.yaml` 是支持平台集合的唯一配置所有者；`pnpm-lock.yaml` 的精确版本
  `packages` 元数据拥有包的 `os`、`cpu`、`libc` 条件。`third-party-npm.mjs` 统一解释两者，
  同时用于锁文件/安装图对账和实际目录完整性检查；不增加按 canvas 包名维护的豁免清单。
- `pnpm ls` 会把部分可选边折叠进 `dependencies`；可选边类型以锁文件的 `snapshots`
  和 workspace `importers` 为准，不能仅依赖展示图的字段名。相同精确版本的 peer 实例
  仅在全部实例均声明该别名为可选时才合并为可选边。
- 仅当依赖经可选边到达，且锁文件平台条件明确排除配置支持的全部平台时，才允许未安装。
  被排除可选子树的普通子依赖也可缺席；同一精确版本若另有受支持或必需路径，则仍须安装。
  `current` 展开为执行主机的 OS/CPU/libc；未设置的平台维度使用当前主机，条件支持正向及
  `!` 否定列表，匹配规则对齐仓库固定的 pnpm 10.34.6（否定命中任一支持目标即排除，
  主机 libc 未知时不凭 libc 排除）。元数据或平台条件缺失不能成为跳过依据。
- 必需依赖、配置支持的可选依赖、未知条件的可选依赖缺失仍失败；版本过期或额外生产包
  仍失败。已经安装的跨平台包仍参与声明与许可标识检查，保持跨发行平台的保守并集。
  NOTICE 哈希、输入新鲜度、既有 20 项材料缺口和发布基线均保持原有校验。
- 改动只涉及 unmanaged 根构建脚本，无运行时状态/协议变化。接口沿用
  `readWorkspaceProductionGraph`、`assertProductionGraphs` 与 `missingProductionPackages`；
  只读平台策略和图，实际安装集合仍由既有异步目录扫描产生，无新增写入路径。
- 用户明确要求重新打包同名 `v3.18.9`：版本保持 `3.18.9`，修复提交验证后以远端旧 tag
  对象为 lease 更新该 tag，触发全新六平台构建，不复用旧提交的成功产物。仅本次授权例外
  允许移动 tag；已有 tag/Release 若出现并发变化则停止覆盖并重新核查。发布仍由工作流
  全部构建成功后的唯一汇总 job 完成。

```mermaid
flowchart LR
  W[workspace 支持平台] --> P[third-party-npm 唯一平台判定]
  L[锁文件精确版本与平台条件] --> P
  P --> G[锁文件图与安装图对账]
  G --> S[扫描实际目录并核对必装集合]
  S --> C[许可标识与既有 NOTICE 校验]
  C --> T[修复提交与同名 tag 更新]
  T --> B[新提交全平台构建]
  B --> R[汇总验证后发布]
```

验收：glibc 主机允许 musl 可选包及其独占子树缺席；显式增加 musl 支持后缺席失败；
跨架构支持仍要求对应包存在；OS/CPU 否定条件、current、多个路径与同版本必需引用
均正确处理。通用可选包、受支持 native 包和必需包缺失、安装图旧版本仍失败。
新回归纳入 `pnpm test:release`，执行完整发行测试、根 typecheck/Lint、格式和架构检查；
远端以新 Actions 的源码 SHA、六平台产物及 Release 状态验收真实打包结果。

本轮本地验证（2026-10-15，Windows，Node 24.21.0 / pnpm 10.34.6）：

- 新增 10 项回归并纳入既有发行入口。先以反例复现 musl 包误报，再以真实 pnpm 展示图
  的折叠结构验证；主机平台、workspace importer、peer 实例和必装/未知依赖反例通过。
  使用真实 UI 生产图的 1,044 个精确版本模拟 Linux glibc，仅两个 canvas musl 包允许缺席。
- `pnpm test:release`：136 项，135 通过、0 失败、1 项已有 Chromium 实机 helper 用例
  按条件跳过；旧 `--strict` 真实普通检查成功。平台匹配细节最后对照固定 pnpm 源码，
  补充否定集合和未知 libc 场景后，10 项定向回归再次全部通过。
- 根 `pnpm typecheck`、`pnpm lint`、改动脚本显式 Lint、四个文本文件格式与
  `git diff --check` 通过；架构 baseline/new/violations 均为 0。根 scripts/workflow
  是 unmanaged 构建工具，已读取 CLI 消费方的 legacy 上下文，无新增跨模块依赖或状态所有者。
- HEAD 原有 3,003 项发行输入验证通过，NOTICE、inventory、发布基线、依赖和锁文件无改动。
  完整测试日志保存在 `.artifacts/canvas-platform-release-20261015/release-tests.log`。
  Windows 本地检查不替代六平台原生打包；同名 tag 更新后的新 Actions 与最终 Release
  结果由本次发布操作另行确认，不沿用旧 run 的成功产物。

### 发布 Git 输入完整性与公共前置校验（2026-10-15）

- 本轮基线为 `210dd210`，复核 Actions `38702954472` 的七个失败任务：同一份 Magpie
  签到协议许可快照被维护者的全局 `*.txt` 忽略，本机存在但不在提交中。补入原始字节，
  不删减库存引用，也不放宽既有哈希、新鲜度、材料基线或其他质量检查。
- Lemon 是 zcode-full 自研和其改编部分的权利人。本次独立实现的发布检查器、测试和工作流编排
  按 zcode-full / Lemon 标记，适用项目根 LICENSE；Magpie、plugins 与其他上游实际来源、
  许可和改编声明按真实来源保留，不将上游实现重标为自研。
- `scripts/verify-release-inputs.mjs` 是发布 Git 快照准入的唯一入口，只有 Node 内置模块与 Git
  依赖。默认 `--source=index` 校验待提交暂存快照；`--source=HEAD` 校验实际提交。
  只读 Git 对象，不添加文件、不自动暂存/提交、不生成声明，不回退读取本机缺失输入。
- 被校验快照拥有 NOTICE、inventory、发布缺口基线和其 inputs 的内容。使用 NUL 分隔的
  Git 路径列表和对象 ID 批量读取固定快照，支持空格、中文等路径；冲突、缺失、符号链接、
  非普通文件、非法路径/摘要/库存结构及任一哈希或基线差异均中止，并明确路径和快照来源。
  工作区有同名文件、已暂存未提交文件、Git LFS 指针均不能补足提交内缺失的真实内容。
- 快照检查复用 `readReleaseVerifiedNotices` 的原有校验逻辑，通过可注入只读 reader 提供
  Git 字节；工作区调用保持兼容。原声明按字节校验，普通文本输入沿用 CRLF→LF 规范化。
  完整性还覆盖项目 LICENSE、Git 忽略/属性、工作流与校验入口，防止缺失控制文件。
- `.gitignore` 明确允许登记第三方源材料目录中的原始材料，覆盖用户全局 `*.txt` 等规则；
  不放开 node_modules、缓存、运行时下载或构建产物。补充真实 Git 仓库/全局忽略夹具验收。
- 本地 `verify:release-inputs` 默认供提交前使用；`verify:pre-push` 必须显式检查 HEAD，
  因为推送对象是提交，不能让更新后的暂存区掩盖 HEAD 漏文件。
- Actions 的公共 `verify-inputs` job 在 checkout、固定 Node 就绪后，先验证 tag/version，
  再校验 HEAD 完整性与声明。无 pnpm 安装、pnpm cache 或运行时构建依赖。
  原生插件、remote-assets、六平台构建和发布全部直接或传递依赖它，失败就不调度昂贵步骤；
  禁止通过 `always()` / `continue-on-error` 绕过失败。原有构建时与最终发布校验继续保留。
- 安装依赖后仍恢复已提交 lockfile 再执行发行源码检查；所有目标使用同一提交。
  工作流编排和根 scripts 属于现有 unmanaged 构建工具，不引入运行时业务状态或跨域写入。

```mermaid
sequenceDiagram
  participant Lemon as Lemon / 本地维护者
  participant Index as Git 暂存快照
  participant Commit as Git 提交快照
  participant Gate as 公共 verify-inputs
  participant Build as 原生插件 / 远端 / 六平台
  participant Release as 发布汇总
  Lemon->>Index: 明确暂存本次源码和材料
  Lemon->>Index: verify:release-inputs（只读固定对象）
  Index-->>Lemon: 全部引用存在且摘要/基线一致
  Lemon->>Commit: 创建提交
  Lemon->>Commit: verify:pre-push --source=HEAD
  Commit->>Gate: tag checkout → 固定 Node → version → HEAD 输入校验
  Gate-->>Build: 仅成功时准入
  Build->>Build: 保留源码检查、声明校验及目标 staging
  Build-->>Release: 完整产物集合
  Release->>Release: 最终校验成功后才上传和发布
```

验收：被全局忽略但存在于本机的输入仍失败；补入暂存区后 index 成功、HEAD 仍失败，
提交后 HEAD 成功；哈希变化、基线漂移、坏库存、越界路径、冲突、符号链接及缺失声明都失败；
20 项已登记材料缺口继续允许。验证 CRLF、空格/中文路径、只读不改 index/工作区、真实 Git
干净 checkout 与无 node_modules 的预检。工作流夹具必须验证依赖 DAG 和预检失败传播，
防止只验证有步骤而漏掉昂贵 job 未等待它的情况。执行相关回归、完整 release、根 typecheck、
Lint、架构及格式检查。真实六平台安装包和远程发布结果单独记录，不以夹具通过代替。

本轮实施与验证（2026-10-15，Windows，Node 24.21.0 / pnpm 10.34.6）：

- 已补入缺失的 1,063 字节原始快照，SHA-256 与文件名、库存和已跟踪的 Magpie 许可一致。
  更新 package 脚本后通过原生成器刷新库存输入摘要；仍保留 20 项已接受材料缺口，
  未修改其理由/发布基线，也未重写上游署名或原文。
- 新增 11 项 Git/CLI 回归，覆盖全局忽略、本机文件掩盖缺失、index/HEAD 分歧、暂存删除、
  工作区污染、超过 1 MiB 的中文/空格路径与 CRLF、坏 JSON/schema/路径/摘要、缺失控制文件、
  冲突、符号链接、submodule、LFS 指针和无依赖真实 CLI。公共工作流测试补充依赖图和失败
  绕过反例；保留既有构建时检查、最终发布检查、平台/版本/产物对账与源码质量门禁。
- `pnpm test:release`：126 项，125 通过、0 失败、1 项按平台条件跳过。跳过项为已有的
  Chromium 页面 helper 实机用例；本轮无产品界面改动。旧 `--strict` 兼容调用实际完成
  普通检查并允许登记缺口（约 139 秒），没有跳过慢扫描或把它记作许可完整。
- 根 `pnpm typecheck`、`pnpm lint`、改动脚本显式 Lint、11 个改动文本文件格式检查和
  `git diff --check` 通过；架构检查 baseline/new/violations 均为 0。根 scripts 与 workflow
  仍属 unmanaged 构建工具，未新增运行时状态、同步 owner 或跨模块依赖。
- 真实暂存快照与实际提交 HEAD 均验证 3,003 项库存输入成功；`pnpm verify:pre-push`
  实际执行 HEAD 校验、Lint 和架构检查并成功。该命令没有自动安装或冒充 Git hook。
- 从提交创建 `core.autocrlf=true` 的真实干净克隆，未安装 node_modules，tag/version、HEAD
  和 index 检查均成功，校验后 Git 状态仍干净；没有借用本机被忽略文件。
  日志位于 `.artifacts/release-git-inputs-20261015/`，临时克隆保留作本地验证证据。
- 未推送提交、移动既有 tag、触发远程 Actions 或重建六平台安装包。现有 `v3.18.9` 仍指向
  失败的旧提交；需要以包含修复的新提交按版本/tag 契约重新发布，不能靠重跑旧 tag 获得补丁。

### macOS 局域网访问声明（2026-10-14）

- 正式与 Preview 的 Mac 安装包必须在主应用 `Info.plist` 中声明非空的
  `NSLocalNetworkUsageDescription`，说明用户主动发起的 SSH 等局域网连接用途。
  配置唯一所有者为 `electron-builder.config.js` 的 `mac.extendInfo`；本地与 tag 构建复用它。
- `afterPack` 在签名前异步读取实际主应用 plist，缺字段、空字符串、类型错误或读取失败
  均中止打包。只读取产物，不在校验阶段修改 plist 或签名；Windows/Linux 跳过该校验。
- macOS 是授权状态的唯一所有者。窗口 Host 仍通过主应用创建的 utility process 发起连接，
  不创建第二套权限状态、额外 SSH Host、自动授权或启动时探测。用户允许后主动重试连接。
- 默认使用重新封印后的 ad-hoc 签名，并保留显式证书签名开关；用途说明在签名前生成，不能要求用户修改已签名 plist。
  自签身份的系统权限追踪也需真机验证，本次不以增加用途说明宣称消除了签名身份问题。
- SSH 直连不使用 Bonjour 发现，本次不增加 `NSBonjourServices` 或组播 entitlement。
  没有出现在权限列表、缺少用途说明或终端可连接，都不能单独证明握手失败的原因。

```mermaid
sequenceDiagram
  participant Build as 本地 / tag 构建
  participant Bundle as electron-builder
  participant Main as 桌面主应用
  participant Host as 窗口 Host
  participant OS as macOS 权限 owner
  Build->>Bundle: 同一份 mac.extendInfo
  Bundle->>Bundle: 生成主应用 plist → afterPack 只读校验 → 签名
  Main->>Host: 用户主动连接 SSH
  Host->>OS: 局域网连接（由主应用负责）
  OS-->>Host: 系统授权决定
```

验收：实际打包配置含用途说明；模拟产物缺失、空值、错误类型或解析失败时拒绝打包；
合法 plist 校验保持原字节；非 Mac 不调用原生 plist 工具。回归纳入现有 `test:release`。
Windows 上的夹具不替代 macOS 15+ 真机的首次允许、拒绝后允许及 SSH 连接复测；
声明仅补齐已确认的打包缺陷，不承诺自动出现提示或解决尚未确认原因的握手断开。

验证依据：[Apple 局域网权限说明](https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy)。
2026-10-29 起，正式/Preview 的启动器 UUID、签名 Identifier、签名顺序及新增产物门禁以
[`macos-packaged-identity.md`](macos-packaged-identity.md) 为准；用途说明校验继续只读，
UUID 准备和重新 ad-hoc 封印由其后的独立打包阶段执行。
本轮在 Windows / Node 24.21.0 上运行：元数据回归 6/6 通过，根 typecheck、Lint、changed
架构检查通过（baseline/new 为 0）。完整 `test:release` 为 94 通过、1 跳过、1 失败；失败为
工作区已有 `package.json` 脚本变更使 NOTICE 输入摘要过期，本次未改写其声明。原生 plutil、
Mac 安装包、自签后的系统授权提示及真实 SSH 未在本机验证。

### 远程运行资源（2026-10-13）

安装版默认复用现有固定版本更新下载服务获取远程运行资源；独立 remote-assets job
复用显式准备命令并生成 GitHub Release 的平铺 manifest / 组件。release 同时等待桌面
矩阵和远端资源，验证完整性后才能上传和公开。桌面 bundle 本身继续只准备本机目标。
接口、所有权、兼容边界和验收见 `remote-runtime-release-assets.md`。

### 内置 Agent 自动同步（2026-10-11）

- OAuth worker 的间接依赖也属于生成输入。共享协议/schema 更新后，必须通过
  `node scripts/build-auth-plugin-worker.mjs` 重生成并提交 `worker-source.ts`，再执行
  `node scripts/licenses.mjs notices` 更新声明与库存；不能只更新协议源码或手写生成代码。
  2026-10-29 的回归失败已确认来自共享协议新增 `cacheCoverage`/`unreportedRequests` 后，
  内嵌 worker 仍保留旧快照；连续两次生成结果一致，不属于随机生成或换行符差异。
  生成器仍是唯一写入 owner，vendor pin、上游原字节、许可内容与账号运行时边界保持现有契约。
- 验收同时要求提交产物与当前真实依赖生成结果一致、三方库存输入新鲜，并执行完整
  `pnpm test:release`。已有同步测试必须继续做全产物比对，不能更新期望摘要、放宽断言或
  跳过 worker 用例来让发布回归通过。
- 2026-10-29 验证：固定 Node 24.21.0，生成结果连续两次一致；重生成 worker 后同步回归
  7/7 通过，原始 vendor 文件和 pin 未变，NOTICE 正文未变，库存中的 worker 摘要已更新。
  完整 `pnpm test:release` 为 193 通过、2 项按平台跳过、0 失败（195 项）；根 typecheck、
  Lint 与 changed 架构检查通过，新增架构违规为 0。Mac 原生签名/真实 SSH 仍需 Mac 验收。
- 本地 `bundle:desktop`、桌面 `build`、开发 Agent 构建与 tag Actions 共用
  `scripts/build-desktop-agent-cli.mjs` 作为 Agent 构建输入和编译的唯一入口。
  “同步”指使用当前检出的源码重新生成产物，不自动拉取上游或修改供应商源码 pin。
- 编译前先从已固定且校验摘要的源码生成 OAuth worker。本地随后自动生成 NOTICE；
  tag Actions 设置 `LCODE_VERIFY_RELEASE_INPUTS=1`，只校验已提交的 NOTICE 与材料债务基线，
  不以重生成掩盖 tag 的声明过期。公共 HEAD 预检先于全部构建，六个平台仍执行构建时门禁。
- 普通、Turbo 与 bootstrap 分支都必须执行构建命令；禁止仅凭 `lcode.cjs` 或插件
  runtime 文件存在就复用。Turbo 可以使用其输入哈希缓存，但 CLI/桌面 Agent 缓存必须包含
  全部 provider-node 源码（含 OAuth worker）及嵌入的 NOTICE，不能沿用只登记单个配置源码
  的输入集合。编译成功后才同步目标目录，
  打包调用使用 `--no-stage`，由打包 staging owner 只同步指定目标，避免先清空宿主目录。
  官方可执行插件的 runtime 也由该入口统一重建和校验，打包脚本只检查目标资产并复制，
  不另行维护普通/bootstrap 的 runtime 编译分支。
- `--skip-prepare` / `--skip-build` 是用户显式选择的产物复用模式，不承诺更新 Agent。
  默认本地打包及 tag 矩阵不使用这些选项。任一输入生成、校验或编译失败都中止后续打包。
- NOTICE 生成器异步写入同目录的唯一临时文件，再替换正式文件，禁止截断写现有文件。
  两份新文件均写完才提交；inventory 提交失败时恢复旧 NOTICE。替换失败仅在 Windows
  文件占用相关错误下有界重试，权限/磁盘等永久错误最终原样失败；不删除正式文件绕过锁。
  两文件无法实现跨文件原子提交，读者仍以 inventory 中的摘要校验；不一致不得发布。
  成功与失败均清理本次临时文件；若回滚本身也失败，保留旧 NOTICE 备份并在错误中标明路径。
  生成期间不支持并发写入同一仓库。当前日志确认截断写失败，具体占用进程尚未确认。
- Windows 的 pnpm 许可查询使用现有安全命令启动器，通过显式 cmd 参数启动 batch shim，
  不再使用 `execFile(..., {shell:true})` 拼接参数，消除 DEP0190 并保留真实依赖图查询。

```mermaid
sequenceDiagram
  participant Entry as 本地打包 / tag Actions
  participant Build as Agent 构建入口
  participant Inputs as worker / NOTICE 输入
  participant Stage as 目标 staging owner
  Entry->>Build: 当前源码、目标平台、发行校验模式
  Build->>Inputs: 校验 pin 并生成 OAuth worker
  alt 本地
    Inputs->>Inputs: 临时文件生成并替换 NOTICE + inventory
  else tag Actions
    Inputs->>Inputs: 校验已提交声明及材料债务基线
  end
  Inputs-->>Build: 输入就绪（失败即停止）
  Build->>Build: 构建依赖、Agent 及官方插件运行时
  Build-->>Entry: 编译完成
  Entry->>Stage: 同步本次目标产物
  Stage-->>Entry: 允许继续桌面打包
```

验收：模拟 Windows 截断写失败时临时替换仍成功；临时写入或 inventory 替换失败
不破坏原声明；瞬时占用重试有界；Windows 命令参数保持原值且无 DEP0190；有旧 Agent
时 bootstrap 仍编译；本地/发行分别生成/校验声明，失败不编译或 staging；Actions 六目标
复用该入口并显式启用发行输入校验。脚本回归、根 typecheck/Lint 与架构检查必须执行；
原生打包和真实 tag 发布由用户后续构建验证。

Linux x64 的发行前源码门禁同时执行 `pnpm test:remote-providers`，验证 [远端供应商调用桥](./remote-provider-account-relay.md) 的能力协商、双向 RPC、账号目录和真实模型请求路径；Desktop 与远端 Server 资源从同一 tag 构建。

本轮验证（2026-10-11，Windows，Node 24.21.0）：

- 实际执行 OAuth worker 生成（500918 bytes）与 `node scripts/licenses.mjs notices`，
  生成 1242 个 npm 精确版本、14 组复制组件、18 个原生归档的声明；写入成功且无 DEP0190。
  `readReleaseVerifiedNotices` 通过，既有 20 项材料债务与基线一致，未声称严格材料完整。
- `pnpm test:release`：65 项，64 通过，1 项按平台跳过；新增文件写入、三种 Agent 构建模式、
  OAuth/NOTICE 缓存输入和 Windows 参数传递回归纳入此入口。
- 补充 staging / dev phases / Lemon / 脚本回归 50 项通过；Computer Use 用
  `node --import tsx --test scripts/computer-use-plugin-builtin.test.mjs` 执行，16 项通过。
  直接 Node 运行该 TS 依赖测试的首次尝试因 `.js` 导入解析失败，使用正确 loader 后通过。
- 根 `pnpm typecheck`、`pnpm lint` 通过；CLI `typecheck --only`（16 个缓存任务）与
  `lint`（14 个缓存任务）通过；changed 架构检查 baseline/new 均为 0，改动文件格式检查通过。
- 变更边界为构建脚本、desktop 的 staging 编排、lcode-cli 的 Turbo 输入和 Actions，
  均为当前策略中的非 managed 范围；不改变运行时会话状态、协议或持久化所有者。
  只实际生成 worker 和 NOTICE，Agent 编译命令顺序与失败传播用注入执行器验证，
  六目标 staging 使用夹具验证；未构建应用/Agent 安装包，也未触发 tag 或远程 Actions。

### 发布目标仓库（2026-10-11）

Windows 工作树开发补充（2026-10-12）：`third-party/mise/LICENSE.txt` 与其他上游许可一样使用 Git `-text -whitespace`，保证 autocrlf checkout 后仍能通过已批准 SHA-256。许可验证仍按原字节执行，真实内容变动继续拒绝。native pnpm 通过真实可执行文件启动，JS pnpm 通过启动器固定 Node；桌面两阶段不绕过托管上下文选择全局 `.cmd`。实际 Git checkout 和 Windows 参数回归覆盖这些边界。

- Release 默认发布在构建所在的仓库：未配置发布目标时沿用原行为（`github.token` 与
  `--verify-tag`），不依赖任何额外配置。
- 同时配置仓库变量 `vars.RELEASE_TARGET_REPO`（格式 `owner/repo`）与仓库密钥
  `secrets.RELEASE_TOKEN`（对目标仓库具备 `contents: write` 的 PAT）后，release job
  跨仓库发布：草稿创建、安装包上传与 `--draft=false` 转正都作用于目标仓库，
  `GH_TOKEN` 使用 `RELEASE_TOKEN`。二者缺一即回退本仓库发布，不存在半跨仓库状态。
- 目标仓库不存在同名 tag 时，`gh release create` 按目标仓库默认分支 HEAD 创建该
  tag，因此 Release 页面的 Source code 归档内容 = 目标仓库该提交，与构建仓库源码
  无关；同名 tag 已存在时直接复用。同一 tag 名重复发布会走 `gh release edit` 分支
  并以 `--clobber` 覆盖同名资产。
- 验收：`pnpm test:release` 断言发布步骤读取这两个配置、二者同时存在才切换目标
  仓库、本仓库路径保留 `--verify-tag`、publish 步骤按条件带 `-R`。

1. 桌面发行版本只有根目录 `package.json` 的 `version` 一个所有者。首次发布为
   `3.14.3`；CLI 子项目的独立版本不随桌面版本改写。正式 tag 使用 `v<version>`。
2. 仅推送 `v*` tag 时构建六种本机目标：macOS/Windows/Linux 的 x64 与 arm64。
   本地 `bundle:desktop -- --os <os> --arch <arch>` 只准备指定目标安装包所需资源；
   推送 `main` 不触发六平台桌面构建。tag 的构建必须先验证 tag 和
   `package.json` 版本完全一致，禁止把旧源码打成新版本。Windows arm64 固定使用
   `windows-11-vs2026-arm`，不依赖 `windows-11-arm` 在迁移窗口内漂移到不同 Visual Studio
   镜像。
3. 发行矩阵复用 `pnpm bundle:desktop -- --os <os> --arch <arch>`。所有 job 使用
   `mise.toml` 指定的 Node/pnpm 版本。workflow 内由 JavaScript 实现的 GitHub Actions 必须
   使用声明 `node24` runtime 的主版本：`actions/checkout@v7`、`actions/setup-node@v7`、
   `actions/upload-artifact@v7`、`actions/download-artifact@v8` 与 `pnpm/action-setup@v6`；
   不得依赖 runner 将 Node 20 action 强制提升到 Node 24 的兼容模式。Linux x64 必须在依赖
   安装前用无第三方依赖的校验
   针对 checkout 中已提交的 `pnpm-lock.yaml` 与许可清单执行 NOTICE 基线验证；随后才以
   `pnpm install --frozen-lockfile` 安装依赖。平台安装器若临时改写工作区 lockfile，workflow
   必须先打印该 diff，再把这个单一输入恢复为已验证的 `HEAD` 内容，最后运行完整
   `pnpm test:release`。临时改写不得改变“提交输入是否新鲜”的结论，也不得靠重生成 NOTICE
   掩盖。构建保持 production 产品身份，默认只准备各 job 目标安装包的 mise、agent 和
   原生搜索资源；`prepare:remote-assets` 保留独立显式命令，`bootstrap:with-remote` 在
   初始化本地桌面 runtime 后显式调用它。发行矩阵明确设置 `LCODE_BUNDLE_REMOTE_ASSETS=0`，
   不重复调用它；本地 bundle 默认使用相同下载模式，只有显式设置 1 时按
   `local-build-remote-assets.md` 调用同一准备入口，以支持未发布 tag 的 SSH 连接。
   electron-builder 在 dist 生成的更新清单（Windows `latest.yml`、macOS `latest-mac.yml`、
   Linux `latest-linux.yml`，内含安装包 sha512）是应用内更新服务的首选元数据来源：
   staging 脚本保留其 release notes 等扩展字段，但必须针对 staging 时的最终安装包重新
   计算 size 与 SHA-512，再按 `latest-<os>-<arch>.yml` 收集并上传到 Release；由此兼容
   在 staging 前完成且会改变归档字节的仓库外内签，源清单缺失或目标文件集合不匹配即失败。
   已知上游例外（2026-09-29 v3.16.2 CI 实证）：electron-builder 只为 Linux x64 生成
   `latest-linux.yml`。Linux arm64 staging 必须从本 job 已精确校验的四个安装包重新读取
   文件大小并计算 SHA-512（base64），生成等价的 `latest-linux-arm64.yml`；不得复制 x64
   清单、引用另一架构或让 Worker 以 404 退回手动更新。若后续 electron-builder 原生生成
   arm64 清单，则直接采用上游清单，不重复维护第二份内容。
4. 每个构建只上传目标架构、目标版本的安装包与对应更新清单；缺任何目标文件立即失败。
   仅当六个目标全部成功时才进入 GitHub Release job。Release job 必须先验证
   自己的运行环境：它是与平台构建隔离的独立 job，不得假定继承 `build` 的
   `node_modules`。凡发布校验脚本直接导入工作区依赖（例如 `yaml`），必须先安装仓库锁定
   的 pnpm，再使用 committed `pnpm-lock.yaml` 执行
   `pnpm install --frozen-lockfile --ignore-scripts`；安装失败时不得进入产物校验、上传或公开
   Release。依赖就绪后再验证
   `THIRD-PARTY-NOTICES.md` 与 inventory 输入新鲜度，再要求当前 `reviewRequired`
   与 `third-party/release-review-baseline.json` 中显式登记的已知未解决项逐项一致；
   新增、删除、重复、理由变化或基线损坏都立即失败。该基线只是自动发布接受的
   已知材料债务，不代表许可材料完整，也不得被描述为合规证明。
   Linux 文件名由 electron-builder 各安装格式的原生架构命名决定：x64 的
   AppImage/RPM 为 `x86_64`、deb 为 `amd64`、pacman 为 `x64`；arm64 的
   AppImage/deb 为 `arm64`、RPM/pacman 为 `aarch64`。收集脚本按格式精确匹配
   `LCode-<version>-linux-<native-arch>.<extension>`，不得将错误架构或旧版本
   的文件视为目标产物；其他平台保持现有 `<arch>` 命名。
5. Actions 的发行上传权限只给 Release job；构建 job 仅可读。发布使用 tag 自带的
   `GITHUB_TOKEN`，不借用开发者本地凭据。tag 推送由维护者在版本文件、许可证清单
   和验证提交后执行，不由 `GITHUB_TOKEN` 在工作流内自推 tag。GitHub Release 的说明
   以 tag 指向提交的完整 commit message 为唯一内容来源，并在其后追加平台签名状态提示；
   同一 tag 重跑时也必须覆盖旧说明，不能继续使用固定模板取代本次提交内容。
6. 发布与更新清单门禁不得依赖 Apple/Windows 签名凭据；未配置凭据时六个平台仍须完成
   安装包、六份清单和 Release 构建。无 Apple 签名和公证凭据时，macOS 构建必须标明
   仅 ad-hoc 签名、未经 Apple 发行签名或公证，不得宣称 Gatekeeper 可直接通过；维护者可在仓库外以内签方式处理最终产物，
   但任何会改变归档字节的签名或重打包都必须在公开前重新生成对应清单校验和，禁止发布
   与最终下载物不一致的 manifest。运行时不关闭 macOS/Windows 的系统签名校验。
   应用内自动更新源为 cfworker-remote（`https://code.lemon.vin`）提供的
   更新清单服务：Worker 按 stable/preview 通道代理 GitHub Release 上的
   `latest-<os>-<arch>.yml`（改写文件 URL 指向自身下载代理），安装包经 302 回
   GitHub Release 资产；GitHub Release 仍是安装包与清单的唯一来源，Worker 无状态
   不落存储，不修改清单里的版本与校验和。
   六个原生构建目标各自拥有且只上传一份 `latest-<os>-<arch>.yml`；每份清单必须列出
   该目标所有受支持安装格式及最终 size/SHA-512，不能从另一架构复制，也不能依赖客户端
   猜测文件名。三平台运行时采用同一 `VerifiedUpdateArtifact` 准入标准：Windows 只接受 EXE，
   macOS 只接受 DMG，Linux 只接受当前安装类型对应的 AppImage/DEB/RPM/Pacman 包；候选文件
   必须来自本次同架构清单，且必须同时具有正整数 size 与合法 SHA-512。缺包、错格式、缺失或
   非法摘要/大小、下载大小或摘要不匹配都必须 fail-closed，并由 Main 的同一状态机保留取消、
   失败反馈和可重试入口，禁止回退到猜测 URL、另一格式或未校验下载。
   Windows 与 Linux 在统一准入后继续由 electron-updater 对同一文件重复执行摘要校验并按当前
   安装格式接管；客户端统一下载最新完整包并禁用差分，不依赖历史 Release/blockmap，
   跨版本检查和缓存规则见 `desktop-direct-update.md`。macOS 不把 Squirrel.Mac 的签名 staging 当作未签名更新前置条件，而是经
   cfworker-remote 下载已准入 DMG，按同一 size/SHA-512 标准校验后，先完成退出准备并结束旧
   Main 进程，再由独立系统进程打开安装镜像。不能先打开 DMG 再调用 `app.quit()`：用户可在
   旧进程仍持有 ASAR 索引时替换应用包，导致旧索引读取新包字节，把 WASM 数据当作首页显示。
   默认未签名 Windows 通道不得在 `app-update.yml` 声明 `publisherName`，否则 electron-updater
   会把 Authenticode 发布者校验变成安装前置条件；以后若增加签名专用通道，必须单独声明并测试。
   三平台均不得因未配置签名而关闭更新，也不得关闭 SmartScreen、Gatekeeper 或 Linux 包管理器
   的系统安全策略。macOS 未签名更新是“打开 DMG + 用户拖动安装”，不是静默替换应用。
7. Electron runtime 下载若在解包阶段精确表现为 `ENOENT` 且缺少
   `LICENSE.electron.txt`，视为下载/解包损坏而非源码错误：打包脚本最多在既有重试预算内
   切换一次官方 Electron runtime mirror 后重试。其它 afterExtract/NOTICE 错误不得重试，
   避免用镜像切换掩盖真实许可文件回归。

## v3.17.9 第三方许可清单输入刷新

- 根版本递增为 `3.17.9`，正式 tag 为 `v3.17.9`；CLI 和 Worker 服务包沿用各自版本所有者。
- 修复 `v3.17.6`、`v3.17.7`、`v3.17.8` 三次桌面发布的 linux-x64 失败：这些 tag 改动了
  `third-party/inventory.json` 追踪的输入（含 `patches/border-beam@1.4.1.patch` 与 UI 组件），
  但清单仍停在 `v3.17.5`，`Verify committed release notice baseline` 因
  `Third-party input changed` 立即失败，导致六平台产物无法进入 Release job。
- 用 `node scripts/licenses.mjs notices` 重新生成 `THIRD-PARTY-NOTICES.md` 与清单输入哈希；
  只更新内容哈希与新增补丁声明，`reviewRequired`、`copiedComponents`、`nativeArchives`
  与 `third-party/release-review-baseline.json` 均未变化。许可材料债务仍是原有显式登记项，
  本次不新增也不减少。
- 发布门禁已在本地全部执行：`test:release`、`test:dependency-security`、`architecture:check`、
  根 `typecheck` 与 `lint` 通过。
- 前次 `v3.17.8` 的 mac-x64 失败为 `upload-artifact` 的瞬时 `ENOTFOUND`，与源码无关；
  本 tag 重跑六平台矩阵时一并验证。

## v3.17.8 归档瞬时文件锁重试发布准备

- 根版本递增为 `3.17.8`，正式 tag 为 `v3.17.8`；CLI 和 Worker 服务包沿用各自版本所有者。
- 发布保留快照的归档复用确认删除同一套瞬时文件锁重试：`EBUSY` / `ENOTEMPTY` / `EPERM`
  在同一次确认内按有界退避继续原 `archiveOperation` journal，重入只核对已保存快照，
  绝不用部分删除后的残缺树重新快照。规范见 `worktree-discard.md`。
- 同步修正工作树生命周期回归中两处过期预期（每次重入重新收集完整会话范围），
  与 `worktree-discard.md` 既有契约一致。

## v3.17.7 Metis 能力落地与视频检查发布准备

- 根版本递增为 `3.17.7`，正式 tag 为 `v3.17.7`；CLI 和 Worker 服务包沿用各自版本所有者。
- 发布本轮 Metis 能力吸收：目标证据与可选严格完成、上下文胶囊与分支结果回带、
  工作区记忆效果观测与排序实验、编程任务质量评测，以及 `VideoInspect` 视频精细检查。
  验收范围见 `goal-evidence-verification.md`、`session-branch-handoff.md`、
  `workspace-memory-effect-observation.md`、`agent-task-quality-benchmarks.md`、
  `video-inspection.md`，复查记录见 `metis-capability-adoption-audit-2026-10-11.md`。
- 默认策略保持兼容：严格验收、记忆观察与排序实验均需显式开启，未开启时沿用既有
  `legacy` 验收与 BM25 排序；原 `Read` 视频输入不变。
- 主仓库开发分支和不可变 tag 推送后触发桌面矩阵，六个目标各自上传本架构清单。

## v3.17.6 主题与组件发布准备

- 根版本递增为 `3.17.6`，正式 tag 为 `v3.17.6`；CLI 和 Worker 服务包沿用各自版本所有者。
- 用户先自行构建验收；再次明确要求发布后，才提交、推送、创建 tag 和更新 Worker。当前仅保留本地准备，不执行发布动作。
- 发布本轮七色全局主题、欢迎文案/Logo 和共享组件品控修复，验收范围见
  `frontend-component-quality.md` 与 `ui-theme-modes.md`。保留工作区其它未提交改动。
- 移动 Web 从本轮已提交的干净源码构建，使用固定 Node/pnpm、`LCODE_ENV=production`
  与源提交 `LCODE_COMMIT` 执行 `pnpm build:mobile-web`；重建全部 Worker public，移除旧哈希资源且不托管 sourcemap。
- 更新发行输入 NOTICE 清单并验证现有 release-review baseline；主仓库开发分支和不可变 tag 推送后触发桌面矩阵，独立 Worker `main` 推送触发 Workers Builds。Worker 的服务协议与配置沿用既有契约，线上 index/入口资源用于确认静态页面已更新。

## v3.17.1 构建回归修复

- 根 `pnpm-workspace.yaml` 与根 lockfile 是集成仓库依赖安装的唯一所有者；
  `apps/lcode-cli` 的任务入口通过 `pnpm --dir ../.. exec turbo --skip-infer --cwd apps/lcode-cli`
  使用根安装的 Turbo，并继续读取 CLI 的任务配置。构建、类型检查、Lint、修复和清理共用
  此入口；`check` 复用 `typecheck`。不能依赖开发机额外的 PATH、子目录手动链接或全局 Turbo，
  不能跳过 CLI 检查来让 CI 通过。此规则面向当前集成仓库，不引入第二套独立安装流程。
- CLI 的 `tools/prompt-trajectory` 与各业务包使用同一显式 `oxlint.config.json` 和
  `--no-ignore`，检查真实的 `src`、`scripts`；不能因根配置排除 CLI 而检查零文件，
  也不能以 Turbo 的缓存结果代替修复后的实际执行。
- macOS DMG 背景与卷图标由 electron-builder 的 `background`、`icon` 配置生成；
  `contents` 只声明应用与 `/Applications` 链接，不把 `.background.tiff`、`.VolumeIcon.icns`
  等镜像内部生成物作为外部源文件。保持已有背景、图标、容量和应用摆放位置。
- 验收：真实加载 DMG 配置并确认声明的素材存在、没有生成物源路径；CLI 在只有根
  `node_modules` 的 hoisted 布局中通过根入口实际运行类型检查与 Lint。根类型、Lint、
  发行契约和架构检查必须通过。当前 Windows 环境不把配置回归描述为 macOS DMG 实机
  打包成功；后续新源码 tag 的六平台 Actions 才验证原生打包，旧 tag 重跑不包含这些修复。

本地验证（2026-10-08）：29 个发行契约、11 个依赖安全回归、根类型/Lint 与 changed
架构检查通过。临时副本只复制当前受版本控制的文件，以固定 Node/pnpm 完成全新
`install --frozen-lockfile --ignore-scripts`，没有复制本机 node_modules 或手动链接，PATH
只包含 Node、pnpm 和 Windows 系统工具。实际执行 `--force` 后，CLI 27 个类型任务与
14 个 Lint 任务全部成功且无缓存命中，trajectory 工具实际检查 11 个源码文件。
macOS 原生 DMG 打包未在 Windows 上执行；v3.17.1 原 tag 的失败记录仍然存在。

本轮修复以 `v3.17.2` 发布，根版本、tag、安装包和 Worker Web 资源统一使用 3.17.2；
主仓库 `main` 与当前开发分支一起推送，独立 Worker 仓库提交完整重建后的 public。
Main 全量检查已经纳入根命令，相关修复见 `desktop-main-typecheck.md`。

## 所有者与事件顺序

`package.json` 拥有版本，Git tag 只是不可变的版本声明；现有 build-metadata 和
electron-builder 从它读取产物版本。GitHub Actions matrix 只持有当前 job 的短暂构建
文件；仓库发布脚本拥有安装包格式到原生架构后缀的匹配规则，Release job 是唯一上传
公开 Release 的路径。`third-party/inventory.json` 拥有当前扫描得到的材料状态，
`third-party/release-review-baseline.json` 单独拥有自动发布已明确接受的已知未解决集合；
两者没有第二条写入路径。构建或发布前校验失败不创建 Release，重试仅覆盖同一 tag 的
已验证资产，不创建另一个版本。资产上传失败最多保留不可见的 draft；只有全部上传成功
才转为公开 Release，同 tag 重跑用 `--clobber` 幂等恢复。

桌面 Main 的 `autoUpdater.ts` 是运行时更新状态、取消令牌、就绪版本和安装入口的唯一所有者；
`ManifestUpdateProvider` 只读取 Worker 清单、声明当前安装类型允许的文件扩展名并解析文件 URL，
不保存第二份更新状态。`VerifiedUpdateArtifact` 是三平台共享的不可变准入结果；macOS 下载器
只产生经过同一规则校验的本地文件路径，并把进度交回同一状态机。Renderer 只消费
`UpdateStatePayload`，不能自行选择、下载或决定安装包。

macOS 的 `macUpdateInstall.ts` 只负责一次安装交接，不持有更新版本、下载状态或恢复缓存。
Main 在既有 `onBeforeQuitAndInstall` 屏障结束后，启动脱离父进程的 `/bin/sh`，把本次已校验
DMG 路径与当前 Main PID 作为独立参数传入。启动失败继续保留 ready 并通过原安装 IPC 返回
错误；启动成功才调用 `app.exit(0)`，避免窗口 close / before-quit 再次拦截已完成准备的退出。
系统 helper 根据 `kill -0` 的存活结果等待指定 PID 消失，再执行 `/usr/bin/open`；轮询只观察
进程存活，不以固定等待时长推断退出。不按应用名称扫描、不杀其它实例、不自动替换 `.app`，
不关闭 Gatekeeper。连续点击仍由 `quitAndInstallInFlight` 合并为一次交接。helper 是一次性
进程，退出后不恢复；新 Main 继续沿用现有清单、校验与 pending release notes 恢复规则。

```mermaid
sequenceDiagram
  participant Maintainer as 维护者
  participant Git as Git tag
  participant Matrix as 六个平台构建
  participant Release as GitHub Release
  Maintainer->>Git: 推送 v3.14.3
  Git->>Matrix: checkout tag，核对 package.json.version
  Matrix->>Matrix: 原生构建 + 校验版本及架构 + 上传临时 artifact
  Matrix-->>Release: 全部成功后下载六组安装包
  Release->>Release: 校验 14 个安装包、六份更新清单与许可材料基线
  Release->>Release: 创建/更新同名 tag 资产并公开发布
```

```mermaid
sequenceDiagram
  participant UI as Renderer 更新界面
  participant Main as Main autoUpdater 状态机
  participant Worker as cfworker-remote
  participant Release as GitHub Release
  participant OS as 平台安装接管
  participant Helper as macOS 一次性系统 helper
  Main->>Worker: 请求 latest-<os>-<arch>.yml
  alt stable
    Worker->>Release: 直接读取 releases/latest/download 清单
  else preview
    Worker->>Release: 经 Releases API 选择 prerelease 清单
  end
  Release-->>Worker: 当前架构安装包 URL + 最终 size/SHA-512
  Worker-->>Main: 改写为含 v<version> 的同架构下载 URL
  Main->>Main: 按当前安装类型选择包；强制 size + SHA-512
  UI->>Main: 下载更新
  alt macOS
    Main->>Worker: 下载清单指定 DMG
  else Windows / Linux
    Main->>Worker: electron-updater 下载同一已准入文件
  end
  Worker-->>Release: 按 tag + 文件名确定性 302 到不可变 Release 资产
  Release-->>Main: 安装包字节流
  Main->>Main: 校验 size 与 SHA-512
  UI->>Main: 安装更新
  Main->>Main: 等待 Host/Agent 退出准备
  alt macOS
    Main->>Helper: 启动并传入当前 Main PID 与已校验 DMG 路径
    Helper-->>Main: 系统进程启动成功
    Main->>Main: app.exit(0)，结束旧 Main
    Helper->>Helper: 确认指定 Main PID 已不存在
    Helper->>OS: 打开已校验 DMG；用户完成拖动安装
  else Windows / Linux
    Main->>OS: 原生 updater 按当前安装格式接管
  end
```

## 验收

- `v3.14.3` 通过门禁，`v3.14.4` 与版本 `3.14.3` 不一致时失败。
- 6 个 target 各自只接收自己的安装包；缺失、错架构、错版本或重复文件名都失败。
- Linux 两种架构的四种格式分别按真实生成的后缀收集，x64 不接收 arm64/aarch64，
  arm64 不接收 x64/x86_64/amd64；既有非 Linux 命名与版本不改变。
- 推送 `main` 不触发桌面构建或创建 Release；任一目标失败、NOTICE/输入过期、当前材料复核项偏离显式
  release baseline 时，tag 不创建 Release。
- 公共 `verify-inputs` 在全部安装和原生构建前验证 HEAD 的 Git 输入与 NOTICE 基线；安装后的平台临时状态
  不参与该输入哈希，恢复已提交 lockfile 后再跑完整 release contract。测试必须证明 workflow
  顺序不会因 Linux 的 pnpm lockfile 重写而误报过期。
- 当前材料复核项与显式 release baseline 完全一致时，`v<package version>` tag 在六目标
  成功后无需人工步骤，自动创建或更新同名 GitHub Release、上传全部 14 个安装包与六份
  更新清单并公开；Linux arm64 即使上游不生成，也必须由 staging 确定性补齐。
- 不配置平台签名凭据时，发布契约、清单生成和 Worker 查询均保持可用；仓库外内签若改变
  安装包或 macOS ZIP 的字节，必须在替换 Release 资产前重算清单，客户端下载仍以最终
  manifest 的 SHA-512 为准。
- 六个 matrix target 的临时 artifact 均包含自己的架构清单；测试逐一解析六份清单，断言
  文件集合、原生架构后缀、size 与 SHA-512 都只来自本 target 的最终安装包。
- 发布汇总 job 在运行 `stage-release-artifacts.mjs --verify-collected` 前已经配置固定版本 pnpm，
  并完成 frozen、无生命周期脚本的依赖安装；独立 job 的空 `node_modules` 不会再导致
  `yaml` 解析器缺失。
- workflow 中 checkout、Node/pnpm setup 与 artifact 上传/下载 action 均使用 Node 24 runtime
  主版本，日志不再出现“Node.js 20 is deprecated”兼容警告。
- Windows arm64 使用明确的 Visual Studio 2026 runner 标签，不再触发默认镜像迁移提示。
- Windows x64/arm64 只能从各自清单选中 EXE；macOS x64/arm64 只能选中 DMG；Linux 两种
  架构按当前 updater 类型分别只能选中 AppImage、DEB、RPM 或 Pacman 包。六类选择都要求
  size/SHA-512，错格式、缺字段或非法值不进入下载；macOS 下载字节不匹配时不进入 ready，
  Windows/Linux 的原生安装路径在统一准入后保持不变。
- macOS 安装交接回归：旧 Main PID 仍存活时不得打开 DMG；确认 PID 消失后只打开一次。
  包路径里的空格、中文、引号及 shell 元字符必须按原值传递；helper 启动失败不退出应用，
  ready 与重试入口保留。退出准备失败不能创建 helper；并发安装请求不能创建第二个 helper。
- macOS 实机 E2E：从已安装版本下载同架构更新，点击安装；DMG 出现时在活动监视器确认旧
  Main 已退出，再拖动替换并首次启动。首页应正常显示，不能出现 WASM 文本；再次启动也应正常。
  Windows 上的系统 helper 生命周期测试不替代此原生 DMG / Finder 验收。
- 按 2026-10-15 用户决策，取消“零未解决项”门禁；`node scripts/licenses.mjs check --strict`
  是普通 check 的兼容调用，并提示参数已停用。既有 20 项材料缺口保留在 inventory 和发布基线，
  不阻断构建与发布；声明哈希、输入新鲜度、许可标识和发布基线偏移检查继续执行，不输出“许可完整”。
  CLI SEA 上传复用同一 `readReleaseVerifiedNotices`，校验失败时不得创建或覆盖发布目录。
- 本地构建脚本版本元数据、安装包文件名、Release tag 一致。

## 内嵌 OAuth Worker 的生成一致性

### v3.19.5 发行失败修复（2026-10-19）

- Actions `39202365690` 的 Linux x64 实际生成回归检出旧 Worker；远端与其他桌面目标重建后，又因 `worker-source.ts` 与已提交库存摘要不同而失败。这是同一生成产物遗漏，不放宽声明、版本或材料基线检查。
- 原有 `verify:pre-push` 只验证 HEAD 的文件与库存互相一致，未执行从源码重建的 Worker 一致性回归。将已有 `scripts/desktop-agent-sync.test.mjs` 加入该入口，在 HEAD 完整性检查之后、Lint 与架构检查之前执行；失败时中止，检查本身不得写回 Worker 或库存。它与已有 Lint 一样检查当前工作区，不代替 HEAD 完整性检查；推送前仍须确认修复产物与库存均已提交。
- 使用唯一 Worker 生成器同步产物，再用原有 licenses 生成器更新声明库存。验收旧产物的真实失败、修复后完整发行回归、远端资源回归，以及发行模式输入准备连续两次通过且产物哈希不变。
- 本次先在本地修复并验证。既有 `v3.19.5` tag 保持原提交；重新发行采用新 tag 或移动旧 tag，须由用户明确选择后执行。
- 本地验证：旧 Worker 的真实回归先复现与 CI 完全相同的哈希不一致，更新后发行测试 138 项中 137 通过、1 项 Chromium helper 按条件跳过；远端资源 37 项全部通过。发行模式输入准备连续两次通过且 Worker、库存和声明哈希不变；声明正文及 20 项材料复核基线均不变。根 typecheck、Lint、架构和格式检查通过；CLI typecheck 27 项与 Lint 14 项通过，均命中已有 Turbo 缓存，仍有既有 lockfile 闭包警告。六平台原生安装包尚待重新发行验证。

- `scripts/build-auth-plugin-worker.mjs` 是 `worker-source.ts` 的唯一生成入口。其输入包括
  Worker、固定插件及间接依赖的 shared 协议；只修改 SSH 等共享 schema 也必须同步生成产物。
- 提交前按顺序执行 `node scripts/build-auth-plugin-worker.mjs` 与
  `node scripts/licenses.mjs notices`，同时提交 Worker 和更新后的清单。发布构建仍先生成
  Worker 再验证已提交清单；不在 CI 自动重写清单或跳过输入哈希。
- `pnpm test:release` 从实际依赖生成 Worker 并与仓库产物比较，仅规范化文本换行；测试不
  写回产物。共享依赖变化而产物遗漏时直接失败，不能只靠模拟生成命令的调用顺序判定成功。

```mermaid
flowchart LR
  Source[Worker / vendor / shared 协议] --> Generator[既有 Worker 生成器]
  Generator --> Artifact[worker-source.ts]
  Artifact --> Notices[既有 licenses notices / inventory]
  Notices --> Commit[一并提交]
  Commit --> Release[发布重建 Worker 并校验相同哈希]
```

验收：实际生成一致性回归在旧产物上失败；同步产物和清单后，发布模式的
`prepareDesktopAgentInputs` 可以重复执行且不再改变输入哈希。原许可证材料复核基线保持一致。

本轮验证（Windows / Node 24.21.0）：旧 Worker 的实际生成回归先失败，同步后通过；
`pnpm test:release` 137 通过、1 项 Chromium 按平台跳过，`pnpm test:remote-assets` 37 通过。
发布模式输入准备连续两次通过且 Worker 哈希不变；隔离 Git index 验证 3008 项输入通过，
保留原有 20 项材料复核记录，实际暂存区未改变。根 typecheck、lint 和架构检查通过。
本轮未重发 tag 或运行六平台安装包构建。
