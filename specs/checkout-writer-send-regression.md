# 会话发送与目录写入许可回归

## 已确认问题

2026-10-03 的运行日志记录：输入已由 Core admission 接纳，随后在申请 checkout writer 时出现严格校验错误，未知字段为 `requestId`、`sessionId`。消息尚未写入历史，界面已按 accepted ACK 清空输入，因此新会话不进入侧栏、旧会话没有新增消息或回复。

Host `handleWorktreeRequest` 将完整的 `checkout/acquireWriter` 协议请求展开到 `IWorktreeService.acquireCheckout`。协议字段与服务字段不同；既有桥接测试使用未校验参数的服务桩，未覆盖实际服务严格校验。

## 产品规则与边界

- 新会话首发和旧会话续发，无论本地目录还是独立工作树，均能经过共享执行许可进入真实执行和消息投影。
- Host 在协议与服务之间明确转换字段：服务只接收 `workspacePath`、可选 `workspaceIdentity`、Host 推导的 `ownerId`、`mode` 与等待时长；`requestId`、`sessionId` 和 `repair` 留在协议层完成关联及权限校验，不传入服务。
- 保留协议和服务严格校验，不通过放宽 schema 或绕过写入许可修复发送。
- `ownerId` 仍由原工作区 identity/path 和会话 ID 推导；实际 checkout 使用请求中经过验证的路径与 identity。同路径不同 Host 不能串许可。
- 本地共享目录允许不同会话并行；独立工作树按各自实际目录独立执行。同一会话仍由 Core admission 串行。目录管理操作与冲突修复保留独占许可，详细边界见 [多会话执行](checkout-multi-session-concurrency.md)。
- 进程确认退出及退出后的迟到许可，只向释放接口传入 `token`、`ownerId`，不将返回票据中的 `workspacePath` 混入严格请求。释放失败保留票据供原 owner 重试，不能遗留目录锁阻挡后续会话。
- Core admission、Host WorktreeService 的唯一许可所有者、已有 ACK 以及桌面 continuous / 手机 replayable 投影语义均保持现有边界。

```mermaid
sequenceDiagram
  participant UI as 桌面/Web/手机 Composer
  participant Core as CLI Core admission
  participant Bridge as Host 协议桥接
  participant WT as WorktreeService
  UI->>Core: createSession(firstInput) 或 sendText
  Core-->>UI: 既有 admission ACK
  Core->>Bridge: checkout/acquireWriter（requestId/sessionId/scope）
  Bridge->>Bridge: 校验 scope/真实绑定/repair 归属
  Bridge->>WT: acquireCheckout（scope/ownerId/mode/waitMs）
  WT-->>Core: 经 Bridge 返回 permitId 或 busy
  Core->>Core: 得到许可后写入用户消息并执行模型
  Core-->>UI: 既有消息/会话目录投影
  Core->>WT: 经 Bridge 按同一 owner 释放许可
```

## 验收场景

1. 桥接真实严格校验服务：本地首发与续发、工作树、remote identity 均获取和释放许可，无未知字段。
2. 冲突修复协议字段用于校验归属，服务接收的参数只包含服务 contract 字段。
3. 同目录普通 runtime writer 可以同时获得共享许可；独占管理操作与活跃 writer 互斥；独立工作树不受来源目录 writer 阻塞。
4. 不允许跨工作区、伪造绑定或越过修复归属；其他服务错误继续向上抛出。
5. 实际输入回车/发送按钮经共享 Composer 提交，成功后消息可见；发送失败保留草稿。新/旧本地及工作树分别验证，浏览器测试不调用真实模型。

## 验证记录

