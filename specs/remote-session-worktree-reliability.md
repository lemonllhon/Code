# 新建会话远程项目工作树可靠性与系统增强

## 背景与问题根因

排查新建会话场景下远程项目无法使用工作树的问题，确认存在五层系统性缺陷：

1. **远端旧版 Git 兼容性缺口**：
   - 工作树能力探测与锁协调器（`worktree/adapters/git.ts`、`worktree/adapters/coordinator.ts`）及部分 Git 仓库操作使用 `git rev-parse --path-format=absolute`（Git 2.31+），而普通 Git 状态查询（`gitCliRepo.ts`）未使用该参数。远端为 Git 2.25–2.30（如 Ubuntu 20.04、Debian 10/11、RHEL 8）时，分支切换正常但 `worktree.getCapabilities` 静默返回 `supported: false`，导致新建会话隐藏执行模式切换。
   - 工作树登记校验与列表解析使用 `git worktree list --porcelain -z`（Git 2.36+），在 Ubuntu 22.04（Git 2.34）等常见远端 Linux 环境会在准备或挂载工作树阶段报错失败。
   - `git for-each-ref` 的 `%(worktreepath)` 占位符与 `git switch`（均需 Git 2.23+）在更老远端 Git 上会导致基线分支读取或发布失败。
2. **远端软链接路径（symlink）处理不一致**：
   - 源路径映射 `mappedSourcePath` 将 `realpath` 后的仓库根与未规范化的传入路径做 `relative`，当远端项目目录位于软链接挂载点（如 `/home -> /data/home`）下时误报「目录位于 Git 仓库之外」。
   - 工作树受管目录校验在 `$HOME` 或自定义根目录的祖先含软链接（如 `/home -> /data/home`、`/var -> /private/var`）时，将合法祖先软链接误判为 `Managed checkout root has been redirected`，同时导致健康检查 `info.root !== binding.checkoutPath` 失败。
3. **跨设备混合项目缺少显式边界**：
   - `useWorktreeCapabilities` 与 `project-execution-set/app/preparation.ts` 在多目录项目下忽略成员的 `source` 与 `workspaceIdentity`，把全部成员路径一律发往 origin Host 探测。轻则报远端/本机路径不存在，重则在双端存在同名路径时错误探测另一台机器的仓库。
4. **远程项目草稿入口丢失 `remoteSessionId` 与项目菜单过滤**：
   - 通过草稿准备入口打开远程项目（`App.tsx:handleStartDraftInWorkspace`）在 `onPrepareProjectWorkspace` 连接并绑定 identity 后，`addTab` 未写入 `remoteSessionId` / `remoteTarget`；`Root.tsx` 也未把 `useWorkspaceServicesResolution` 解析出的 `remoteSessionId` 向下透传。
   - `ChatEmptyState.tsx:filterVisibleWorkspaceMenuTabs` 仅检查 `tab.remoteSessionId`，把已连接但 tab 未回填的项目及已注册但尚未建连的远程项目全部从新建会话项目菜单中过滤。
5. **远端代理与开发态制品校验缺口**：
   - 旧 Web 远程代理 `packages/server/src/http.ts` 未转发 `IProjectExecutionSetService`。
   - `packages/server/src/remote/serverBundleDeployCheck.ts` 未校验 `worktree` 与 `projectExecutionSet` channel marker，同版本旧缓存包不会自动重部署。

## 产品规则与不变量

- **远端 Git 兼容基线**：
  - `worktree` 能力探测、锁协调、工作树创建/登记校验/发布以及相关 `git` 仓库安全检查不依赖 Git 2.31 的 `--path-format=absolute`；对 `--git-common-dir` 与 `--git-path` 统一按命令 `cwd` 执行 `resolve(cwd, output)`。
  - `worktree list` 优先使用 `--porcelain -z` 保留含换行路径安全；当远端 Git 不支持 `-z`（Git 2.7–2.35）时自动降级到 `--porcelain` 逐行解析，并由统一适配器方法 `WorktreeGit.listWorktrees` 提供单一事实路径。
  - `git for-each-ref` 在远端 Git 不支持 `%(worktreepath)`（Git < 2.23）时自动降级：分支列表回退无 `worktreepath` 格式；分支删除（`gitBranchDeletion.ts`）回退读取 `%(objectname)` 并结合 `git worktree list --porcelain`（无 `worktree` 命令时再回退 `symbolic-ref -q HEAD`）保留工作树占用 `in-use` 门禁。
  - 发布临时目标切分支使用 `git checkout <branch>`；分支切换与新建切换（`gitCliRepo.ts`）优先沿用 `git switch --no-guess`，当远端 Git < 2.23 报 `switch` 非合法子命令时自动回退至 `git checkout`（切已有分支前先 `show-ref --verify refs/heads/<branch>` 保持 `--no-guess` 语义，新建分支时校验并阻断 `-` 前缀选项注入）。
  - 检测 submodule 的 `--show-superproject-working-tree` 忽略把未知参数原样回显的极老 Git 输出。
