# 生产日志问题治理：长工具续接、后台通知恢复、PDF/二进制读取与日志脱敏

## 背景与归类

对照用户生产运行日志与当前检出源码，区分三类现象：

1. **已在当前源码修复**：OAuth 驱动发包前 `timeout: connect` 触发 `unconfirmed` 与级联 `409 Previous tool acknowledgement outcome is uncertain`（见 `specs/oauth-local-plugins.md` 第 4、6 条）。
2. **既有安全/资源设计**：`lcode-execd` L2 Quiesce 保留 VFS 符号大纲缓存、按需 MCP 池启动期显示 `disconnected`、Rust `regex` 拒绝嵌套量词 ReDoS 正则。
3. **当前源码仍存在的 5 类根因缺陷（含同源排查）**：
   - **长耗时工具批次续接 `attempt=1` 误报 `409`**：工具批次实际等待/执行超过供应商挂起租约窗口（如工作流 `escalate`、长时 `Bash`、权限审批或 `AskUserQuestion`、系统休眠唤醒超过 5 分钟），`shouldAllowDetachedToolContinuation` 在 `attempt=1` 仍返回 `false`。`lemon-codex` 等 OAuth 驱动的 10 分钟 `pendingTurns` 租约已过期且收到未授权请求，立即返回不可重试的 `409 continuation_conflict`；无界重试子代理仅靠 `attempt=2` 侥幸绕过，主对话与有界子代理则直接 `turn.failed`。
   - **后台任务与子代理通知轮遭遇瞬态故障后静默丢弃并死锁工作流 `escalate`**：`runTaskNotificationBatch` 在持久化通知与发射消费事件后调用 `executeTurnCommand`，若该轮遭遇 `502`/`503`/`429`/网络闪断或瞬态 `409 continuation_conflict`，捕获异常并记录 `background_task.notification.batch_failed` 后直接退出。由于工作流 `escalate` 按设计不设超时，被静默丢弃的提问通知会导致子 actor 无限期挂起（实测数小时）直至人工干预；`subagent-message` 外层执行存在同类静默丢弃。
   - **非原生 PDF 模型调用 `Read` 读 `.pdf` 与文件工具遇二进制文件泄漏裸 `FileSystemPortError`**：
     - 仅支持图片而不支持原生 `application/pdf` 的视觉模型（如 Codex/OpenAI/Cursor 等）被 `supportsPdfForExecution` 拦在 `readPdfFile` 之外，导致 `.pdf` 跌入文本读取并抛出裸 `FileSystemPortError("unsupported")`，尽管 `readPdfPages` 实际输出的是模型可消费的 JPEG 图片块。
     - `Read` 未将 `FileSystemPortError(code === "unsupported")`（如 `.chm`、压缩/数据库/二进制文件）归入可恢复结构化工具错误；同类排查发现 `Edit`、`ApplyPatch`（已写 `\0` 检测但在读取前即抛 `unsupported`）、`Outline`（TS 回退路径）与 `Write`（覆盖前读取）均直接泄漏该裸异常。
   - **`Read` 显式范围超 25,000 token 提示失真**：当调用方已显式传入 `offset`/`limit`（例如读取压缩 HTML/JS/JSON）并触发 `read_output_too_many_tokens` 时，报错仍提示“不要读整文件，改用 offset 和 limit”，且未区分“多行范围过大需缩小 `limit`”与“单行本身超过 token 上限需改用 `Grep`/`Bash`”。
   - **`DefaultLogRedactor` 误脱敏安全数值诊断字段**：`read-text.ts` 报错上下文中的 `maxTokens` 被错误脱敏为 `"[Redacted]"`；全仓扫描确认 `timeToFirstTokenMs`、`avgTimeToFirstTokenMs`、`postMicrocompactTokenCount`、`reclaimableTokens`、`spentTokens`、`workingContextTokens`、`thresholdTokens` 等明确的非负有限数值计数/预算/耗时字段同样被通用 `/token/i` 规则误脱敏。

---

## 产品规则、唯一所有者与边界

