# Agent 执行效率：首批实施规格

## 已批准范围

本规格落实执行提示/范围读取、单文件批量 Edit，以及低成本来源统计。方案背景见 [agent-execution-efficiency-plan.md](agent-execution-efficiency-plan.md)。保留其他本地改动，供应商配置、模型推理档位、记忆与自动历史召回均不改变，不执行 Agent 自动回收。真实 API 验证另行确认。

## 一、执行指导

- 默认行为指导采用问题驱动的局部调查：先确认影响面、状态所有者与已有验证，再补对应规格、测试和实现；有足够证据就执行，不为展示了解程度而扩大阅读。
- 已知独立的工具调用可在同一响应声明；写入、审批、交互及依赖顺序继续由原 executor/scheduler 决定，不鼓励同文件并行修改。
- Read 的说明与 offset/limit 字段统一建议先定位再范围读取。短文件、需要完整上下文、用户明确要求时仍可全文读取，默认行数与输出上限不变。
- 已在当前上下文提供的事实/技能不重复读取；事实失效、版本改变、工作区变化或证据缺失时允许补读。无永久“已读”缓存，不新增任务分类模型请求或调用次数硬停止。
- Skill 的适用性要求保留：用户显式要求或操作所必需的技能在该操作前加载；可先给一句简短进度说明。阶段技能在进入对应操作前加载，基础治理先于其约束的改动；不擅自删减技能正文。
- 修改规格与测试后才进入实现；同文件已确定修改应合并表达，错误调查和新证据允许后续编辑。

## 二、单文件批量 Edit 契约

1. 保留 `file_path`、`old_string`、`new_string` 和 `replace_all`。新增可选 `additional_edits`，其中 1–31 个额外替换，每项仍是 old_string/new_string/replace_all，按顺序对暂存文本执行。省略数组为原单替换；批量总计至多 32 项。
2. 批量输入中路径与所有 old/new 字符串的 UTF-8 总量最多 1 MiB，仅对新批量格式设此边界；现有合法单替换限制不变。未知字段、空数组、无效布尔值及超限在访问文件前拒绝，不静默忽略批量参数。
3. 每项沿用现有匹配器、引号/换行处理、唯一匹配、replace_all 和无变化校验。失败沿用原数值错误码；批量 handler 返回零基 `failedEditIndex`，可读错误标识第几项。失败项不得留下前序部分写入。
4. 路径、ReadFileState、partial view、stale、取消、权限及原 Memory 校验保留。显式 range Read 可以编辑，token 截断的 partial view 继续拒绝。原版本只能支持一次完整提交，不用多次底层写入模拟原子性。
5. 文件缺失/空文件的首项创建语义继续原规则；批量后项也在暂存内容上替换。提交仅调用原 FileSystemPort 的 `atomic` + `expectedRevision` 或 `expectedMissing`。同一文件提交一次，更新一次读状态与完整 structuredPatch；不同文件不承诺事务。
6. 成功 output 增加可选 `appliedEdits`（2–32），旧输出字段保持；模型回执继续简短并说明无需回读。原 display 从完整 structuredPatch 生成，Desktop/Web/手机/TUI 不只展示第一项 old/new。
7. 新参数由当前 Runtime 的 input schema 公布，原请求冻结、注册版本/审批重判保持；完成结果冷恢复只重放结果，不重新执行。未执行的批量输入不能向缺少该 schema 的 Runtime 降级。实际旧二进制本身无法被本次修改修复，此限制在验证报告中明确。

契约示例：

```json
{
  "file_path": "/workspace/labels.ts",
  "old_string": "first",
  "new_string": "FIRST",
  "additional_edits": [{ "old_string": "last", "new_string": "LAST" }]
}
```

```mermaid
sequenceDiagram
    participant M as 模型的一条单文件 Edit
    participant E as 原 executor 与 Edit handler
    participant F as 原 ReadFileState / FileSystemPort
    participant H as 原历史与事件 owner
    M->>E: 首项及 additional_edits
    E->>E: schema / 权限 / 取消检查
    E->>F: 核验读取版本
    E->>E: 在暂存文本上按序计算全部替换
    alt 任一项失败
      E-->>M: 原错误码与失败项，零提交
    else 全部成功
      E->>F: 一次 atomic CAS 提交
      F-->>E: 新 revision 或 stale 错误
      E->>H: 原完成事件、完整 diff 与简短回执
    end
```

## 三、低成本来源统计

- ContextBuilder 继续拥有前缀 sections；仅增加用户指令/记忆索引的字符贡献元数据，不拆改其实际提示内容。Runtime 从原 sections、provider 合并前的当前 requestEntries 冻结快照与工具名派生统计，排除已标记 provider-hidden 的附件；不增加 accepted queue、缓存或持久化业务状态。
- 类别为基础提示、用户指令、记忆指南、记忆索引、技能目录、项目记忆召回、自动历史召回、Skill 正文、Read、Bash、Edit/Write 回执、其他工具及对话文本。统计模型可见文本字符，媒体负载不解码；不当作精确分项 token/HTTP 字节，也不把召回片段的再次携带计作再次检索。
- 每次真实模型步骤的现有 info 事件附加一份有界数字统计；使用固定类别，不携带文件路径、技能名称、提示正文、凭据或内部地址。section 的既有 chars 可直接复用，字符串仅取 length；不新增文件/网络 IO、意图分类或摘要模型请求。
- 记录当前请求步骤数、历史中的写工具调用数、批量声明的替换项数及同一声明 selector/path 的重复单处 Edit 次数。后者是意图统计，不推断真实文件身份、不用于执行去重。并发、重试、流式 continuation 只读取各自冻结的请求边界，不改变原输入或消息归属。
- 记忆/历史仍由原函数执行，启用条件、once-per-turn、覆盖层、compact、工作区身份隔离及记忆写入均不调整。更早压缩、技能缓存、记忆排序和新发现接口不属于本次实施。

