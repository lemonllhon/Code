# 历史会话编辑提交的模型选择

## 产品规则

1. 在已打开的历史会话中编辑最后一条可编辑用户消息并提交时，使用主 Composer 当前已经通过 ModelSelectionView 校验的完整 `ModelSelection`，包括 provider、model、reasoning level 和 speed；不能继续静默复用被编辑消息的旧模型。
2. 模型选择在编辑点击提交的瞬间冻结。提交等待、网络传输、rewind 或 runtime 初始化期间，用户对 Composer 的后续改选只影响下一次提交，不改变本次编辑。
3. 编辑命令仍是 `editUserQuery` 的单命令路径：它在同一 admission 中完成目标校验、必要的活动轮终止、workspace rewind、conversation rewind 和新 prompt 启动。不得先发送独立的 `switchModelConfig` 再发送编辑命令。
4. 编辑使用当前选择后，该选择成为 runtime 接受的会话模型；后续普通发送、队列/Guide drain、冷恢复和历史投影都读取同一份 canonical input intent / runtime selection。
5. 旧客户端缺省 `modelSelection` 时保持兼容：CLI 使用被编辑用户轮的 canonical selection；若历史事实也没有选择，则沿用既有 runtime/session fallback。`retryTurn` 不改变其复用原 canonical selection 的行为。
6. 模型目录或选项校验未完成、选择无效或模型不可用时，UI 不提交未经校验的编辑，并保留行内编辑草稿。UI 不从历史 row 的 provider/model 或 snapshot 的扁平 effective 字段拼出替代选择。
7. 文本、附件、`workspaceMode`、latest real-user query 限制、CAS、幂等和 workspace rewind 的 fail-closed 语义保持现有规则：空正文且无附件拒绝；显式空附件数组表示删除全部；rewind 被阻断时不截断会话历史或文件。
8. 运行中编辑重发或重试时，在目标、正文、附件和引用校验通过后，必须通过现有 `preemptActiveTurnAndWait` 停止并等待 Core 前台执行完全释放，再执行任何 workspace/conversation rewind。普通 prompt 不创建 Bootstrap `activeAbortController`，该字段不能作为是否需要等待的判据；Core execution ID 已释放但仍在 finalization 时也必须等待。
9. 每轮 `TurnRequestState` 捕获 Runtime 的 `branchGeneration`，仅作为本轮写入资格的不可变凭据。跨分支迟到的 assistant/tool result 不得追加到 canonical `MessageHistory` 或本轮 provider history，也不得继续触发 capability exposure、checkpoint、follow-up 输入和结果广播。同分支普通 Stop 仍需闭合全部 sibling tool results，不能把 `aborted` 等同于分支过期。

## 所有者与接口

- Composer 草稿与当前未提交的 `ModelSelection` 由 `useDraftConfigControl` 按 workspace/session scope 拥有。
- `SessionPane` 在编辑提交边界调用现有 `createComposerSubmissionConfig`，只读取已校验的 Composer draft，并把冻结的 `modelSelection` 放入 `editUserQuery` payload。
- 共享 v4 command schema 拥有 edit payload 的线格式；`modelSelection` 为可选字段，以兼容旧客户端。
- CLI admission、`ConversationInputIntent`、transcript persistence 和 runtime 共同传递同一份选择；不得另建 UI 或 handler 私有缓存。
- runtime 在 turn admission 前冻结并校验本轮选择，应用会话选择、持久化并发布 `ModelSelected`，随后运行编辑后的 prompt。
- Core Runtime 是前台执行权、`branchGeneration` 和 canonical `MessageHistory` 的唯一所有者；Bootstrap edit/retry 复用其 stop/idle 接口。`commitTurnRequestEntries` 是增量 history 提交入口，提交前核验捕获代次；工具结果在异步持久化前及返回后复核相同资格。旧消息的持久化身份不改写成新分支身份。

## 事件顺序

```text
Composer draft + ModelSelectionView
  -> 点击历史编辑提交
  -> 冻结完整 ModelSelection
  -> editUserQuery admission / canonical intent
  -> 目标与附件校验
  -> （必要时）停止活动轮
  -> （rewind 模式）安全恢复 workspace 文件
  -> conversation rewind
  -> runtime 应用并持久化本次 ModelSelection
  -> 发布 ModelSelected / TurnStarted
  -> 新文本按冻结选择执行
  -> live snapshot / transcript / 后续提交读取同一选择
```

