# 上下文优化后续阶段实施规格

日期：2026-10-29。用户授权全面实施剩余方案；已有错误修复与通用压缩提交继续保留。

## 范围与不变量

补齐结构化折叠/精确去重、缓存与来源统计、原生压缩契约和链路、后台候选摘要，以及离线验证与基准工具。真实 API 调用继续需要用户另行确认，macOS/Linux 与真实手机未实测时明确报告。主动缓存写入、预热和独立缓存管理仍搁置；供应商配置、模型和推理档位、记忆、自动历史召回及 Agent 生命周期不变。

```mermaid
flowchart LR
  Runner[原 Runner 与协议 adapter] -->|usage 字段存在性与归属| Ledger[原用量账本]
  Ledger --> Projection[原 ProductProjection]
  Runner --> Projection
  Projection --> UI[桌面 continuous 与手机 replayable]
  Runtime[原会话 Runtime] --> Candidate[单个候选操作与前缀版本]
  Candidate -->|验证成功才提交| Store[原 SessionStore 与压缩边界]
  Store --> Runtime
```

## A 缓存统计与来源计量

1. 缓存数值与上报证据分离。供应商原始字段明确为零时保留零；SDK 归一化的无证据默认零不能被视为供应商明确上报。正数、缺失、无效字段与旧记录分开处理。
2. ProductProjection 派生可选的字段覆盖度：已上报、未上报、历史未知请求数和未知旧累计基线。沿用原会话统计范围和幂等事件序列，不建第二账本，不改累计 tokens 的定义。
3. snapshot/delta 可兼容缺少覆盖度的旧端。旧累计正数仍可作为已知下界展示；未知不能伪装成零。UI 只读现有投影，中英文、触摸详情和窄屏均可访问。
4. 来源统计补齐历史 reasoning、工具调用参数、工具定义、摘要和保留尾部。一个文本块只归入一个类别；不为统计解码媒体、不记录正文/凭据、不重复序列化整个上下文。
5. 参数/定义采用有界结构计量或复用既有序列化事实，方法与未知覆盖如实标记；不把字符估算当作供应商 tokens。

| ID  | 场景                                  | 断言                                 |
| --- | ------------------------------------- | ------------------------------------ |
| A01 | 三协议正数、明确零、缺失和 SDK 默认零 | 数值与证据一致，缺失无伪造写入       |
| A02 | 新旧记录混合、重复事件、冷恢复        | 覆盖度与原统计范围一致，累计不重记   |
| A03 | 无覆盖字段的旧 snapshot               | 正数为下界，零为未知，不假装完整上报 |
| A04 | 主轮/子轮与辅助记忆请求并发           | 沿用原范围，辅助调用不污染前台状态   |
| A05 | reasoning、参数、工具定义、摘要、尾部 | 来源不重复，不额外模型调用或媒体解码 |
| A06 | 中英文、窄屏触摸与键盘详情            | 未知/部分覆盖可见可访问，无横向溢出  |

## B 结构化折叠与精确去重

只处理已完成且可回查的旧工具结果；近期轮次、错误、媒体、当前待用内容与完整调用配对仍保护。大 JSON/搜索/日志按实际结构生成有界预览，原文引用保留完整内容。精确重复必须匹配工具、输入作用域、内容和适用文件版本；文件范围、版本、更正或否定变化不能被吞并。索引和比较量有上限，不使用全历史两两近似比较。

预览复制成独立的有界字符串，避免 V8 slice/rope 继续持有已归档的大原文；索引仅存在于本次折叠，不新增常驻缓存。

## C 原生压缩

能力以 supported/unsupported/unknown 表达，按实际协议、模型、endpoint、连接作用域与有效版本判断；未知不发付费探测。Model/adapter 的公开契约必须承载完整返回窗口、usage、来源范围和取消信号。所有操作进入原 Runner 准入/尝试/用量链，禁止 OAuth fetch 隐藏额外 POST。

