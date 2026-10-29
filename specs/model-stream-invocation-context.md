# 模型流式迭代器创建时保持调用上下文

2026-10-29：用户确认统一修复 v3.22.0 后的供应商鉴权回归。供应商配置、推理档位、记忆、自动历史召回及 Agent 生命周期保持原规则；真实 API 另行确认。

## 原因与产品规则

ce453794 为所有 Model 添加原生压缩装饰器，含 native capability=unknown/unsupported 的模型。streamNativeWire 将实际 model.streamText 延后到 Symbol.asyncIterator 工厂内执行，而 runWithModelInvocationContext 仅在 run、next、return、throw 中恢复调用上下文，工厂本身在消费方上下文执行，Runner 创建请求时丢失鉴权刷新、准入、预算、追踪等字段。WorkBuddy OAuth 的异常发生在 HTTP 之前；普通 API Key 可继续执行但会丢失公共治理信息。

唯一 owner 仍是 contracts 的 modelInvocationStorage。原函数负责在返回的异步迭代对象的完整生命周期恢复捕获的上下文：创建迭代器、next、return、throw。不新增存储、全局 fallback、鉴权缓存或供应商特判，不改变模型请求类型。

```mermaid
sequenceDiagram
  participant R as Runtime 调用边界
  participant C as contracts / AsyncLocalStorage
  participant N as 原生压缩流式包装
  participant A as Adapter / Runner
  R->>C: 捕获本次调用上下文并返回流
  Note over R,C: 消费者可稍后、跨 await、在其他上下文消费
  R->>C: Symbol.asyncIterator()
  C->>N: 在原调用上下文创建迭代器
  N->>A: 创建实际流并冻结请求信息
  A-->>N: 原鉴权、准入、预算、追踪和状态出口
  R->>C: next / return / throw
  C->>N: 在同一捕获上下文消费和关闭
```

## 不变量与失败边界

- 仍然惰性创建迭代器，不提前请求鉴权或调用模型；每次获取迭代器均使用该次调用捕获的原上下文，不借用其他会话或消费方的凭据。
- 嵌套调用分别保持各层上下文；同时消费不同会话不可串用鉴权、请求归属或准入票据。所有者和 owner/lease 不变。
- 普通返回值、Promise、同步异常保持既有结果和身份；迭代器工厂/next/return/throw 异常原样传播，缺少 return/throw 时保留现有 fallback。
- abortSignal、messages、tools、模型选项沿原 ModelRequest 传递；取消、早停、异常仍由原 Runner 释放准入票据，不增加 HTTP、重试或额外模型调用。
- unknown/unsupported/supported 原生能力都经过同一上下文修复，不扩大原生压缩支持范围。非流式、原生 compact 与继续对话沿用原路径。
- Desktop continuous 与手机 replayable 继续使用同一 Runtime、同一状态出口；不修改事件协议或回放语义。
- 将公共上下文、Runner 和 Model 原生包装纳入既有 Agent 构建指纹，避免只看压缩源码标记而无法区分鉴权修复前后的产物。修订族保持 background-compaction-v2，源码指纹变化。

## 验收

1. contracts：惰性工厂在捕获上下文运行；next/return/throw、早停/抛错清理均同源；不同上下文并发、嵌套和绑定不串用；工厂异常身份不变。
2. 三协议 OpenAI Chat Completions / Responses / Anthropic Messages，覆盖静态 API Key、OAuth、智谱账号和绑定鉴权来源，generate/stream 均可完成本地 mock 请求；鉴权仅按原规则执行，准入与状态事件不丢失。
3. 同一装饰器三种能力状态下，鉴权、trace、modelCall、metadata、statusSink、准入、预算、切换及恢复字段完整；请求取消信号原样保留。
4. 流式取消、消费者早停和模型异常释放原票据；重试保持原预算和每 attempt 刷新，不把鉴权与状态错误静默吞掉。
5. 原生压缩、空闲候选、冷恢复、首发不等待与原文回查回归；统一验收入口包含新增用例。执行根 typecheck/lint、CLI 类型检查/Lint、格式、架构及构建指纹回归。

macOS/Linux 未原生实测时如实报告。所有模型使用本地合成配置和 mock，不读取用户真实供应商凭据，不调用真实 API。

## 实现与验证记录

- 修复仅在原 modelInvocationStorage 中恢复迭代器工厂上下文，保留惰性创建与原 next/return/throw 路径；没有修改供应商配置、端口选择、业务请求、准入 owner 或协议事件。
- 新增 46 项回归：contracts 生命周期/并发隔离 4 项，完整 Adapter/Runner 链路 39 项（含三协议 × 五类鉴权 × generate/stream 的 30 项），Runtime 嵌套治理层 2 项，构建指纹 1 项；纳入既有统一入口，同时加入既有鉴权、切换和事件顺序回归。
- `node scripts/test-context-compression.mjs` 共 181 项通过。清理测试夹具中的新增 Lint 告警后，受影响 Adapter 套件 39 项再次通过，Adapter 类型检查通过；不将两次执行重复计数。
- 根 typecheck/lint 通过；CLI typecheck 27/27、lint 14/14 通过。CLI 仅保留既有 `core/src/tool/registry.ts:169` 一项 no-useless-fallback-in-spread 告警，无新增告警。
- 根 fmt:check 全量 5230 个文件通过，本次 CLI 五个源码/测试文件格式检查通过。CLI 全量 format:check 未通过，报告未修改的 `bootstrap/src/lcode-protocol/worktree-execution.test.ts`、`worktree-execution.ts`、`worktree-independent-execution.test.ts` 三个文件；与 HEAD 比较无本轮差异，保持原样，不记为全仓格式通过。
- 架构检查 baseline=0/new=0；功能图补充公共上下文入口。工作区新鲜度检查通过，与 origin/main 同步。
- 早停夹具最初要求普通 main 立即关闭 provider 迭代器，与现有仅归还票据的规则不符；按既有语义修正断言。取消/模型失败仍验证 provider 关闭，未扩展或改变清理业务行为。
- 未生成生产安装包、未操作已安装应用、未调用真实 API；macOS/Linux 原生运行未测。用户重新构建、安装并重启后再验收真实供应商。