- 2026-10-03，Windows、Node 24.14.1，在 `L-GO` 当前检出代码上验证。新增严格服务测试先复现参数混传错误，修复后通过。
- `pnpm exec tsx --test apps/lcode-cli/packages/bootstrap/src/lcode-protocol/checkout-execution-port.test.ts apps/lcode-cli/packages/core/src/runtime/methods/checkout-execution-lease.test.ts packages/services/src/lcode-agent/worktreeRequests.test.ts packages/services/src/lcode-agent/worktreeClientLeases.test.ts scripts/checkout-send.integration.test.ts`：26/26 通过。覆盖真实严格服务、Git 工作树、V4 命令、Core admission/执行/消息投影及退出清理；模型和 Host 外层会话注册使用测试替身。
- `pnpm --dir packages/web exec node --test test/conversation-send.test.mjs`：通过 `LCODE_TEST_BROWSER_PATH` 使用本机 Chrome，19/19 通过。共享 ConversationComposer 在 1280px/390px 下分别验证新旧会话、本地/工作树、回车/按钮，以及失败保留草稿和等待 ACK 期间保留新输入。服务与发送回调使用测试替身，界面的消息/会话条目属于 fixture；实际后端执行与消息投影由上一条集成测试覆盖。
- `pnpm typecheck`、`pnpm lint` 通过；`pnpm architecture:check --changed` 为 0 violations / 0 baseline / 0 new；`git -c core.safecrlf=false diff --check` 通过。
- 未替换正在运行的安装版，未运行真实模型、完整安装版 UI E2E、实体手机、macOS 或 Linux 验证。此前准备过程、分叉菜单或提交审核测试通过不代表完整发送链路通过。

