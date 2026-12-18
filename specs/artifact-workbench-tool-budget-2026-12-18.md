# U04：可批注 HTML/SVG 代码产物工作台与常驻工具 Schema 字节预算门禁

## 1. 背景与定位

- **来源候选**：`specs/upstream-absorption-2026-12-18-candidates.md` 中的 **`U04`**（吸收 Magpie `9d12a502a`、`c0da890a7`、`264eacafc`、`e24179c7a` 的 DOM 元素锚点批注回流、产物版本切换器与工具 Schema 字节回归门禁思路）。
- **LCode 边界（严格区别于 Magpie）**：
  - 坚决**不复制** Magpie `window.claude.use` 重型微型 PaaS 或服务端产物托管。
  - 直接复用 LCode 现有右侧 `PreviewPane` 与代码批注回流链路（`onSubmitCodeComment` -> `dispatchCodeCommentAddToChat`），支持本地文件及文本预览中的 `.svg` / `.html` / `.htm` / `.xhtml` 产物。
  - 兼顾桌面与手机 Web（320px 宽度不溢出、触控按钮不依赖悬停）。

## 2. 产品规则与状态所有者

### 2.1 可批注 HTML/SVG 沙箱工作台（Renderer UI）

- **唯一状态所有者**：`VisualArtifactWorkbench` 组件持有本地只读 UI 状态（当前预览版本索引 `selectedVersionIndex`、是否开启元素点选模式 `annotateMode`、当前选中的元素锚点 `pendingAnchor`、批注草稿 `commentDraft`）及按 `sourceKey` 隔离的内存版本历史环（上限 10 个不重复内容快照）。不写磁盘、不修改服务端或会话状态。
- **沙箱与安全隔离**：
  - 预览内容通过 `<iframe sandbox="allow-scripts" referrerPolicy="no-referrer" srcDoc={...} />` 渲染。
  - 严禁授予 `allow-same-origin`、`allow-top-navigation`、`allow-popups`、`allow-forms`。
  - 自动注入严格 CSP：`default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; script-src 'unsafe-inline'; font-src data:;`，并剥离 `<base>` 标签，阻断一切外链网络请求与跳转。
  - 批注点选桥接消息携带单次挂载随机 `nonce`，宿主仅接受同时满足 `event.source === iframeRef.current?.contentWindow` 与 `data.nonce === nonce` 的消息，并对 `selector`、`tagName`、`textSnippet` 执行控制符剥离与长度截断（<=160 字符）。
- **批注回流闭环**：
  - 用户点击 DOM/SVG 元素并输入修改意见后，生成结构化锚点文本（如 `[DOM: button#submit] "提交"`）并调用 `onSubmitCodeComment`，复用现有 `dispatchCodeCommentAddToChat` 回流至当前工作区（按 `workspacePath` + `workspaceIdentity` 隔离）的对话输入框。
- **版本切换器**：
  - 同一文件/产物在预览期间发生内容更新时，自动按内容哈希去重追加快照（`v1..vN`，最多保留最近 10 版），支持一键回看旧版或切回最新渲染结果，零文件写副作用。

### 2.2 常驻工具 Schema 字节预算回归门禁（CLI Core）

- **唯一定义点**：`apps/lcode-cli/packages/core/src/tool/tool-schema-budget.ts` 测量内置工具集合中**非延迟常驻工具**（未被 `capabilityGroupOf` 归入 `ToolSearch` 延迟组的工具）的精确 UTF-8 JSON 字节数（`name` + `description` + `inputSchema`）。
- **门禁规则**：
  - 单元测试 `tool-schema-budget.test.ts` 永久校验：
    1. 常驻内置工具总 Schema 字节数不超过明确设定的回归上限（相对基线留约 12% 合理演进余量，防无节制膨胀）。
    2. 单个常驻工具 Schema 字节数不超过单工具上限。
    3. 所有在 `CAPABILITY_TOOL_GROUPS` 声明的延迟组工具不计入常驻字节预算。
    4. `ToolSearch` 自身定义保持轻量（<= 4 KiB）。

## 3. 文件落点

- `packages/ui/src/features/preview/model/artifactWorkbenchState.ts`（纯函数：路径/类型识别、严格 CSP `srcDoc` 构建、DOM 点选脚本与消息校验、版本历史环）
- `packages/ui/src/features/preview/model/artifactWorkbenchState.test.ts`
- `packages/ui/src/features/preview/VisualArtifactWorkbench.tsx`
- `packages/ui/src/features/preview/VisualArtifactWorkbench.test.tsx`
- `packages/ui/src/features/preview/PreviewPaneImageContent.tsx`
- `packages/ui/src/features/preview/PreviewPaneContent.tsx`（0 净增行接入）
- `packages/ui/src/features/preview/PreviewPane.tsx`（0 净增行扩展 `.html/.htm/.xhtml` 识别）
- `packages/ui/src/shared/i18n/locales/artifactWorkbench.ts` & `feedbackEnhancements.ts`
- `apps/lcode-cli/packages/core/src/tool/tool-schema-budget.ts`
- `apps/lcode-cli/packages/core/src/tool/tool-schema-budget.test.ts`

## 4. 验收场景

1. `.svg` / `.html` / `.htm` / `.xhtml` 产物均可自动识别并在严格沙箱（`sandbox="allow-scripts"` + `default-src 'none'` CSP + 剥离 `<base>`）中渲染，默认阻断外链请求。
2. 同一产物多次更新后自动形成 `v1..vN` 有界版本环（重复内容去重、超过上限淘汰最旧版），切换版本只改视图不改源文件。
3. 校验 `postMessage` 锚点协议：正确 `nonce` 通过并生成 `[DOM: selector]` 锚点文本；伪造 `nonce` 或非法消息被静默丢弃；控制符与超长文本被截断。
4. `VisualArtifactWorkbench` 静态渲染测试验证工具栏、沙箱属性、`srcDoc` CSP 与版本徽章正确输出。
5. `tool-schema-budget.test.ts` 实跑 `builtInTools` 通过总预算、单工具预算、`ToolSearch` 轻量上限及延迟组隔离断言。
6. `pnpm architecture:check --changed` 0 违规、`pnpm lint` 0 warning/0 error、`pnpm typecheck` 全通过。
