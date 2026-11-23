# 插件自带图标

- 插件作者可在 `.lcode-plugin/plugin.json`（以及已兼容的 manifest 目录）声明 `"icon": "assets/icon.svg"`。相对路径以插件包根目录为准。省略字段时依次尝试根目录的 `icon.svg`、`icon.png`，已有安装在下次读取插件列表时生效。
- `marketplace.json` 的条目可独立声明 `"icon": "./project-helper/assets/icon.svg"`。对 file、directory、git 和 GitHub 来源，路径以已接纳的市场缓存源树根目录为准，与相对 `source` 同根。它可用于安装前展示。纯 URL 目录继续使用 HTTPS 图标。
- 桌面和 Web 共用商店、设置和会话引用的图标投影。优先级为完整 ID 匹配的官方随包图标、已发现的插件包图标、市场条目图标、通用图标。停用不影响已发现的包图标。会话引用只为当前会话身份目录中的完整 ID 展示图标。
- CLI 插件发现持有声明和已安装包根目录，市场读取持有经过来源校验的缓存根目录。文件适配器异步读取包或市场根目录内的普通 SVG/PNG 文件，每张最多 128 KiB。越界路径、越界符号链接、绝对路径、其他媒体类型、不可读或缺失文件均降级。客户端只在图片上下文使用宿主编码的数据 URL，或已有的 HTTPS、官方内置图标。市场和插件声明中的原始数据 URL 不视为文件。
- `plugins/listWithIcons` 增补可选 `packageIcon`，旧 `plugins/list` 保持原形状。新服务遇旧 Agent 时回退 `plugins/list`。商店目录和引用复用原有 `listing.icon` / `icon` 字符串字段。图标是只读展示数据，无新增持久化、权限或会话状态。

```mermaid
flowchart LR
  A[CLI 插件发现] --> C[插件文件适配器]
  B[匹配来源的市场缓存] --> C
  C --> D[协议插件列表・商店目录・引用目录]
  D --> E[桌面与 Web 共用图标渲染]
  F[会话冻结的身份目录] --> D
```

## 验收

- 添加包含相对图标的个人市场时，未安装的条目显示资源。安装后，同一完整 ID 使用包内图标，停用时仍可见。仅有插件包的 inline 插件也可显示图标。
- 根目录 `icon.svg` 和 `icon.png` 可发现。文件缺失、越界路径和链接、非图片或过大文件可回退，合法 HTTPS 与官方内置图标仍可显示。
- Chromium 验证桌面和窄屏共享组件实际加载 SVG/PNG，覆盖市场、已安装头像和会话投影，图标源变化后可从加载失败恢复。

## 验证记录（2026-11-23）

- 插件文件读取、市场安装流程、内置身份与创建器回归共 16 项通过。Chromium 图标及商店启停回归共 2 项通过。
- 根和 CLI 类型检查、Lint、改动文件格式与 `git diff --check` 通过。架构检查的 violations、baseline 和 new 均为 0。CLI Lint 保留两条既有警告。
- 共享协议变更后重新生成内嵌 Agent Worker 和发行清单校验值。`pnpm verify:pre-push` 通过。
- Git 远端连接关闭，基线新鲜度检查未能确认远端最新状态。本轮验证使用当前检出。