本日追加了聊天区准备与真实 sessions-index 验证；当前 Composer/Timeline 浏览器回归为 25/25，通过本地/工作树、新旧会话、首发准备及取消/重试。新的桌面 Host 构建已确认包含参数转换修复，运行中的旧安装包仍含错误的请求展开；详情见 [聊天区准备与发送回归](worktree-preparation-and-sidebar-fork.md#2026-10-03-聊天区准备与发送回归)。

## 已有会话回车提交后输入框残留已发送文本回归（2026-12-10）

### 已确认根因

结合 2026-12-10 19:45:36 运行日志（`lcode-agent.sendConversationCommandV4 OK (198.3ms)`，消息已被 CLI 接纳并进入 Turn 执行，无错误回包）与源码排查确认：

1. **Lexical 命令事务内读取了提交前旧快照**：`LexicalChatInput` 的 `KEY_ENTER_COMMAND` 运行在 Lexical `updateEditorSync` 内部（已先执行 `$flushMutations()`），但原实现调用 `getEditorMarkdown(editor.getEditorState())` 读取尚未提交的旧 `_editorState`，而非当前活动更新态的 `$getPromptMarkdown()`；同时 `ConversationComposer.handleEditorSubmit` 直接写 `textRef.current = value` 绕过了 `updateText` 的版本号同步。
2. **`await` 让出微任务且旧会话未乐观清空，导致 `cleanupRevision` 失配跳过清空**：`submit()` 记录 `cleanupRevision = contentRevisionRef.current` 后，先 `await attachmentsApi.prepareForSend()` 让出当前同步栈，紧接着 Lexical 完成本轮提交/中文输入法（IME）收尾并触发 `TextContentPlugin` 的 `registerUpdateListener` → `updateText(nextText)` 使 `contentRevisionRef.current` 自增；而已有会话普通续发（`draftMode === false` 且 `requestedDelivery === undefined`）未走提交前乐观清空，等 ~198ms RPC ACK 返回后在 `contentRevisionRef.current === cleanupRevision` 门禁处判定失配，误判为“用户在等待期间输入了下一条新草稿”，跳过了 `inputApiRef.current?.clear()`，导致已发送正文完整残留在输入框。
3. **同 scope 草稿恢复 effect 缺少首次挂载门禁**：`ConversationComposer` 的 scope 恢复 `useEffect` 以初始 target 初始化 `draftTargetRef`，导致后续在 `suppressDraftPersistRef.current === false` 时若回调引用变化，同 scope（`!targetChanged`）也可能重复调度草稿回填。

### 产品规则与状态所有者

- **唯一输入草稿所有者**：`ConversationComposer`（配合 `useDraftConfigControl` 持久化 scope 草稿）是渲染器侧未提交输入与乐观清空/失败回滚的唯一所有者；`LexicalChatInput` 只汇报实时编辑状态与提交意图。
- **统一乐观清空与精确回滚边界**：
  - 除需先弹出暂停队列确认框的 `inputRouting.mode === "choice"`（且尚未选择 `heldQueueDisposition`）外，新会话草稿与已有会话续发（桌面 `desktop-continuous` 与手机 `web-remote-replayable` 共用同一 `ConversationComposer`）在通过前置同步校验与 `claimSubmittedDraft()` 后，统一立即清空编辑器并将 `cleanupRevision` 锚定到清空后的版本号。
  - 用户在等待 RPC ACK 期间可立即在空白输入框内编辑下一条草稿；新输入使 `contentRevisionRef` 前进，后续到达的成功或失败回包均不得覆盖或清除该新草稿。
  - 若命令返回 `"blocked"`、`"confirmationRequired"` 或抛出异常，且等待期间无新输入（`contentRevisionRef.current === cleanupRevision`），由 `restoreSubmittedDraft()` 原样恢复冻结的 `editorStateJson` / `text` 及草稿持久化记录。
- **同 scope 不重放持久化草稿**：草稿恢复 effect 仅在首次挂载或 `(workspacePath, workspaceIdentity, draftScopeId)` 真实切换时恢复目标 scope 草稿，同 scope 下任何非切换重渲染均不覆写当前编辑器。

```mermaid
sequenceDiagram
  participant User as 用户 (IME / Enter / 发送键)
  participant Lexical as LexicalChatInput (updateEditorSync)
  participant Composer as ConversationComposer (唯一草稿 Owner)
  participant Pane as SessionPane / V4 Transport

  User->>Lexical: KEY_ENTER_COMMAND
  Lexical->>Lexical: 读取当前活动更新态 $getPromptMarkdown()
  Lexical->>Composer: onSubmit(text) -> updateText(text) 同步 revision
  Composer->>Composer: 前置校验 + claimSubmittedDraft()
  alt 非暂停队列首次 choice 确认
    Composer->>Lexical: clear() + updateText("")，锚定 cleanupRevision
  end
  Composer->>Pane: await onSendText(promptText)
  opt 等待 ACK 期间用户继续输入下一条消息
    User->>Lexical: 输入新字符 -> onChange
    Lexical->>Composer: updateText(next) -> contentRevisionRef++
  end
  alt 发送成功 ("sent")
    Pane-->>Composer: "sent"
    Composer->>Composer: 若 revision === cleanupRevision 幂等确保清空，finalizeSubmittedDraft()
  else 被拦截 / 需确认 / 异常
    Pane-->>Composer: "blocked" | "confirmationRequired" | throw
    Composer->>Lexical: 若 revision === cleanupRevision 则 restoreSubmittedDraft() 恢复原文与富文本节点
  end
```

### 验收场景补充（2026-12-10）

1. 已有会话（含本地源目录、独立工作树、已接入外部工作树）回车或点击按钮发送中文/IME 文本后，输入框在提交瞬间清空，RPC ACK 返回后不残留、不复活已发送文本。
2. 提交触发同拍或微任务内 Lexical 补发同文/尾随 `onChange` 更新时，不会破坏清空版本门禁导致输入框残留旧文本。
3. 等待发送 ACK 期间用户在已清空的输入框中继续键入下一条新内容时，ACK 返回或发送失败均完整保留新输入内容。
4. 发送失败、产品门禁 `"blocked"` 或暂停队列 `"confirmationRequired"` 时，若用户未输入新内容，原输入正文与结构化 mention 状态完整恢复到输入框。

### 验证记录（2026-12-10）

- 2026-12-10，Windows、Node 24.14.1，在 `L-GO` 当前检出代码上验证（远端 `git fetch origin --prune` 受当前环境 SSH 端口限制未连通，以本地检出基线验证）。
- `pnpm exec tsx --test packages/ui/src/features/composer/core/composerDraftRestoration.test.ts`：2/2 通过。
- `pnpm --dir packages/web exec node --test test/conversation-send.test.mjs`（指定本机 Chrome）：39/39 通过，覆盖 1280px 桌面与 390px 窄屏（手机 Web 视口）下的新旧会话、本地/工作树、回车/按钮发送、多窗口独立等待、等待期间继续输入下一条草稿、中文 IME 组合落字后同栈回车即时清空且 ACK 后不残留，以及已有会话发送失败回滚草稿。
- `pnpm typecheck`、`pnpm lint` 通过；`pnpm architecture:check --changed` 为 0 violations / 0 baseline / 0 new；`git -c core.safecrlf=false diff --check` 通过。