Responses 原生窗口按完整返回项承载，不只保存 encrypted_content；Anthropic 原生块与 thinking 按实际版本规则处理。原始历史和可移植接续路径保留；账户/模型/供应商不兼容时由原路由所有者和 Runtime 选择可移植路径，不能暗改用户路由。保存、恢复与 scope 校验闭环后才可交付；未验证通道保持 unknown 并使用通用摘要。

自动能力的首批范围限定为官方直连 API、已知支持模型、单个静态 API key，按 provider 保存代次、endpoint、模型和凭据配置派生 scope hash。OAuth、第三方兼容地址、动态鉴权及多 key 路由保持 unknown；Chat Completions 为 unsupported。这些通道仍自动使用通用压缩，不发付费能力探测。原生请求复用 Runner 的一次 generate 操作，在实际传输 adapter 中转换该次请求及响应，不在 OAuth 插件额外 POST。完整返回窗口保存在既有 compaction JSON 边界，并从同一边界恢复。跨 scope 时从原 SessionStore 重建该原生边界之前的活动历史，再由普通压缩策略处理；不发送不兼容的密文，也不为每次原生压缩额外生成一份付费摘要。Anthropic 使用 compact-2026-09-04；签名块原样保存，system/tools/thinking 变化后不回放依赖旧前缀的尾部 thinking。

## D 后台候选

原生密文只属于模型续接，不作为记忆/历史检索正文。读取侧沿用原来的工作区、rewind、预算和排名规则，在遇到原生边界时使用原 SessionStore 中对应活动分支的可移植历史；不解析密文、不修改召回开关或触发条件，也不额外调用模型。一般摘要边界仍沿用原投影规则。

完整原生窗口仅保存在 SessionStore 的 compaction part；CompactBoundary 广播事件与产品快照不重复携带正文/密文，避免 stdio、replay 和 Renderer 扩大内存。原生 HTTP 200 但缺少完整窗口时仍由原 Runner 结算已上报 usage，然后拒绝候选，禁止把模型请求成功误当成压缩成功。

原 Runtime 最多持有一个候选，冻结被覆盖前缀的内容版本、分支身份、模型与能力。候选仅追加尾部时可在明确安全边界重组；rewind、覆盖范围编辑或不兼容切换时失效。取消和关闭所属 Runtime 取消候选，不自动复活任务。合法上下文不能因软预算候选未完成而阻塞首次发送。调用和失败预算明确，所有后台用量可归属，禁止每次工具输出或切回工作区就重复调用模型。

实现边界：成功主轮结束后，在工作预算的 80% 开始预计算；每个 Runtime 至多一个候选，两次启动至少间隔 5 分钟。下一前台轮开始即取消未完成的候选，不等待其结算；若尚未达到真实硬容量，可先发送一次，再在后续安全边界判断压缩。已完成候选只在分支、模型/选项与完整冻结前缀一致时激活。追加输入连同原保留尾部一起纳入持久化 preservedSegment；失败、取消或版本不匹配不提交 boundary。关闭时同步 abort，并登记仍可能访问 SessionStore 的结算工作。

后台沿用同一准入 owner，仅使用已有 tryAcquire 快路径；拿不到票或端口没有快路径时让出，不另建排队、不绕过并发限制。前台 CommandInbox 真正启动时即取消未完成候选。取消仍依赖原鉴权/传输释放链路，跨进程鉴权与真实网络的释放耗时需要实测，不承诺实际首发新增等待恒为零。

```mermaid
sequenceDiagram
  participant Inbox as 原 CommandInbox
  participant Runtime as 会话 Runtime
  participant Runner as 原 Runner / 准入 owner
  participant Store as 原 SessionStore
  Runtime->>Runner: 成功轮后，仅空闲票据，最多一次尝试
  Runner-->>Runtime: 候选结果与原 usage
  Inbox->>Runtime: 启动下一前台命令，取消未完成候选
  Runtime->>Runtime: 校验分支、模型、前缀，合并追加尾部
  Runtime->>Store: 保存 summary / preservedSegment / boundary
  Store-->>Runtime: 成功后替换 canonical history
```

## E 验证与发布边界

