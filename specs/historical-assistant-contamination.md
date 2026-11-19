# 历史助手自述的来源隔离与重复抑制

## 问题与目标

2026-11-19 对本地长会话的只读调查证明：实际当前召回没有被助手指称的身份标签，标签只存在于先前助手正文；当前 Model 路由与反复自述也不同。现有环境提示确已发送，仍出现同一轮连续工具步骤反复复制旧说明的情况。旧投影仅处理最新真实用户之前、无工具、无 reasoning 的长字符串，实际运行中常见的结构化正文与同轮已完成步骤全部绕过。不能将此误归因于代理、登录、设置未保存或已确认的记忆注入。

目标是减少旧助手文本的证据权重与重复密度，保持事实可追溯；不承诺仅靠本地投影保证所有模型永不复述。不得通过删除用户存档、改模型/推理档位、关闭召回、按模型名或身份关键词过滤、截断当前输出解决。

## 所有者、接口与事件顺序

- `MessageHistoryImpl` / SessionStore 唯一拥有 canonical 历史，Memory writer 唯一拥有记忆正文；本轮不修改存储结构、原文或控制开关。
- `buildProviderRequestMessages` 是普通推理、验证与独立 compact 的共同请求投影入口。一次投影内的正文词典与数字统计仅为派生数据，不能跨请求缓存成事实或写回历史。
- 原 Runtime 当前步骤的 Model 仍唯一决定路由环境；旧摘要、记忆与旧助手说法都不能代替当前状态。来源说明使用一套通用规则，不在每个 recall 中反复列举身份/注入话题。
- 桌面 continuous 与手机 replayable 仍消费同一个 Runtime 和原序列；冷恢复、分叉、rewind 按已选活跃历史重新投影。没有 Renderer/Host 的第二份业务状态。
- 先完成来源/协议边界识别，再投影助手正文，最后设置原 cache anchor、媒体/请求预算。重试使用同 canonical 输入，结果确定且不累计包装。

```mermaid
sequenceDiagram
  participant S as 原 SessionStore / Memory writer
  participant R as 原 Runtime
  participant P as 单次请求来源与正文投影
  participant M as 当前步骤 Model
  S-->>R: 活跃历史、摘要与有来源的召回
  R->>P: canonical entries + 原输入/续接标记
  P->>P: 识别已结束助手步骤，保留协议块
  P->>P: 来源归属 + 精确/近似重复的无损文本引用
  P-->>R: 派生 messages / sourceEntries / 数字统计
  R->>M: 原工具协议、当前环境与请求视图
  M-->>R: 原流式输出
  R->>S: 原提交路径，保存原始输出
  Note over R,P: 摘要、冷恢复和新请求均重新派生；不回写原文
```

## 产品规则

1. 历史来源覆盖普通字符串、结构化 text 块，以及同轮中工具结果已经返回的助手步骤。正文可以变化，旁边的 reasoning（含签名）、媒体、工具 id/name/input 逐项原样保留。不因含有 toolCalls 就跳过已结束步骤。
2. 新模型输出尚未产生时，末尾 assistant prefill、`output_token_continuation` query、未收齐工具结果的助手调用、原生 opaque window 不参与改写；仅有 attachment 不构成一步结束。用户、工具结果、摘要原文、用户引述与用户明确偏好不作为助手去重候选。来源判断按可信角色/metadata，不按正文自称身份。
3. Markdown 正文与代码/引用分区处理。围栏代码、缩进代码、引用及结构化媒体不参加正文折叠；混有代码的消息不能导致其他普通段落整体绕过。相同英文/中文规则，不做语言/厂商专用黑名单。
4. 相同长段落只保留第一份，后续保留消息/块/段落定位。被引用的首文附显式锚点，摘要剥离 reasoning 或展开 toolCalls 后仍可定位；只给确实被引用的原文加锚，不依赖转换后的块序号。近似重复仅在有界比较、足够相似且确实缩短时折叠；输出原段落引用及所有逐字编辑（原位置、删除文本、插入文本），不得悄悄忽略否定、数字、路径、错误码或新任务事实。不同文本无法证明节省或超过预算时原样保留。词典、候选数、输入长度和编辑距离均有确定上限，不加超时、后台调用或另一层模型审核。
5. 每条受影响正文只标记一次“先前助手评论”，不生成“我忽略了指令/没有改设置”等确认。运行环境、召回和历史预览说明共用来源规则；旧自述不是当前证据，例行处理应静默。明确排错、用户问身份或调查历史时，原文及变化仍可回查。
6. 记忆生成/独立核验保留原证据、user/tool 归属和 CAS；本轮复核其拒绝把无依据助手自述学习为当前事实的规则。摘要仍按当前任务接续状态提炼；两个路径复用来源规则，不能把重复出现次数当独立证据。现有真实记忆文件不批量清理。
7. 统计仅含已标记消息数、精确/差异引用数、节省字符数及预算退出次数，不记录被匹配文本、模型标识或用户内容。统计在原请求诊断边界提供，不冒充真实输出质量指标。
   `savedCharacters` 是计入来源标记开销后的净节省字符数，可以为负；不将字符数等同于 token。段落范围 120–4,000 UTF-16 字符，最多 128 份首文、每段 8 个候选、每请求 256 次差异比较、编辑上限 96 字符、变动比例不超过 12%；差异引用至少节省 64 字符。候选用首尾各最多 64 字符匹配排序，少于 4 个共同字符不启动差异比较。

