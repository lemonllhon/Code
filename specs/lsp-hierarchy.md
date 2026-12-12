# LSP 直接层级与影响范围

沿用[语义导航](lsp-navigation.md)的只读 `LSP` 工具、目标成员、根信任及 `LspQuery → LspResult` 契约。示例：`{"operation":"incomingCalls","file_path":"src/service.ts","line":3,"character":17}`。工具位置和结果为 1 基 UTF-16，端口和服务端请求为 0 基。不新增配置、存储、跨请求句柄或写入权限，不迁移历史查询。

## 归属与时序

```text
既有权限与 owner/callId → 目标 LspManager 按槽位串行，读源文件、initialize、didOpen
  → 同一连接、同一文档版本和同一取消期限内
    ├─ prepareCallHierarchy / prepareTypeHierarchy → 对合规的候选各查一层
    └─ impact → references（含声明）→ 有能力时 implementation
  → didClose，复核源文件与代次 → 一次有界结果 → 桌面连续投递 / 手机快照重放
```

`LspManager` 独占连接、版本、失效和重试。适配器只保存本次查询的候选与去重集合，不递归、跨调用缓存或重放 RPC。取消后不再发下一请求，迟到或过期结果丢弃。超时、服务器错误与协议错误沿原路径上报，不转成空结果。

## 操作与边界

- `incomingCalls` / `outgoingCalls` 只用 `callHierarchyProvider`，分别返回 `from` 调用者（`caller`）和 `to` 被调者（`callee`）。`supertypes` / `subtypes` 只用 `typeHierarchyProvider`，返回直接父类型（`supertype`）或子类型（`subtype`）。使用 `selectionRange` 定位符号，非调用点或整个函数；可在返回位置另发查询深入。相同符号位置只展开一次，直接自递归只返回一条，不自动追踪环。
- 仅将经过根内可读检查的 prepare 项原样交还同一服务端。输出白名单为相对 `file_path`、`range`、`relation` 和可选 `name`（最多 256 个 UTF-16 单元，不拆分字符对）；不返回路径式名称、绝对路径、`data`、`detail` 或服务端原始对象。
- `impact` 以 `referencesProvider` 为前提。按文件和起点合并 `reference` 与 `implementation`，同位置优先标记实现，按文件与位置排序。文件数由调用方从返回集投影；仅表示服务本次报告的范围，不推断传递影响或完整性。
- 必需能力未声明时返回 `unsupported_operation`，不执行猜测性请求。仅实现能力缺失时 `impact` 保留引用并标记 `partial/unsupported`。`null` 或空数组不代表能力缺失；格式错误报 `malformed_response`。根外、非文件、链接越界或不可读位置不输出、不计入 `omitted`，标记 `scope_filtered`。
- 每次层级最多检查 64 个 prepare 项，最多 8 个不同的直接展开请求。普通导航、层级与影响分析每次合计最多扫描 2,048 个原始结果项，包括重复和被过滤项；hover 数组也限制项数。超限标记 `partial/request_limit` 和 `truncated`，不检查尾部。已扫描的可读位置去重排序后最多 100 个、序列化最多 64 KiB；触发 `location_limit` 或 `output_limit` 时只保留完整位置。`omitted` 只统计已确认可读且未输出的唯一位置，不估算未扫描尾部。

## 验收

协议夹具检查两个方向的请求、能力缺失、空值、结构错误、环与重复、多候选、混入越界、取消、名称及位置预算、全重复超大响应和跨响应共享上限。临时项目用真实 TypeScript 服务验证跨文件调用和引用与实现合并，用可用的随包 clangd 验证直接类型层级；缺少资源时明确记录未验证项。不得修改真实用户配置或下载服务。
