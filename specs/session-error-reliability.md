# 会话错误收集与辅助调用可靠性

## 2026-11-01：只读调查结论

调查本机一个长会话的 CLI 结构化日志、Desktop 日志和保留的 model-io，按 request/turn 去重，不能把不同层的 error 行数当作独立故障数。此文只保留脱敏计数，不复制用户正文、路径、会话标识或响应原文。

日志截止北京时间 14:18，关联 CLI 记录 8044 条；error 16 条分别为 9 条工具、4 条模型取消、3 条 turn 取消，不代表 16 次系统故障。

| 类别          | 证据与判定                                                                                                                  | 处理边界                                                                                     |
| ------------- | --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| 自动记忆提取  | 5 次 generation `output_truncated`；模型均返回 `length`，输出约 4096 tokens，其中两次全为推理、正文为空                     | 增加自动提取的有界输出空间；不采纳部分 JSON，不重试历史请求                                  |
| 自动 Git 审核 | Desktop 6 次未生成；仍保留的 3 对审核/纪要响应均为完整 `stop`，正文校验通过，协议校验均拒绝 `usage.cacheReadTokensReported` | 补齐协议已存在的计量证据字段，不放宽未知字段、候选或提交权限校验                             |
| 正常取消      | 4 次模型取消来自编辑输入、立即切模型或立即发送；其中 3 次 turn 结束被记录为 error                                           | 日志使用 cancelled/info；真实模型故障仍 warn/error，取消不重试                               |
| 工具约束      | 9 次工具失败：读前写/过期写 4，路径缺失 2，Git remote 变更 1，workflow 边界缺失 1，搜索满载 1                               | 保留并发资源、读写版本、账号和转录边界保护；不能自动读取后重写、覆盖账号或伪造 workflow 边界 |
| 路由反馈      | 1 次取消后反馈 HTTP 409                                                                                                     | 缺少服务端 owner/lease 证据，不能认定客户端可释放预留；保留保守保护                          |

model-io 已发生一次 64 MiB 大小限制重置，只保留后半段 208 条请求记录；辅助记忆请求按原有隐私策略不记录原文。因此历史全部审核的响应形状、反馈 409 的服务端原因不能从当前材料恢复。

## 产品规则、所有者与接口

- `ModelUsage` / adapter 仍拥有供应商计量归一化；`lcodeWorkspaceGenerateTextResultSchema` 必须严格接受同一结果的 `cacheReadTokensReported?: boolean` 和 `cacheWriteTokensReported?: boolean`。缺失保持缺失，false 不等同于缓存命中数为零；未知字段和错误类型仍拒绝。旧 CLI 不带新字段仍兼容。通过同一 Host 服务向 Desktop 和手机提供结果，不新增队列或缓存。
- Runtime 仍独占成功轮后的学习调度、取消和 cursor；SessionStore 提供固定完成边界，ProjectMemory 独占核验后 CAS。详见 [记忆提取预算规范](workspace-memory-extraction-reliability.md)。
- 日志只消费既有结构化取消类型/原因，不根据自由文本判断。Model adapter、Core network logger、turn outcome 和 V4 prompt 收尾对正常取消使用 info/status=cancelled；取消的 retry decision 使用 debug，不能把它计作网络重试。真实失败的事件、severity、重试和 owner/lease 处理不变。iterator 清理的独立异常仍保留 warn，不因为发生在取消后就吞掉。

```mermaid
sequenceDiagram
  participant R as Runtime / 单一学习调度 owner
  participant M as Model adapter / 用量归一化 owner
  participant H as Host / 严格协议边界
  participant G as GitService / 冻结审核 owner
  participant U as Desktop continuous 或手机 replayable
  R->>M: 有界生成，再独立核验（固定成功轮证据）
  M-->>R: 完整响应或明确截断；不自动补请求
  G->>H: 原辅助生成请求
  H->>M: 原 admission / owner / lease
  M-->>H: text + finishReason + usage/报告证据
  H-->>G: 同一严格结果契约
  G->>G: 候选校验 + 冻结版本校验
  G-->>U: 审核或明确失败；提交仍走用户授权
  Note over R,M: 正常取消记录 info/cancelled，真实失败保持错误语义
```

## 验收

1. 先在旧实现复现：两种缓存报告 boolean 的组合、旧结果无字段、非法字段；真实 adapter 归一化用量经 shared schema 后，完整审核/纪要进入原 Git 解析，不多发模型请求。
2. 自动记忆生成可容纳超过旧 4096 的推理及 JSON，核验超过旧 2048；仍遵守模型输出/context 上限、最多一次生成和一次核验、最低公开推理档、空工具集。小模型、截断、非法来源、CAS 和取消边界回归。
3. 取消维持原 status sink 和 TurnComplete(cancelled)，无重试，无 error；真实失败仍有 warn/error。日志不增加正文或原始 abort reason。
4. 执行针对性测试、根及 CLI typecheck/lint、架构和修改文件格式检查。真实日志只读重放，不调用真实模型、不修改用户记忆或安装版。

## 实施验证

- 缺陷回归先在旧实现失败：缓存报告协议、超出旧预算的生成、正常取消 severity 均复现。后续整组记忆测试中 6 项旧预算断言按新规格更新；最终 318 项记忆/真实 SQLite/Runtime/CAS、模型事件顺序与协议测试全部通过。
- 另有 26 项真实临时 Git 仓库、审核解析及 V4 prompt 回归全部通过：包含 105 个文件、冻结/过期保护、真实分组提交与幂等，以及取消后收尾；模型为可控夹具，不操作用户仓库。
- 保留的 6 份真实审核/纪要响应只读重放，修复前全部被协议拒绝，修复后全部通过协议和原 Git 正文校验；模型调用及用户数据写入均为零。
- 根 `pnpm typecheck`、`pnpm lint` 通过；CLI `pnpm --dir apps/lcode-cli typecheck`（27 任务）及 `lint`（14 任务）退出码为 0。CLI 保留两条既有警告：`tool/registry.ts` 的空 spread fallback、`background-compact-durable.integration.test.ts` 的可选链；Turbo 仍有既有 workspace lockfile 闭包提示，本次未改依赖。
- 最终测试通过 `pnpm exec node` 使用仓库固定的 Node 24.21.0。架构检查 0 violations / 0 baseline / 0 new；修改文件格式和 `git diff --check` 通过。模块为 `shared`、`services`（仅 Git 集成测试）、`lcode-cli`，状态 owner、admission 和交付时序未变。
- 本轮修改源码及测试，未替换安装版；需新构建启动后生效。自动记忆的最大输出空间增加，仍按模型能力截小且不新增请求；未进行付费模型、macOS/Linux 或手机实机回归，不保证供应商永不截断。独立核验、来源检查及 CAS 保持严格拒绝规则。
