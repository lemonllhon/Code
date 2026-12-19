# X02：壁纸自适应 WCAG 4.5:1 动态对比度着墨、Linux `backdrop-filter` 条件降级与会话「仅搜索用户输入」过滤

## 1. 背景与落点

- **来源候选**：`specs/upstream-absorption-2026-12-18-candidates.md` 中的 **`X02`**（吸收 Magpie `1724a90c6`、`0ab785834`、`41ed6a0da`）。
- **落点**：
  - `packages/ui/src/features/app-shell/wallpaper/{wallpaperContrast.ts, wallpaperContrast.test.ts, WorkspaceWallpaper.tsx, wallpaper.css}`
  - `apps/lcode-cli/packages/contracts/src/tools/session-history-search.ts`
  - `apps/lcode-cli/packages/core/src/session-context/{session-history-search.ts, session-history-search-service.ts, session-history-user-only-x02.test.ts}`
  - `apps/lcode-cli/packages/core/src/tool/handlers/session-history-search.ts`

## 2. 产品规则与边界

### 2.1 壁纸对比度诊断边界与原生主题保真

- **零额外状态所有者**：`wallpaperStore` 仍是唯一持久化配置所有者（含用户主动调节的 `maskOpacity` / `panelOpacity`）；对比度诊断为纯函数派生，不写入磁盘、不新增设置项复杂度。
- **不覆写全局前景色、不劫持用户遮罩**：
  - LCode 8 套静态主题（6 浅 + 2 深）与实底卡片/输入框/聊天色板共享完整语义前景色体系，禁止在 `.lcode-wallpaper-scope` 根上覆写 `--color-foreground` / `--color-foreground-subtle`（避免实底浅色输入框与侧边栏被污染为“白底白字”或“黑白混杂”）。
  - 壁纸遮罩层 `[data-wallpaper-tint="true"]` 严格遵循用户设置的 `appearance.maskOpacity`（不强行把 `0%` 遮罩拉高糊成浓雾，保证透明测试与用户滑块所见即所得）。
- **颜色解析与采样修复**：
  - `parseCssRgbString` 明确拒绝 `alpha === 0`（透明），避免将 Electron 透明根背景 `body { background: transparent !important }`（`rgba(0, 0, 0, 0)`）误判为纯黑 `{0,0,0}`，同时支持 `#rgb`/`#rrggbb` 与 `rgb()`/`rgba()`。
  - `resolveWallpaperAdaptiveContrast` 支持传入当前主题真实 `themeForegroundRgb`（以原生前景色极性为准）与 `sampleWallpaperMediaAverageRgb`（支持 `img`/`canvas`/`video`，未就绪或跨域时安全返回 `null`）。
  - 保持 Web / 手机端零壁纸 IO，后台暂停/最小化时不触发额外 `rAF` 样式重算，不影响既有最小化保留与淡入暂停生命周期。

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