Desktop continuous 与 mobile web-remote-replayable 都必须遵循同一命令顺序和 intent 字段；relay/transport 只转发，不拥有模型选择或编辑队列。

```mermaid
sequenceDiagram
  participant C as Desktop continuous / Mobile replayable
  participant H as Bootstrap edit/retry
  participant R as Core foreground owner
  participant B as Bash / tool result
  participant M as Core MessageHistory
  C->>H: 单命令 admission（原 commandId / CAS / owner-lease）
  H->>H: 校验历史目标、正文、附件及引用
  H->>R: stopActiveForegroundExecution + 等待 idle/finalization
  R->>B: 取消旧轮，等待工具收尾
  B-->>M: 同代取消结果闭合旧调用
  R-->>H: 旧执行完全释放
  H->>R: rewind，推进 branchGeneration，重建历史
  R->>M: 新分支历史
  H->>R: 按冻结 intent 启动新轮
  B-->>R: 额外迟到的旧代结果
  R->>R: 拒绝过期写入，按 turn cancellation 收口
```

## 失败语义

- 目标过期、CAS stale 或 command 被拒绝时，不修改编辑行的历史事实；UI 按既有 ACK/recovery 处理。
- 附件映射失败发生在 rewind 前；文件 rewind preview 不安全、存在 ignored 文件或无法应用时返回 blocked preview，不提交 conversation rewind，也不应用模型选择。
- runtime 无法解析当前 provider/model/options 时，编辑提交失败，历史 rewind 已发生时沿用现有 runtime 的失败/错误投影；不得自动改用旧模型或另发第二个 edit command。
- ACK duplicate 仍按原 command 幂等边界处理；重放不会再次产生不同模型选择或重复运行。
- 停止或等待 idle 失败时，编辑/重试失败，不执行 rewind 或启动新 prompt；等待超时只报告失败，不能视作工具已经结束。
- 历史提交代次不匹配时沿既有 turn cancellation 语义退出，不重试供应商、不补造 tool call、不删除或移动其他分支记录。此改动无需数据库迁移、wire schema 变化或修改已有历史；冷恢复仍沿现有 active branch selector 和持久 `branchGeneration`。

## 验收

- 主会话从供应商 A/模型 A 切到供应商 B/模型 B（含非默认 reasoning/speed），打开历史会话最后一条用户消息编辑并提交；单个 `editUserQuery` payload 带完整 B 选择，新轮按 B 执行并发布对应模型投影。
- 编辑提交前再次修改 Composer 选择时，只使用最后一次已校验选择；提交后的改选不影响已提交编辑。
- 模型选择目录 loading/error 或选项非法时，编辑命令不发出，行内文本和附件草稿仍保留。
- 旧 edit payload 无 `modelSelection` 仍成功，并复用 canonical 历史选择；`retryTurn` 仍复用原轮选择。
- preserve/rewind、附件显式 `[]`、空输入、latest-only、stale/duplicate 与冷恢复行为保持既有验收结果。
- live projection 与冷恢复 transcript 均保留编辑新轮的完整 modelSelection options，后续普通发送使用该已接受选择。
- Core-only 活动 prompt（无 Bootstrap controller）运行中提交 edit/retry：先 stop；用可控 barrier 延迟 Bash 取消收尾；即使 execution ID 已释放但 finalization 未结束，也不能 rewind、启动新 prompt。释放 barrier 后按顺序重建历史并且只重发一次。
- Bash 的取消结果在 rewind 后迟到，及结果持久化期间发生代次切换：旧结果不得进入 canonical/turn-local history，不触发 checkpoint、capability exposure、follow-up 或新分支结果广播。新分支的新 tool call/result 仍可正常成对提交。
- 普通 Stop 不切分支时，并行 sibling 的取消结果全部保留且顺序闭合，不能因 signal 已取消而丢弃结果。
- Desktop `desktop-continuous` 与手机 `web-remote-replayable` 以同一命令执行上述编辑场景；非法/过期目标和失效引用在 preempt 前拒绝，既有 CAS、重放幂等与跨 Host owner/lease 防护保留。