| 领域                                          | 唯一所有者                                                                                                                                | 产品规则与不变量                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 长工具批次脱离续接授权                        | `RegularTurnLoopState`、`executeToolCallsForModelStep`、`shouldAllowDetachedToolContinuation`                                             | 1. `executeToolCallsForModelStep` 同时度量墙钟耗时（覆盖休眠/合盖）与单调时钟耗时，取较大值记入 `state.lastToolBatchDurationMs`。<br>2. `runModelBackedTurnStepImpl` 一次性消费并清空该字段（不跨步泄漏），传入 `shouldAllowDetachedToolContinuation`。<br>3. 当 `precedingToolBatchDurationMs >= 5 * 60_000`（5 分钟，低于 `lemon-codex`/`cursor` 10 分钟租约且对齐空闲池 5 分钟窗口）时，允许 `attempt=1` 声明 `allowDetachedToolContinuation: true`；低于 5 分钟的常规实时工具续接首发仍严格返回 `false` 保持 fail-closed 409。若旧租约仍存活，驱动与 `PluginWorkerTransport` 仍优先复用热会话。                                                                                                                                                                                                                                                                                                                                                                                |
| 后台通知与子代理消息轮瞬态恢复                | `runtime-command-execution.ts`、`runtime-command-retry.ts`、`RuntimeCommandQueue`                                                         | 1. `persistBackgroundTaskNotificationBatch` 与 `persistSubagentMessageCommand` 仍严格只执行一次，不重复写入 `SessionStore`、不重复追加 `messageHistory`、不重复发射 `BackgroundTaskResultConsumed`。<br>2. 后续 `executeTurnCommand` 仅对**可恢复瞬态上游故障**（网络/超时/流空闲超时/`5xx`/`408`/可重试 `429` 或 `409 continuation_conflict`）执行有界退避重试（最多重试 `2` 次：普通瞬态 `[2s, 8s]`，`409` 冲突 `[5s, 32s]` 以越过 `30s` `unconfirmed` 保护窗），复用原 `recordedInputMessageId` 且保持 `skipInputRecord: true`。<br>3. 严禁重试：取消/`AbortError`、`shuttingDown`、过期 `branchGeneration`、鉴权/配额耗尽/超上下文/非法请求/`400`/`401`/`403`/`404`/`422`、以及 `messageHistory` 末尾已落盘无工具调用的最终助手回复。<br>4. 退避等待期间通过 `RuntimeCommandQueue.subscribe` 事件驱动监听：一旦有用户 `prompt`、`control-only-turn` 入队或 `foregroundPromotionLease` 占锁，立即中止退避并让位给用户轮（用户轮自动看到已持久化的通知历史），绝不阻塞用户交互。 |
| `Read` PDF 视觉页读取与文件工具二进制错误收敛 | `read-pdf.ts`、`read.ts`、`read-text.ts`、`edit.ts`、`apply-patch-commit.ts`、`outline.ts`、`write.ts`、`contracts/src/tools/read-pdf.ts` | 1. 支持图片但不支持原生 PDF 的模型（`supportsImage === true && !supportsPdf`）在 `Read` 合约中暴露 `pages` 参数并说明需通过 `pages` 渲染为图片读取；所有 `.pdf` 请求均进入 `readPdfFile` 边界，绝不跌入文本读取。<br>2. 无 `pages` 参数且模型不支持原生 PDF 时：若支持图片，返回结构化 `PDF_NATIVE_UNSUPPORTED` 引导传入 `pages`（可附页数）或改用 `Bash` 提取文本；若既不支持 PDF 也不支持图片，返回结构化 `PDF_MODEL_UNSUPPORTED`。<br>3. `Read`/`Edit`/`Outline`/`Write` 遇到 `FileSystemPortError(code === "unsupported")` 统一封装为可恢复的 `CoreErrorType.ToolExecutionFailed`（带稳定 `code` 与明确下一步建议）；`ApplyPatch` 统一返回既有 `patchFailure(EditErrorCode.INVALID_PATH, ...)`。<br>4. `read-text.ts` 在显式 `offset`/`limit` 触发 `read_output_too_many_tokens` 时保持显式范围契约（不静默缩窗），根据“单行超限”与“多行范围超限”分别给出精确的缩小 `limit` 建议或 `Grep`/`Bash` 引导。                                                                        |
| CLI 日志脱敏安全数值白名单                    | `apps/lcode-cli/packages/adapters/src/logging/serialize.ts`                                                                               | 仅对显式白名单内的用量/预算/耗时/限额诊断键在值为有限非负数字（`typeof v === "number" && Number.isFinite(v) && v >= 0`）时放行原值；字符串、负数、`Infinity`/`NaN` 及任何凭据/路由/未知 `*token*` 字段继续强制脱敏为 `"[Redacted]"`。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

---

## 状态流转与时序

### 1. 后台通知轮瞬态故障有界恢复与用户抢占让位

