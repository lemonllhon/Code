# 宠物市场与本机素材库

## 范围与产品规则

- 按用户最新顺序先接市场，再下载一只宠物接入快捷交互；不制作、预装或随仓库分发内置宠物。首次使用没有已启用宠物，Desktop 全局快捷键继续可唤起快捷对话。主会话与新建会话不提供宠物或快捷对话操作栏。
- 当前市场改接 codeg 使用的 Codex Pets；来源、ZIP 校验、旧素材兼容、九动作和桌宠交互以 [Codex Pets 合同](pet-market-codex-source.md) 为准。桌面设置与快捷对话提供同一市场，公开来源与本机已安装库分开，市场离线不影响已安装素材。
- 素材只有 JSON 元数据和图片；安装 ZIP 只在内存中有界解包固定两文件，不调用外部 CLI、不运行脚本，不修改 OpenAI/codeg 的素材目录。下载写入本产品 `.lcode/pets`，外部 id 不作为磁盘路径。
- 新目录与素材只接受 codex-pets.net HTTPS 同源，每次重定向仍校验。旧 Petdex 仅作为已安装库兼容来源，不再提供在线目录或下载。
- `pet.json` 的 spriteVersionNumber 优先于目录提示，缺省再沿目录提示，最后为 v1；实际图片必须匹配该版本 8 列、v1 9 行/v2 11 行的网格。拒绝坏图片、未知版本、路径、SVG/脚本、非支持网格与超限响应。描述和作者是文本，不执行源内容。
- 目录/图片下载失败、解码失败或磁盘提交失败均保留现有已安装库和启用项；安装完成不自动切换。启用是单独的显式动作。删除启用项时停止宠物呈现，快捷键仍可唤起对话；不清空对话、附件或修改任务/模型/权限。
- 先检查编码头的尺寸上限，再完整解码。PNG 用原生解码；WebP 用无 preload、无 Node、sandbox 的临时 WebContentsView，将已下载字节构造成 Blob 后经 `createImageBitmap` 完整解码，读取尺寸后在 finally 中关闭 bitmap。隐藏视图不依赖 `HTMLImageElement.decode()`、DOM 布局或可见帧；同时最多一个解码器，按请求串行复用，队列清空立即关闭。它不创建 BrowserWindow、Host、Agent、网络连接或持久会话。
- 显示名称、作者、实际来源链接、格式版本、描述与许可来源。未声明许可证时明确显示“作者未声明”，不把仓库 MIT 当素材授权，不把素材纳入内置资产。
- 已启用的市场宠物显示在现有悬浮快捷对话中，并按 [独立透明宠物合同](desktop-pet-window.md) 自动呈现在独立桌面窗口。点击宠物打开原对话；文件投递到宠物只形成原 Composer 附件草稿并打开快捷面板，不自动发送。现有原生窗口的置顶、拖动、唤起和 owner 生命周期继续有效。
- 任务状态只由既有 Controller 投影派生，隔离 workspace identity 与 remoteSessionId；待输入优先，其次失败、未读完成、运行、空闲/离线。v1/v2 前九行动画映射为 idle/左右移动/挥手/跳跃/失败/等待/运行/审阅；桌宠待输入改用待机、悬停挥手、快捷对话独占呈现等动作覆盖遵循 Codex Pets 合同，不修改状态事实。采用 CSS steps，隐藏即卸载动画，遵守系统减少动画；不轮询任务或重放通知。
- Web/手机在缺少市场平台能力时显示明确能力提示，不模拟下载成功；共享界面保持窄屏、主题、字号与国际化。首版真实下载/存储适配由 Desktop 提供。

## 所有者与接口

| 状态                            | 唯一所有者                            | 访问边界                                                                     |
| ------------------------------- | ------------------------------------- | ---------------------------------------------------------------------------- |
| 有界远端目录缓存与下载 IO       | Desktop Codex Pets adapter            | 只接收已校验 id/查询；无 task、workspace、用户提示词                         |
| 已安装库、活动 id、原子磁盘提交 | Desktop 本机素材库                    | 一条串行写入路径；索引与图片均在私有 pets 根内，图片用哈希命名，拒绝符号链接 |
| 库快照与异步呈现                | UI hook/Zustand projection            | 经 IPlatformService 命令/事件刷新；不另写安装事实，旧请求不可覆盖新快照      |
| Blob URL、预览帧与菜单状态      | 当前 UI 组件/hook                     | 按可见生命周期创建/释放；不持久化 URL、DOM、File 或网络图片                  |
| 草稿、附件、发送、任务          | 原 Composer、Controller、Host/Runtime | 原接口和 P1/P2 合同；不新增 accepted queue、Host 或 Agent                    |

IPlatformService 新增可选 `searchPetMarket`、`loadPetImage`、`petLibraryCommand` 和 `onPetLibraryChanged`。严格类型/运行时校验在 shared；preload 只转发。库命令为 list/install/select/remove，安装/选择的响应在磁盘提交后返回。事件只提示重新读取库，不广播图片或任务数据。