- **软链接规范化与防重定向安全不变量**：
  - 源路径映射前通过 `git.canonicalDirectory`（`realpath`）规范化源目录与仓库根；若规范化后的目录逃逸仓库根，仍明确拒绝并报错。`binding.originalWorkspacePath` 保持调用方原始路径，确保 CLI origin 核验一致。
  - 单目录工作树消息准入（`projectContextScope.ts:materializeProjectContext`）同样先对存在的 `member.sourcePath` 执行 `realpath` 再与 `binding.repositoryRoot` 计算相对路径，既兼容祖先软链接路径，又拦截仓库内指向外部的软链接逃逸。
  - 受管工作树分配（`allocateCheckout`）与默认受管目录分配（`store.defaultCheckout`，用于集成候选 checkout 与临时目标目录）拒绝叶目录本身为软链接的根目录，并沿真实祖先（`canonicalMissingPath`）规范化并冻结路径。
  - `assertManagedPath`、`removeManagedCheckout`、集成/发布/删除对账统一识别 `canonicalDefaultCheckouts()`（同时兼容历史落盘的词法默认路径），保证祖先含软链接（如 `/home -> /data/home`、`/var -> /private/var`）时集成、发布、临时目标清理与删除均可完整闭环；任何事后替换 `dataDir`、`checkouts`、受管根或具体 checkout 为软链接/junction 的重定向仍必须拒绝并报 `redirected`。
- **同端多目录 vs 跨设备混合项目边界**：
  - 所有参与成员均位于同一 Host（包括同一台远程设备上的多目录项目）时，正常执行工作树 / 协作工作集能力探测与创建。
  - 存在跨设备参与成员（本地 + 远程，或跨不同远程设备）时，UI 与服务端工作集准备阶段都必须在发起 Git 探测前显式拦截，绝不把其它设备的路径发往 origin Host；向调用方返回明确的不支持原因，草稿自动顺延至可用执行方式或展示固定模式不可用提示。
  - 当混合项目关闭了其它设备成员的默认参与（仅 origin 设备成员参与）时，单端工作树能力正常生效。
- **远程项目会话身份与草稿切换**：
  - 通过草稿准备入口打开远程项目时，在准备就绪后同步把解析到的 `remoteSessionId`（及在线 `remoteTarget`）写入目标 workspace tab；`Root` 壳层统一以 `activeTab.remoteSessionId ?? resolvedRemoteSessionId` 作为有效 `workspaceRemoteSessionId`，消除 `tabStore` 与 `remoteWorkspaceSessionStore` 漂移。
  - 新建远程项目（含同主目录远程组合项目 `project-combination:<id>`）后，`createMixedProject` 解析刚保存的项目定义 ID 并沿 `handleSelectRemoteProject` 透传 `localProjectId`；若同 `(workspacePath, workspaceIdentity)` 已存在其他在线 tab（如基础项目），组合项目直接复用其在线 `remoteSessionId` 创建并激活自己的独立组合 tab，释放多余临时连接，避免落入基础项目上下文。
  - `tabStore.activateTabByPath` 与 `WorkspaceShellLayout` 的 `activeWorkspacePurpose` 查找严格区分本地（`!tab.workspaceIdentity`）与远端（`tab.workspaceIdentity === workspaceIdentity`），避免同路径本地与远端 tab 共存时跨端误命中。
  - 新建会话空态项目菜单（`ChatEmptyWorkspacePreviewMenu`）：已注册在 `projectDefinitions` 的远程/混合项目（支持选中后走统一草稿准备自动建连）以及已在线的远程工作区均可展示和选择；仅未注册且断连的旧式临时远程 tab 继续排除。
- **远端代理与制品完整性**：
  - `/ws/remote/:id` 仅在远端连接实际提供 `projectExecutionSetService` 时按同源原则透传，不回退本机服务。
  - 开发态远端 server bundle marker 校验新增 `worktree` 与 `projectExecutionSet`，避免同版本旧包遗漏工作树通道。
- **诊断可见性**：
  - `useWorktreeCapabilities` 在 Git 仓库返回不支持或探测失败时按 `(scope, reason)` 去重记录 `warn` 级诊断日志（不含凭据和隐私数据），便于定位远端环境问题。
  - `DraftWorkspaceExecutionControls` 与 `SessionPane` 能力门禁在 `capabilities.reason` 明确提供具体不可用原因（如跨设备混合项目、子模块、旧版 Git 等）时直接展示该原因，缺省时回退通用文案 `worktree.unavailable`。

## 状态所有者与事件顺序