先运行定向 mock/协议/存储/恢复/交互测试，再执行根目录和 CLI 类型、Lint、格式与架构检查。离线基准区分请求体积、估算 tokens、CPU/分配开销与真实 API 体验，不用合成压缩率承诺实际成本或内存收益。构建/安装、真实模型质量、首字耗时、缓存摊销与跨平台实测分别记录，不能把未执行场景标为通过。

## 当前记录

2026-10-29 后续补齐以 [空闲压缩、持久候选与首次发送](background-compaction-first-send.md) 为准：冷恢复本地候选核验、空闲提前准备、容量安全首发不等待软预算摘要、持久化与构建指纹；下方记录为前一阶段执行结果，不代表本轮验证结果。

上述源码阶段已实现；本轮实际执行的验收依据如下，不把原方案的 69 项完整场景矩阵全部标为关闭。

| 范围               | 已执行证据                                                                                                                                                                         |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A 上报证据与覆盖度 | 三协议 generate/stream 的正数、明确零、缺失、别名与无效值；旧基线、辅助请求隔离和中英文缓存详情                                                                                    |
| B 折叠与来源       | 有界 JSON/日志预览、完整输入/版本/内容/写入世代去重、错误/媒体/近期保护、reasoning/参数/实际工具定义计量与不泄露正文                                                               |
| C 原生与恢复       | 两协议单次 SDK 请求的完整窗口和 usage；未知鉴权/地址/模型、多 key 和禁用 key 门禁；不完整窗口仍记已上报用量；SQLite 关闭重开；跨 scope 恢复、rewind 隔离和可读检索；事件不广播密文 |
| D 后台与首发       | 单候选、5 分钟间隔、追加/改写/分支/模型失效、取消后迟到结果丢弃、原准入快路径借票且不排队、无额外模型请求的激活与冷恢复                                                            |

- 源码回归完整套件共 202 项通过（42 个测试文件）。浏览器 E2E 5 项通过，包含桌面/窄屏重试隔离与错误恢复，以及状态栏的中英文、320/390/1280 宽度、七主题、触摸与键盘详情。
- 根目录 `pnpm typecheck`、`pnpm lint`；CLI `pnpm --dir apps/lcode-cli typecheck`（27 个任务）和 `lint`（14 个任务）均执行通过。CLI 原有 `tool/registry.ts:169` 一项 warning 保留，未冒充零 warning。外层固定 Node 24.21.0；CLI Turbo 内层仍提示本机 pnpm 使用 Node 24.14.1 及既有 lockfile workspace 图 warning，未修改工具链配置；定向源码测试与 core/adapters 的直接 tsc 使用固定 Node 24.21.0。
- 根与 CLI 格式检查、架构检查通过，架构基线/新增违规均为 0；feature graph 为 125 个节点、190 条关系，本能力 9 个代码 seed 已检查。新增逻辑拆在独立模块；沿用已有组装/rewind 的 max-lines 豁免和大类型声明，未展开无关重构。
- 离线命令：`node --import tsx scripts/bench-context-compression.mjs`。一次 20 轮合成样本的序列化工作集由 1,326,371 B 降为 151,401 B，清理 95 个旧结果；本地处理时长中位数 7.17 ms、P95 15.50 ms。它只衡量此样本的序列化体积与本地处理，不能外推真实 token、费用、任务质量、首字等待或 heap/RSS 收益。
- 未执行桌面打包/安装、真实 API、真实手机与 macOS/Linux 原生运行。真实接口支持、压缩质量、取消后鉴权/准入释放耗时、TTFT、计费和 RSS 仍待构建及用户确认后的真实验证。
- 不改变供应商配置、推理档位、记忆及自动历史召回的触发/预算/排名规则，不做 Agent 自动回收；主动缓存写入、预热和独立缓存管理继续搁置。

原生格式依据：[OpenAI Compaction](https://developers.openai.com/api/docs/guides/compaction)、[Claude on-demand compaction](https://platform.claude.com/docs/en/build-with-claude/compaction-on-demand)。当前 Responses 自动支持集保守限定为官方文档确认的 `gpt-6-astra`；其他未确认变体继续使用通用压缩。Anthropic 还要求同一主请求的实际工具定义快照，缺失时使用通用摘要。
