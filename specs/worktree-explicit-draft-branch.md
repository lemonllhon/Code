# 新会话工作树的起点与显式分支名

## 产品规则

- 新会话的单库与同 Host 多库协作均分开设置已有起点和新分支名。列表选择 `main`、底部输入 `xx`，首次发送时从 `main` 的冻结提交新建 `xx` 并在新工作树检出；原目录不切换分支。选择和确认只修改草稿，不提前创建 Git 分支。
- 底部输入明确标注“新分支名称（留空自动命名）”，展示所选起点。清空后恢复既有自动命名。标签、提交、自定义 ref 起点保留在独立的“其他起点”入口，不把新分支文字写进 baseRef。
- 两个独立仓库可分别使用 `xx`、`cc`；同库多个成员共用一个起点和一个新分支名。非法名称、已有本地分支在界面提示；Host 仍在原共同目录命名锁内校验并保留名称，冲突失败，不覆盖、采用已有分支或自动添加后缀。未指定名称继续原自动命名规则。
- 草稿提交后起点和名称不可变，重放、失败重试、重连使用原计划和绑定。旧客户端、旧记录缺少新字段时继续自动命名；旧 baseRef 仍解释为起点，不迁移为分支名。

## 所有者与接口

Zustand draftExecutionStore 只拥有未提交的 `branchName` / 按冻结 memberId 绑定的 `branchNames`。ExecutionIntent、CLI prepareExecution 和 Host 工作集请求使用可选字段与严格运行时校验。单库转发已有 WorktreePrepareExecution.branchName；多库将 branchNames 固定在工作集请求和逐库计划，再转发已有 WorktreeService.branchName。最终分支、命名锁、占用保留和 Git 创建仍唯一归 WorktreeService。显式名字沿用现有分支保留/删除策略。

Host 工作集 owner 校验未知成员键、同库成员名称一致性和不可变请求指纹；不以路径代替 workspaceIdentity，不新增命名服务或公开 Git 写入口。现有 owner/lease、跨 Host 路由、CommandInbox admission 和 stale run 防护保持。

```mermaid
sequenceDiagram
  participant UI as 桌面 continuous / 手机 replayable 草稿
  participant CLI as CLI CommandInbox
  participant Set as Host 工作集 owner
  participant WT as WorktreeService
  participant Git as 原生 Git
  UI->>UI: 选 main，保存新分支名 xx（无 Git 写入）
  UI->>CLI: 首次发送：冻结 execution baseRef(s) + branchName(s)
  CLI->>Set: 多库 prepareExecution，保留身份与原 operationId
  Set->>Set: 持久计划、解析并冻结起点 commit 与逐库名称
  Set->>WT: prepareOwnedBinding(baseCommit, branchName)
  Note over CLI,WT: 单库直接沿既有 prepareExecution
  WT->>WT: 原绑定锁 + common-dir 命名锁内校验、保留名称
  WT->>Git: worktree add -b xx checkoutPath baseCommit
  WT-->>Set: 真实 binding，失败可重试同一绑定
  Set-->>CLI: 全部 ready 后允许首条输入执行
```

## 验收与证据

1. 真实两库以 main 为起点、xx/cc 为新分支：绑定和 Git symbolic-ref 一致，起点 commit 一致，源目录仍 main；新 Host 重放复用同一绑定，改名重放拒绝。
2. 同库多个成员名称一致只创建一棵树；矛盾名称、未知成员键拒绝。已有、非法及并发占用名称失败且不覆盖；缺省名称继续自动生成。
3. CLI → Host 的严格协议实际传递每库名称，保留远程 identity；单库同样传递 branchName。复用已有工作集/绑定时不携带创建名字。
4. 浏览器使用真实组件：选起点、输入名字、再次展开保留、清空恢复自动、切起点不丢名字；输入 main 和非法名字显示错误，Enter 不提交；同库成员共享名字、不同库分开、提交冻结，无 switch/prepare 副作用。
5. 1280px 与 390px、浅色/深色及中英文布局无横向溢出；自定义标签起点仍可选择。执行实际可用的集成/E2E、typecheck、lint 和架构检查，记录限制。

## 验证记录（2026-11-16，Windows / Node 24.21.0）

- 已执行真实 Git 的逐库显式命名、源目录 main 不变、同库共享/冲突、未知成员、并发名称保留和 Host 重建重放；准备失败后的显式重试仍保留原 xx/cc，普通重放不重跑安装。
- CLI 到 Host 的协议回归使用真实 Git 与远程身份 fixture 验证基线提交与 xx/cc 检出；单库协议验证独立的 baseRef/branchName。保留既有别名、冷恢复和 attachment 身份场景。
- 协作浏览器回归 3/3 通过；单库工作树 UI 专项 6 个子场景全部通过（其余 38 项按名称过滤跳过）。覆盖桌面深色中文、390px 浅色英文、清空名字、错误拦截、冻结选择和旧自定义起点；已人工核对两种宽度截图。
- 浏览器使用真实组件与 hooks、确定性 Host 服务替身，真实 Git 测试使用临时仓库，不修改用户的两个源码仓库；不声称已安装到正在运行的桌面包或完成真实手机远程部署。
- 初次运行中的测试定位/夹具错误已修正：只定位 open 弹层，单库使用夹具实际 L-GO 基线及正确 origin，窄屏测试面板需有独立于侧栏的展示层。未通过等待时长或产品状态回退掩盖问题。
- 远端 freshness fetch 连接失败；使用当前仓库提供的 --no-fetch 检查通过。架构初始与修改后 violations/baseline/new 均为 0。功能图 YAML、唯一节点、关系端点及本次节点源码符号已校验；其引用的 graph maintainer 文档当前缺失，未恢复历史文件。
- 最终 `pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed`、目标文件格式检查和 `git diff --check` 均通过。补充 recoveryVersion=1 场景，确认同库矛盾名称在 checkout 前整体拒绝；追加项目 admission 回归后 7/7 通过。