| 状态 / 能力                  | 唯一所有者                                         | 不变量                                                                        |
| ---------------------------- | -------------------------------------------------- | ----------------------------------------------------------------------------- |
| 远端工作树能力与绑定事实     | 目标 Host `IWorktreeService`                       | 由目标设备 Git 与本地受管存储裁决；不跨 Host 借用                             |
| 同端多目录协作工作集         | origin Host `IProjectExecutionSetService`          | 仅接受全部成员属于 origin Host 的项目范围，跨设备成员显式拒绝                 |
| 远程设备连接与 identity 映射 | `remoteWorkspaceSessionStore` + 窗口 Host registry | `sessionIdByWorkspaceIdentity` 为在线路由权威；tab 元数据在准备完成后同步对齐 |
| 草稿执行模式裁决             | `SessionPane` (`useDraftExecutionResolution`)      | 单一派生结果同时驱动控制条展示、发送门禁与 `createSession` 意图               |
| 已接受输入与工作树准备       | 目标 Host CLI `CommandInbox` + 反向 RPC            | 仅在目标 Host 执行，保留 owner/lease 与 stale run 防护                        |

```mermaid
sequenceDiagram
  participant U as 用户（新建会话 / 切换远程项目）
  participant M as 空态项目菜单 / App 草稿入口
  participant P as useProjectWorkspacePreparation
  participant R as Root / WorkspaceShell
  participant W as 目标远程 Host WorktreeService
  participant C as 远端 CLI CommandInbox

  U->>M: 选择已注册或在线远程项目
  M->>P: prepareProjectWorkspace(workspacePath, workspaceIdentity)
  P-->>M: 连接/复用 attachment 并绑定 identity -> remoteSessionId
  M->>R: addTab / activateTab（同步写入 remoteSessionId & remoteTarget）
  R->>W: git.refresh + worktree.getCapabilities（跨设备成员先拦截）
  W-->>R: 兼容旧版 Git 与祖先 symlink 的能力结果
  U->>C: 发送首条消息（createSession + execution intent）
  C->>W: worktree/prepareExecution（canonical 受管路径 + 兼容 worktree list）
  W-->>C: ready binding（canonical checkoutPath）
  C-->>R: desktop-continuous 实时流 / web-remote-replayable 快照恢复
```

桌面链路保持 `desktop-continuous` 直连流式语义，手机远控保持 `web-remote-replayable` 快照与缺口修复语义；两者共用同一目标 Host 的 `WorktreeService`、`ProjectExecutionSetService` 与 CLI `CommandInbox`，不新增独立 Agent 或第二套状态队列。

## 验收场景

1. **旧版远端 Git 兼容**：
   - 模拟拒绝 `--path-format=absolute`（Git < 2.31）、拒绝 `worktree list --porcelain -z`（Git < 2.36）、拒绝 `%(worktreepath)` 与 `git switch`（Git < 2.23）的 Git 适配层：能力探测、工作树创建、复用校验、集成发布、分支列表、分支删除（含 worktree 占用 `in-use` 门禁）、分支切换/新建切换与仓库锁协调全部成功。
2. **祖先软链接路径兼容与防重定向安全**：
   - `dataDir`（模拟 `$HOME`）位于软链接目录下时，工作树准备、健康检查、集成、临时目标发布、归档、恢复与带集成记录的删除全部成功。
   - 仓库源目录位于软链接父目录下时，`getCapabilities`、`prepare` 与首条消息的 `materializeProjectContext` 均正确映射子目录且不误报仓库外；仓库内部逃逸软链接仍被拒绝。
   - 事后把受管根或 checkout 替换为指向外部目录的软链接/junction 时，仍明确抛出 `redirected` 且外部目录完好无损。
3. **跨设备混合项目边界**：
   - 同台远程设备的多目录项目通过工作树能力探测并可选择协作工作树。
   - 混合本地 + 远程（或双远程设备）且两端均参与的项目，UI 与 `project-execution-set` 均不向 origin Host 探测异端路径，明确返回并展示跨设备不支持原因。
   - 混合项目关闭异端成员参与后，origin 单端恢复可用工作树。
4. **远程项目菜单、新建组合项目身份与同路径隔离**：
   - 新建会话空态项目菜单保留已注册的远程/混合项目与在线远程工作区，同时继续隐藏未注册的断连旧远程 tab。
   - 通过草稿入口打开远程项目后，tab 与壳层均携带有效 `remoteSessionId`，新建会话可直接显示并切换工作树模式。
   - 新建同主目录远程组合项目后，`handleSelectRemoteProject` 透传 `localProjectId` 并打开/激活独立组合 tab，不误落回基础项目。
   - 同路径本地与远端 tab 共存时，`activateTabByPath`（缺省 identity）与 `activeWorkspacePurpose` 仅匹配本地 tab，不跨端误命中远端 tab。
   - 浏览器回归同时覆盖桌面与 390px 移动端视口。
5. **远端服务与部署检查**：
   - `serverBundleDeployCheck` 在缺失 `worktree` 或 `projectExecutionSet` marker 时要求重新部署。
   - `/ws/remote/:id` 透传 `projectExecutionSetService`（缺省时不回退本机）。