## 四、验收与验证

- 提示/契约测试覆盖进度提示与技能加载顺序、范围/全文阅读边界，保留硬约束优先级。
- Edit 测试覆盖旧单替换、连续替换、replace_all、模糊匹配、第二项失败零提交、批量上限、单文件仅一次 CAS、创建竞争、token partial 拒绝、range 接受、取消、外部改动、原 Memory stamping、schema 三种供应商投影及可选参数。
- 通过原 executor 验证权限拒绝与审批期间版本变化；通过原 result display 与持久化/冷恢复验证所有 diff hunks 均保留。覆盖 desktop-continuous / web-remote-replayable 与流式/批次模式；浏览器 1280/390 宽度验证完整 diff 和切走/切回，不调用真实 API。
- 来源统计测试校验类别、合并前缀拆分、重复携带不重复累加、纯函数不改原消息、媒体不扫描、只记录有界数字，原召回 13 项和相关恢复/技能回归继续通过。
- 根与 CLI typecheck/lint、格式、架构检查报告真实结果；现有告警与未验证的真实性能单独说明。真实 API、真实模型是否主动批量编辑、端到端延迟与 RSS 收益均不能由本地假模型测试推导。

## 五、实施与验证记录（2026-10-28）

- 第一、二阶段与低成本来源统计已完成；提示正文改变仅限批准的执行指导、Read/Skill/Edit 说明。记忆索引与用户指令原内容不变，只增加计数字段；项目记忆及自动历史召回实现和预算未调整。
- 125 项本地测试通过，含原召回 13 项；另有浏览器回归 3 项通过，覆盖 1280px、390px、两处 diff 及切走/切回。真实 Read → 一次批量 Edit → 持久化 → 冷恢复在两种交付语义与流式/批次组合下通过；TUI 完整 hunk 和三种供应商 schema/Responses 选项也已验证。
- 根 `pnpm typecheck`、`pnpm lint`、`pnpm fmt:check` 通过；CLI `typecheck`（27 tasks）、`lint`（14 tasks）、`format:check` 通过。验证期间修正了合并后 sourceEntries 可含 undefined、Runtime 附件来源范围更宽这两处类型/统计边界，最终检查通过。CLI 仍有 registry.ts 的既有 no-useless-fallback-in-spread warning，以及嵌套 Node/lockfile workspace 告警；未改工具链与锁文件。
- 架构检查 violations=0、new=0。图中 123 个节点唯一，187 条边端点与 rank 有效，新增能力 5 个源码路径/符号已验证；业务状态所有者保持原 Runtime/MessageHistory/FileSystemPort。
- 来源统计纯函数的离线微基准：400 条文本结果、累计 800 万字符引用，1000 次调用 median 约 0.007ms、P95 约 0.013ms；未进行文本 tokenization、媒体解码、网络或模型调用。这仅说明该夹具下计数开销，不含日志写入，也不是端到端提速证明。
- 为保持职责和行数边界，原大 Edit 文件拆为匹配规划、文件访问校验和一次提交模块，原匹配、CAS 与记忆 stamping 复用；各新增模块及 Edit 入口均少于 400 行，turn-loop 也保持在 400 行以内。
- 原四个已修改构建产物的内容哈希保持；已有项目编辑 UI/测试/spec 改动未改写、未纳入本次提交。供应商、推理档位与配置未改，Agent 未回收，没有真实 API 测试或桌面安装包生成。
- 需要重新构建、安装并重新启动应用，新的 Runtime 才会提供批量 schema 与提示词；无新增开关。旧二进制不会被热补丁修复，本轮未执行跨版本旧二进制回放。真实模型遵循率、实际完成时间与 RSS 改善仍待用户确认后的对照验证。

## 第七轮规划工具调用

进入计划模式立即切换到只读规划。实施审批由 ExitPlanMode 提交完整计划时发起。工具说明区分需要讨论方案的任务、已明确方案的实施任务和只读调研。TodoWrite 使用完整列表替换当前待办，并允许实际并行的工作同时进行。

```text
TodoWrite 入队 → 展示工具调用 → SessionStore 提交 → 成功结果 → 更新当前计划和目标轮次
                                          └→ 模型得到当前清单，历史分组仅收录完成的写入
```

桌面连续流和手机回放使用同一提交事实。待审批、执行失败和取消的调用保留工具历史，当前计划沿用最后一次成功结果。成功写入空列表会清空当前计划。模型回执使用已写入的当前清单，保留读取旧结果的兼容性。

### 长会话压缩与已审批计划

压缩提交阶段可附加工作区内已审批的完整计划文件。文件缺失、无读取权限、文件类型变化、读取超限或普通文件 IO 失败时，沿用已生成的摘要完成提交。截断文件不能作为完整审批内容重新加入上下文。文件缺失属正常情况，其他已知读失败只记录原因码。用户取消、读接口契约异常或摘要持久化失败仍终止提交，保留原会话历史。

```text
模型返回摘要 → 尝试读取计划附件 → 完整可读时附加、文件不可用时略过
                                → 持久化摘要成功 → 发布压缩边界 → 替换历史
                                → 取消或持久化失败 → 保留原历史
```
