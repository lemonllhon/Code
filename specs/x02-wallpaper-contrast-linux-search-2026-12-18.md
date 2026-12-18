# X02：壁纸自适应 WCAG 4.5:1 动态对比度着墨、Linux `backdrop-filter` 条件降级与会话「仅搜索用户输入」过滤

## 1. 背景与落点

- **来源候选**：`specs/upstream-absorption-2026-12-18-candidates.md` 中的 **`X02`**（吸收 Magpie `1724a90c6`、`0ab785834`、`41ed6a0da`）。
- **落点**：
  - `packages/ui/src/features/app-shell/wallpaper/{wallpaperContrast.ts, wallpaperContrast.test.ts, WorkspaceWallpaper.tsx, wallpaper.css}`
  - `apps/lcode-cli/packages/contracts/src/tools/session-history-search.ts`
  - `apps/lcode-cli/packages/core/src/session-context/{session-history-search.ts, session-history-search-service.ts, session-history-user-only-x02.test.ts}`
  - `apps/lcode-cli/packages/core/src/tool/handlers/session-history-search.ts`

## 2. 产品规则与边界

### 2.1 壁纸自适应 WCAG 4.5:1 动态对比度着墨

- **零额外状态所有者**：`wallpaperStore` 仍是唯一持久化配置所有者；对比度计算为 `WorkspaceWallpaper` 的纯派生渲染投影，不写入磁盘、不新增设置项复杂度。
- **算法**：
  - 对就绪的自定义壁纸通过 `16×16` 离屏 Canvas 采样平均 RGB（异常/跨域/SSR 安全降级，不抛错）。
  - 将壁纸平均 RGB 与当前主题遮罩（`maskOpacity`）及面板透明度（`panelOpacity`）混合得到实际背景色。
  - 分别计算与浅色墨水（`#f8fafc`）和深色墨水（`#0f172a`）的 WCAG 2.1 相对亮度对比度，选出更高对比度极性（`light-ink` / `dark-ink`）。
  - 若高明度/中灰壁纸在用户较低 `maskOpacity` 下仍达不到 `4.5:1`，自动计算达到 `>= 4.5:1` 所需的最小遮罩补强（封顶 `0.92`），通过 `[data-wallpaper-contrast]` 与 CSS 变量应用于 `.lcode-wallpaper-scope`，绝不修改用户保存的原始 `maskOpacity` 配置。
  - 保持 Web / 手机端零壁纸 IO，不影响既有最小化保留与淡入切换生命周期。

### 2.2 Linux `backdrop-filter` 条件降级

- 检测桌面 Linux 平台（排除 Android 移动浏览器）或系统开启减少透明偏好时，在根元素设置 `data-lcode-backdrop-downgrade="true"`。
- `wallpaper.css` 中在 `[data-lcode-backdrop-downgrade="true"]` 下对 `.backdrop-blur*` 统一降级为 `backdrop-filter: none`，规避 Linux 合成器模糊卡顿与黑块，Windows / macOS 保持原生毛玻璃效果不变。

### 2.3 `SessionHistorySearch` 「仅搜索用户输入」过滤

- `SessionHistorySearchInputSchema` 新增可选布尔参数 `user_messages_only`（默认 `false`，保持完全向后兼容且符合 `U04` 常驻工具字节预算门禁）。
- 当 `user_messages_only === true` 时，`projectSessionHistorySearchText` 仅投影真实非合成 `user` 消息文本（会话标题仍参与匹配），跳过 `assistant` 长回复噪音；为 `false` 或缺省时维持原有全角色检索行为。

## 3. 验收场景

1. `wallpaperContrast.test.ts`：亮白壁纸选 `dark-ink`、纯黑壁纸选 `light-ink`、低遮罩中灰壁纸自动拉升 `recommendedMaskOpacity` 使最终对比度 `>= 4.5:1`；Linux 桌面返回降级 `true`，Windows/macOS/Android 返回 `false`。
2. `session-history-user-only-x02.test.ts`：`user_messages_only: true` 命中用户提问词与标题、排除仅出现在助手回复中的词；缺省时两者均可命中。
3. 既有 `tool-schema-budget.test.ts` 与 `session-history-search*.test.ts` 全通过，全仓 `architecture:check --changed`、`pnpm lint`、`pnpm typecheck` 通过。
