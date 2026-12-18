# X09：活跃视觉窗口重复图片内容哈希去重与大表格/长重复块 Microcompact 压缩

## 1. 背景与定位

- **来源候选**：`specs/upstream-absorption-2026-12-18-candidates.md` 中的 **`X09`**（吸收 `magpie-squeeze` / `magpie-compress-core` 思路，原生融入 LCode 现有 `media-sliding-window.ts` 与 `compact/` 体系）。
- **核心边界（严格保护 KV-Cache 前缀稳定性）**：
  - 重复图片去重仅作用于发送前 `projectMessagesForMediaBudget` 投影层，不篡改持久化会话原文。
  - 大表格与超长重复块压缩仅作用于 **microcompact 触发边界**（`toolResultPreview` / `squeezeLargeTablesAndRepetitiveBlocks`），绝不改写近期活跃未压缩的工具结果，保护 prompt KV-Cache 前缀命中率。

## 2. 详细规则

### 2.1 活跃视觉窗口内重复图片内容哈希去重

- **落点**：`apps/lcode-cli/packages/core/src/runtime/helpers/media-sliding-window.ts` & `media-budget.ts`。
- **规则**：
  1. 为每个图片/媒体块计算基于 `dataUrl` 原字节的 SHA-256 摘要（取前 12 位 hex 作为短指纹 `contentHash`）。
  2. `planSlidingWindowMediaRetention` 先登记当前受保护的最新用户轮次（`protectedMedia`）的 `contentHash`；随后按从新到旧遍历活跃视觉窗口内的历史媒体块：
     - 若某历史媒体块的 `contentHash` 已在更新的保留块中出现，则不占用 `maxHistoricalMediaBytes` 与 `maxRetainedHistoricalMedia` 名额，将该块记入 `deduplicatedHashByKey` 并从 `retainedKeys` 排除；
     - 若历史块为全新内容且在预算内，则正常保留并登记其 `contentHash`。
  3. `projectContent` 投影该重复块时，输出语义明确的低开销文本占位符：
     `[Duplicate media deduplicated (sha256=<hash>, mediaType=<type>, source=<source>); identical media already retained in a newer turn of the active visual window]`。
  4. 同样保护同一历史消息内重复附带的两张完全相同图片（保留较新/首张，其余去重）；受保护最新用户消息本身保持既有保护语义（除非同条消息内完全重复且超出单次预算前不破坏单图测试）。

### 2.2 大表格与超长重复块 Microcompact 压缩

- **落点**：`apps/lcode-cli/packages/core/src/compact/block-squeeze.ts`（新文件）、`tool-result-folding.ts`、`compact/index.ts`。
- **规则（纯函数、确定性、O(N) 线性扫描、零回溯正则）**：
  1. **Markdown / 管道大表格折叠**：连续 >= 12 行 `| ... |` 表格（含表头+分隔线）时，保留表头、分隔线、前 5 行数据 + `[… N table rows omitted …]` + 最后 2 行数据。
  2. **连续重复行块折叠**：连续 >= 4 行经轻度规范化（忽略时间戳/毫秒数字/行号前缀）相同的日志或输出行，折叠为首行 + `[… repeated N more times …]`；单行超长噪音行（> 600 字符）按首尾裁剪。
  3. 仅当压缩后字符数严格小于原文时才应用压缩（绝不负优化）；接入 `toolResultPreview` 作为非 JSON 大文本折叠前的结构化预压缩步骤，使保留下来的 1,000 字符预览能完整呈现表头/尾行与去重后的真实错误信息。

## 3. 验收场景

1. 连续多轮在活跃视觉窗口内包含 2 张以上完全相同截图时，仅最新保留 1 份完整 `dataUrl`，较早重复块替换为含 `sha256` 的去重占位符且不挤占其他不同截图的视觉窗口配额；既有 `media-budget` 测试全通过。
2. 80 行 Markdown 表格经 `squeezeLargeTablesAndRepetitiveBlocks` 折叠后保留表头、分隔线、前 5 行、省略行数统计与末 2 行，字符数大幅缩减。
3. 50 行仅时间戳不同的重复警告日志折叠为首行 + `[… repeated 49 more times …]`，紧随其后的真实报错行完整保留在 microcompact 预览内。
4. 全仓 `architecture:check --changed`、`pnpm lint`、`pnpm typecheck` 通过。