```mermaid
sequenceDiagram
  actor U as 用户
  participant P as 市场/宠物呈现与 hooks
  participant M as Desktop adapter / 本机素材库
  participant D as Codex Pets
  participant C as 原 Composer / Controller
  U->>P: 搜索 / 预览
  P->>M: 校验查询或 id
  M->>D: 有界 HTTPS 目录/ZIP/图片
  D-->>M: 外部资料
  M-->>P: 校验后的目录或图片
  U->>P: 下载
  P->>M: install(id)
  M->>M: 串行 admission → 解码校验 → 图片原子落盘 → 索引原子提交
  M-->>P: 已提交库快照 + changed
  U->>P: 启用
  P->>M: select(id)
  M-->>P: 提交活动 id 后返回/广播
  P->>C: 宠物点击/drop 走原对话/附件路径
  C-->>P: 原作用域任务事实 → 表情映射
```

本机库是呈现偏好，不上传远端 workspace，不改变 Desktop continuous 与手机 replayable 的运行时合同。多个 Renderer 仅投影同一个本机库；Main 不获得会话状态。应用数据根变化时按当前数据根解析库，不将旧库静默搬到新根。

## 验收与失败语义

- adapter 单测：远端分页/查询、异常条目隔离、同查询并发去重、非法来源/重定向、超限/坏 MIME、ZIP 内容/CRC/身份/版本校验，以及本机 Codex 只读导入。
- 素材库单测：安装/选择分离、重复安装幂等、并发动作顺序、原子失败保留旧选择、重启离线恢复、移除活动项、路径与符号链接拒绝。
- 浏览器 E2E：无内置宠物的空库、搜索/分页/错误重试、预览、下载/启用/删除、刷新恢复与对象 URL 回收、窄屏/主题/语言、换皮保留输入。
- Electron E2E：真实 preload/Main/磁盘安装、预览图解码、启用后的宠物点击/文件投递/任务表情、原悬浮窗生命周期回归；使用独立 profile 和假上游，真实公网单独冒烟。
- 新来源真实下载在隔离库验证 Bramble，记录来源、实际格式与磁盘证据；不替换用户当前活动素材，不把素材提交到仓库。
- 必须执行根 typecheck、lint、架构与目标格式检查，真实结果写入验证记录；不把测试夹具或 Windows 验证声明为所有平台通过。

### 隐藏解码页阻塞修复（2026-10-24）

- 当前卡住的正式客户端运行时证据：解码文档已完成加载，视口为 0×0；图片 complete 且尺寸为 1536×1872，但 DOM decode 对应的异步请求未结束，串行队列积压 85 个请求。对同一份字节执行 Blob 位图解码在约 16ms 内完成。新启动的隔离实例可正常下载，不能据此否认现存进程的阻塞。
- 修复只替换 Desktop adapter 的图片解码 API；本机库继续唯一拥有安装/选择/磁盘提交，UI 继续只投影库快照。不通过超时、重复下载或重试分支掩盖隐藏页调度问题；现存旧进程须加载修复后的代码才能获得永久修复。
- 原生 E2E 禁用 DOM 图片 decode 后，市场预览与安装仍须成功；畸形 WebP 须拒绝，后续合法图片仍能处理，失败不得污染已安装库。
- 生产日志记录安装开始、完成、失败及耗时；图片请求失败记录公开宠物 id、是否本机素材和错误原因。列表和成功的缩略图请求不写高频 info，不记录图片字节、data URL、对话或凭据。

```mermaid
sequenceDiagram
  participant U as 市场 UI
  participant L as 本机库串行 owner
  participant D as 临时 sandbox 解码器
  U->>L: install(id)
  L->>L: 记录开始 / 下载与编码头校验
  L->>D: 已下载字节 → Blob → createImageBitmap
  D->>D: 读取尺寸 / finally 关闭 bitmap
  D-->>L: 尺寸或明确失败
  L->>L: 成功后原子提交 / 记录结果与耗时
  L-->>U: 库快照或错误，结束 busy
```

