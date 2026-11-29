# 工作树创建、删除与命名语言

2026-11-11。补充 `worktree-flexibility.md`、`worktree-branch-naming.md` 和 `sidebar-sorting.md`。

## 规则与所有者

- 工作树详情允许连续刷新。目标 Host 的最新一次刷新决定能力、读取错误和加载状态。环境快照按同一环境的 `stateRevision` 接纳，工作树切换后丢弃旧作用域的响应。能力读取失败时保留最后确认的只读快照，关闭需要该能力的操作。
- 升级成功或取消后，详情结清该准备请求。后续刷新或服务动作失败时只显示对应错误，刷新可以重新读取事实。准备失败或响应丢失时保留原请求，以相同参数重试。桌面与手机使用相同规则。
- 升级作用于已有托管环境。无环境引用的本机工作树显示本机状态并收起升级入口。有引用且能力已确认时，首次快照失败仍可使用工作树绑定的环境编号、版本及摘要发起升级，Host 保留最终版本校验。

- 检查项目、工作树、独立工作树 alias、工作集和同树派生子会话；同父排序由现有组织 owner 的 task 引用顺序持有，跨来源/跨 binding 不移动业务归属。分区直接成员和会话专注仍遵循排序规范，不以测试夹具推断真实 fork 权限。
- 手动创建复用现有 `WorktreeCreationPanel` / `createWorkspace`，不新建伪会话。工作树管理的详情页也显示「新建或接入工作树」；树行菜单可直接打开同一创建表单，固定原项目 identity 与 attachment。起点、分支、目录、准备方式、预览和幂等 requestId 沿用现有流程。
- 独立工作树没有 taskId，不能以两个缺省 sessionId 相等判定选中；只有明确的 bindingId/sessionId 才进入详情。创建后返回列表、切换通用设置不自动再次选中独立树。
- 用户确认目录缺失的工作树按“删除工作树”处理：复用现有 archive(discard) 永久删除命令，清理精确关联会话、受管分支与侧边栏记录。不能只隐藏失效记录。目录缺失继续执行删除 journal，原项目、其它工作树与真实运行消费者仍受保护；目录重现时重新核验 Git 归属，不绕过 writer/owner 边界。侧边栏右键与更多菜单直接打开既有删除确认框，明确显示目录、分支及会话永久删除范围，离线不能以读取失败推断缺失。
- 设置→工作树管理新增「自动生成工作树名称」中文/English 二选一（默认中文）。沿用 Host 默认和项目覆盖，按完整 identity 隔离；旧记录缺字段按默认读，项目保存其它字段不冻结语言继承。只作用于以后自动概括的 taskName 及其派生分支名，不重命名已有分支、手动输入名称或目录。
- CLI 命名沿既有 `worktree/getBinding` 元数据请求读取可选语言偏好；Host 结果严格校验，老 Host 缺字段继续按用户语言。读取已有绑定时不重新生成。短名只有符合所选语言才直接采用，中文任务选英文时必须概括为英文；模型失败使用对应语言短默认名，不回落到不符合选择的正文。首发、派生、工作集命名复用同一 helper，模型、超时、严格 JSON、长度和工具禁用边界保留。

## 接口与时序

组织顺序属于 SidebarOrganizationService；绑定、删除 journal 和 nameLanguage 设置属于 WorktreeService；模型概括属于 CLI；UI 仅保存未提交表单和确认状态。Main/relay 不增加业务事实。显示名称与稳定 identity 不混用。

```mermaid
sequenceDiagram
  participant UI as 设置/树行菜单
  participant WT as 目标Host WorktreeService
  participant Runtime as 原执行owner
  participant CLI as CLI命名
  UI->>WT: 保存nameLanguage（项目或Host）
  CLI->>WT: worktree/getBinding（完整scope）
  WT-->>CLI: 已有binding + 可选nameLanguage
  CLI->>CLI: 复用冻结名或按语言概括
  UI->>WT: 确认删除工作树
  WT->>WT: 锁内核验归属并冻结删除journal
  WT->>Runtime: fence → stop
  WT->>WT: 原仓库writer → 精确会话清理与分支删除
  WT->>Runtime: cleanup → finalize
  WT-->>UI: deleted墓碑 → 生命周期重读
```

Desktop continuous 与手机 replayable 均复用同一 Host attachment、服务命令与事实；此次不改 CommandInbox/owner lease 或会话恢复流。新公开 API 必须进入既有严格校验白名单；shared 元数据字段 additive，保持本地路径 fallback、远端 identity/remoteSessionId 路由。

## 验收

1. 临时真实 Git 仓库：手动删除 checkout，重启服务后可永久删除，精确关联会话和分支清理，原项目与其它树保留；目录存在/重现继续核验 Git 归属，外部/协作绑定、活动writer/环境消费者拒绝；失败原journal可重试。
2. 浏览器桌面和390px：树菜单和详情的手动创建入口，预览与提交走已有createWorkspace、无createSession；缺失树确认删除后不复活，错误可重试，离线不能移除。
3. 设置语言保存/刷新、Host继承与同路径不同identity隔离；CLI 中文输入选英文、英文输入选中文、短名/长任务/派生/失败默认和绑定重试不改名。
4. 工作集/独立树/同树派生子会话排序与上下拖动，已读未读/右键/归档行为及父来源不变。测试声明区分服务替身和真实Git/CLI。

实施前补失败回归；完成后执行根typecheck/lint、架构检查、定向服务/CLI及交互测试，记录真实结果与未验证范围。

## 本轮验证（2026-11-11）

- 根 `pnpm typecheck`、`pnpm lint` 通过；CLI 独立 typecheck/lint 通过。CLI lint 保留两个已有警告：`core/src/tool/registry.ts` 和 `bootstrap/integration-tests/background-compact-durable.integration.test.ts`，本轮文件无新增警告。
- 真实 Git：`worktreeMissingRemoval.integration.test.ts` 验证目录手动删除后重启、永久删除关联会话/分支、重试幂等及其它工作树保留。管理设置验证默认中文、Host 继承、项目覆盖、重启及同路径 identity 隔离。
- 既有 `worktreeDiscard.integration.test.ts`、`worktreeDiscardSessions.integration.test.ts`、`worktreeFlexibility.integration.test.ts` 通过，覆盖 writer、原项目分支占用、外部目录、会话 journal 重试与独立创建边界。协议 `worktreeRequests.test.ts` 和 CLI `worktree-task-name.test.ts` 通过；模型由可检查 prompt/响应的替身提供，不调用真实付费模型。
- 浏览器 `worktree-management-usability.test.mjs` 通过：1280/390px 详情创建、独立树返回列表、语言保存刷新、缺失目录删除确认和失败重试、远端原项目 identity 路由。`sidebar-child-sorting.test.mjs`、`worktree-sidebar-menus.test.mjs` 通过：项目/本地树/远端树/独立树 alias/协作工作集上下重排与持久化，以及子会话菜单、未读、置顶操作。浏览器使用真实共享组件/hook，Host/Git 边界由确定性服务替身提供。
- 架构检查 0 新增/0 基线违规；功能图 YAML、127 个唯一节点、191 条关系和工作树源码种子有效。shared 协议变更已同步内嵌 Worker 与库存 hash，`desktop-agent-sync.test.mjs` 通过。
- 未执行完整浏览器套件、真实远端设备及桌面安装包验证；本轮没有重新打包或安装桌面应用。