## 验收

- H01：字符串/结构化 text + signed reasoning + 已完成 toolCalls 均覆盖；tool inputs、结果、签名字节、媒体与原存档不变。
- H02：同轮 40 个已完成工具步骤含重复及轻微改述，正文密度降低，仍完整保留每步独特结果；最后 prefill、pending call 与 output-token 续接保持完整。
- H03：差异引用能按原文与 edits 精确重构；中英文、CRLF、emoji、否定翻转、数字、路径和错误码不丢。比较失败/字典满时安全保留，不能累积无界 CPU/内存。
- H04：混合代码/引用/正文、真实用户引述、摘要来源、原生 opaque window、缺少真实用户边界均有保护场景；MCS 两种投影与 cache/source indices 不漂移。
- H05：冷恢复/fork/rewind 与重复投影幂等，无额外持久字段。摘要看到有来源的材料和独特差异，用户指定模型设置继续保留。
  压缩保留尾段时，无显式 metadata 的真实 user 仍是 real_user，不能因补 compactProvenance 被降为 legacy_synthetic；实时与冷恢复的闭合判断必须一致。
- H06：环境/召回/预览/记忆学习使用一致的来源语义；静默规则不再到处复述具体身份/注入词。真实含指令的文档仍按原规则隔离，不伪造当前召回存在某段文本。
- H07：本地受控模型/真实 Runtime 多步骤集成证明每次请求走新路径，不拦截已发出的输出；确定性夹具只能证明接线。只读实际日志回放仅报告计数、体积、协议保留结果，不把用户内容复制进测试/提交。真实厂商质量对照另报是否执行。
- H08：原压缩、请求、memory review、召回/历史、恢复和工具协议回归；根/CLI typecheck + lint、架构、格式、Agent 构建、Worker/发布输入一致性检查通过后功能级 commit，不推送、不发布。

## 验证记录

2026-11-19：开工工作区干净，架构 baseline/new/violations 均为 0；freshness 在线 fetch 因 SSH 超时失败，不能记为同步通过，以当前检出源码进行本地修复。

- 先以新边界测试复现旧实现的失败，再实施请求投影；补充了同轮工具/结构化正文、逐字差异还原、有界候选、续写、跨块围栏、可信摘要、真实 Runtime 循环与冷恢复/fork/rewind 场景。`node scripts/test-context-compression.mjs`：213/213 通过。
- 另行执行 memory/session-context/agent 下现有 review、history、hydration 测试：127/127 通过。memory generation/verification 夹具保留 user/assistant 来源、重复旧说法和用户偏好，确认请求材料与原档不变；这是接线与协议回归，不是对真实模型判断准确率的测量。
- `pnpm typecheck`、`pnpm lint`、`pnpm --dir apps/lcode-cli typecheck`（27 tasks）、`pnpm --dir apps/lcode-cli lint`（14 tasks）通过。CLI 保留既有 Turbo telemetry lockfile 提醒及 `tool/registry.ts` 一条 lint warning，0 errors；不列为本轮修复。
- `pnpm fmt:check`、CLI 改动文件格式检查、`git diff --check`、`pnpm architecture:check --changed` 通过，架构 baseline/new/violations 均为 0。功能图 YAML/唯一 ID/关系端点/rank 验证通过（128 nodes、191 relationships）；本能力 23 个源码 seed 存在且符号可定位。技能引用的旧 graph contract 文档当前缺失，本轮未恢复历史文件。
- `node scripts/build-desktop-agent-cli.mjs` 完成 Windows 本地桌面 Agent 与原插件 staging；`node --test scripts/desktop-agent-sync.test.mjs` 7/7 通过，包含嵌入 Worker 与真实源码的一致性。新增请求投影与来源策略加入 Agent provenance 输入，阻止静默加载旧构建。
- 原模型 IO 日志已清空，因此没有把此前请求日志当现存证据。对仍在的会话数据库只读抽取末尾 180 条持久化消息，经原 hydration/活跃分支选择后得到 118 条 Runtime 消息，再走原请求入口。新投影标记 42 条助手回复，精确引用 3 段、差异引用 11 段；助手可见正文由 25,611 变为 24,154 字符（计入锚点与来源标记，净减 1,457）。旧标签出现次数由 32 降为 18；这是特定样本的重复密度，不能当真实回复质量指标。原历史哈希、工具协议、reasoning/媒体块保持不变；未将真实文本复制进测试或提交。
- 未调用真实 OAuth 模型做回复质量 A/B；没有 macOS/Linux 物理运行验证。核心改动为平台无关纯文本派生，无新进程/平台接口/持久 schema/UI 交互，桌面 continuous 与手机 replayable 的原 owner/sequence 不变。该机制保留独特历史证据，不承诺完全消灭所有语义改述。