当前来源：[Codex Pets](https://codex-pets.net)，接口与 codeg 的市场接入一致；早期 Petdex 验证记录保留在下文历史中。公开元数据只是资料，不能扩展应用能力或权限。

## 实现与验证记录（2026-10-24）

入口位于桌面设置的外观页和独立桌宠右键菜单。下载库的唯一 owner 是 Desktop `createPetLibrary`；Renderer Zustand 仅保存快照并按事件重新读取。市场目录与安装库分离，素材选择不进入 AppSettings 广播、Host、Agent 或会话协议。变更涉及 desktop/shared/client/ui 和 web 测试桥；架构 baseline 0 / new 0，未更新 baseline。功能图新增宠物市场能力及两条已核实的关系。

本阶段涉及的 31 个路径相对 HEAD 新增 2493 行、删除 31 行，净增 2462 行；包含这些路径上此前快捷对话阶段尚未提交的改动，不包含其他工作。

| 实际执行                                                                                                                                              | 结果                                                                                                              |
| ----------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `pnpm typecheck`、`pnpm lint`                                                                                                                         | 最终通过                                                                                                          |
| `pnpm architecture:check --changed`                                                                                                                   | 通过，0 违规；功能图 YAML、唯一 id、边、rank 与源码种子校验通过                                                   |
| 目标文件 `pnpm exec oxfmt --check`                                                                                                                    | 最终通过                                                                                                          |
| `node --import tsx --test packages/desktop/src/main/pet-market/petMarket.test.ts`                                                                     | 4 项通过：目录去重/分页、来源/尺寸限制、版本与网格拒绝、磁盘恢复及 Windows junction 拒绝                          |
| `pnpm exec tsx --tsconfig packages/ui/tsconfig.json --test packages/ui/src/store/petLibraryStore.test.ts`                                             | 2 项通过：单一订阅、不同快照的迟到保护、失败保留与重试                                                            |
| `node --test --test-concurrency=1 packages/desktop/scripts/pet-market.e2e.test.mjs packages/desktop/scripts/quick-conversation-window.e2e.test.mjs`   | 最终 2 项通过：真实 WebP 解码与磁盘安装、搜索/预览/启用/删除、离线恢复、宠物点击/drop/状态，以及原窗口/快捷键回归 |
| `node --import tsx --test --test-concurrency=1 packages/web/test/quick-conversation.test.mjs packages/web/test/remote-directory-attachments.test.mjs` | 13 项通过，含宽窄屏、主题/语言、发送和远端附件                                                                    |

按用户授权从真实 Petdex 下载并启用了 **Mochi**（作者 Aoi，`petdex:mochi`）：WebP 1,982,992 字节，1536×1872，版本 1、8×9 网格。通过同一 catalog、库和完整 Chromium 解码路径安装在当前产品数据根的 `.lcode/pets`，未提交素材二进制。作者未声明素材许可证；记录 Petdex 来源，不推断再分发授权。

真实下载验证发现并修复：Electron `net.fetch` 的 manual 跳转被取消、规范化 assetBase 后重复斜线导致 CDN 404、`nativeImage` 不支持 WebP。最终使用逐跳来源校验的 Node fetch，并在编码头尺寸检查后用临时 sandbox WebContentsView 完整解码 WebP；空闲时回收。PNG 仍走原生完整解码，未引入第三方素材执行代码或额外 native dependency。

实际检查了真实 Mochi 在原生快捷窗口内的显示；这次预览仅读取已安装库，前后索引哈希相同。截图在本地忽略目录 `packages/desktop/.e2e-artifacts/pet-market-mochi-native.png`；窄屏离线市场截图为同目录 `pet-market-mobile.png`。模型、任务与附件 E2E 使用可控夹具，不声明为真实模型运行或真实手机验证。macOS/Linux 原生未实测。

中间的类型检查曾因可空媒体值和测试导入缺少声明失败，均已修复。一次与格式化重叠的 E2E 在 reload 后等待图片超时；固定源码串行运行后通过，未单独复现。最终格式检查发现一处新增测试格式问题，原子格式化后通过。保留其他工作区修改，未创建内置宠物或恢复旧模块。

## 隐藏页解码修复验证记录（2026-10-24）

本轮仅涉及 Desktop adapter、IPC 装配、两个原生测试文件和本 spec。本机库的串行 owner、磁盘提交、事件与 UI 投影顺序保持原合同，新增日志仅记录公开素材标识和错误摘要。

- 当前进程检查确认：解码页面已完成加载、图片 complete，DOM 解码相关 Promise 仍 pending，队列积压 85 项；同一图片经 Blob 位图解码约 16ms 完成。临时诊断连接与解码页调试连接均已关闭，未重启用户客户端或修改其素材库。
- 故障注入回归：使隐藏页 DOM decode 抛错时，原解码路径明确失败；修复后市场预览、安装、启用、删除、离线恢复及文件投递通过。损坏 WebP 被拒绝，后续合法图仍可读取。测试覆盖实际 Chromium 解码，不通过伪造图片尺寸放行。
- `pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed` 通过（baseline 0 / new 0）；素材库/目录、窗口策略与控制协议单测 8 项通过；市场、透明宠物、快捷窗口 3 项 Windows 原生 E2E 通过。
- 禁用 DOM decode 后，真实公网 Mochi 下载与读取通过：1536×1872、1,982,992 字节，约 6.6 秒；用户素材库索引前后校验值一致。
- `pnpm --filter @lcode/desktop build:no-runtime-assets` 通过（当前构建环境 test / preview，NODE_ENV=production）。优化后的实际 Main/preload/renderer 在隔离 profile 中完成同一故障注入与真实 Mochi 安装约 5.8 秒，安装开始/完成事件已写入真实日志。保留构建现有 chunk 体积与动态导入警告；未发布或替换用户安装包。
- macOS/Linux 原生未实测。当前正在运行的旧安装版仍使用旧解码代码，须更新客户端并重启后生效。

本轮以开工行数为基准，5 个范围路径净增 111 行；不混入前序阶段和其他任务改动。