```mermaid
sequenceDiagram
  participant Child as Workflow Actor / Subagent
  participant Queue as RuntimeCommandQueue
  participant Exec as runTaskNotificationBatch
  participant Store as SessionStore / MessageHistory
  participant Turn as executeTurnCommand (skipInputRecord=true)

  Child->>Queue: enqueue task-notification (escalate / completion)
  Queue->>Exec: dequeue batch
  Exec->>Store: persistBackgroundTaskNotificationBatch (仅执行 1 次)
  Exec->>Turn: attempt 0 (recordedInputMessageId, skipInputRecord=true)
  alt 遭遇瞬态故障 (5xx / network / 409 continuation_conflict)
    Turn-->>Exec: reject(coreError)
    Exec->>Exec: 校验未取消/未关闭/同代次/无待处理用户轮/末尾无终态助手回复
    Exec->>Queue: subscribe() + 等待有界退避 (普通 2s/8s, 409 5s/32s)
    alt 退避期间用户发送 prompt 或 Stop
      Queue-->>Exec: 事件唤醒 / AbortSignal
      Exec-->>Queue: 立即退出退避并让位（通知已在历史中）
    else 退避期满无抢占
      Exec->>Turn: retry attempt (isTurnEntryStep=true -> allowDetached=true)
      Turn-->>Exec: 成功完成并回复 escalate
    end
  end
```

### 2. 长耗时工具批次续接判定

```mermaid
flowchart LR
  Start[executeToolCallsForModelStep 开始] --> Measure[记录 wallMs 与 monoMs]
  Measure --> Done[工具批次结束: elapsed = max wallDiff, monoDiff]
  Done --> State[state.lastToolBatchDurationMs = elapsed]
  State --> Step[下一 modelStep 消费并清空该字段]
  Step --> Check{attempt=1 且 elapsed >= 5min?}
  Check -- 是 --> Allow[allowDetachedToolContinuation = true]
  Check -- 否 --> Strict[沿用既有严格条件, 常规 live attempt=1 仍 false]
  Allow --> Driver{驱动热租约仍存活?}
  Driver -- 存活 --> Reuse[继续复用热线程 / live epoch]
  Driver -- 已过期 --> Rebuild[校验完整历史并平滑冷重建, 避免 409]
```

---

## 验收场景

1. **长工具批次脱离续接**：`model-runtime-headers.test.ts` 验证 `precedingToolBatchDurationMs < 5min` 时常规实时 `attempt=1` 保持 `false`；`>= 5min` 时 `attempt=1` 返回 `true`，且非工具请求仍返回 `false`。
2. **后台通知瞬态恢复**：新增单元测试验证 `runTaskNotificationBatch` 与 `subagent-message` 在遭遇 `502`/网络/`409 continuation_conflict` 时：
   - 仅持久化 1 次用户通知消息与 `BackgroundTaskResultConsumed` 事件；
   - 自动按退避重试（仅明确的续接冲突使用 5s/32s 档位）并在恢复后成功完成；重试告警只记录分类和调度信息，不复制错误正文。
   - CLI 后台轮次不得仅凭 HTTP `409` 重放请求。派发不确定、已派发或票据过期由既有路由与票据机制处理，外层不得重新发起整轮请求，即使其外层错误标记为瞬态。
   - 遭遇 `AbortError`、`shuttingDown`、过期 `branchGeneration`、`auth_failed`/`invalid_request(400)`、末尾已有终态助手回复或退避期间新用户 `prompt` 入队时，绝不重试并立即让位。
3. **PDF 与二进制工具边界**：新增单元测试验证：
   - `supportsPdf: false, supportsImage: true` 模型暴露 `pages` 参数，带 `pages` 时成功渲染图片块，不带 `pages` 时返回结构化 `PDF_NATIVE_UNSUPPORTED`（不跌入文本读）；
   - `supportsPdf: false, supportsImage: false` 模型读 `.pdf` 返回结构化 `PDF_MODEL_UNSUPPORTED`；
   - `Read`/`Edit`/`Outline`/`Write` 遭遇 `FileSystemPortError(unsupported)` 返回可恢复 `ToolExecutionFailed`，`ApplyPatch` 返回 `patchFailure(INVALID_PATH)`；
   - `read-text.ts` 显式范围超 token 上限时分别覆盖“多行缩小 `limit` 建议”与“单行超限引导”。
4. **日志脱敏白名单**：`serialize-usage.test.ts` 验证 `maxTokens`、`timeToFirstTokenMs`、`avgTimeToFirstTokenMs`、`postMicrocompactTokenCount`、`spentTokens`、`workingContextTokens` 等有限非负数值原样保留，而字符串/负数/`Infinity` 以及 `routeToken`/`completionToken`/`accessToken`/`arbitraryToken` 保持 `"[Redacted]"`。
5. **构建与门禁**：完成 CLI、desktop-agent 与必要构建，并通过 `fmt:check`、`typecheck`、`lint`、`architecture:check --changed`、`verify:gates`、`licenses check` 与 `verify:pre-push`。
