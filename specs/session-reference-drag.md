# 拖拽会话引用

## 产品规则

1. 用户可以从侧栏可读的历史会话行拖拽到当前聚焦且可编辑的对话 Pane。普通列表使用原生 HTML5 drag，分组列表继续使用现有 pointer drag；两条路径都输出同一 renderer-only payload。
2. 同一个 Agent Host 上的所有项目与工作树会话都可以互相引用，不以项目路径、workspace identity 或工作树绑定相同为条件。禁止会话引用自身；不同 renderer、不同 Agent Host、本地与远程之间或不同远程 endpoint 之间不支持拖放引用。
3. 拖拽进入目标 Pane 后先进入 candidate 态，连续停留 1500ms 后进入 armed 态，显示玻璃蒙层、低幅度呼吸边框和“松开以引用会话”。提前松开、离开、失焦、取消、目标只读或未连接时不写入草稿。
4. armed 状态松开后，在保存的光标位置插入原子化 `sessions` Mention；destination 为 canonical `#sess_<id>`。不复制 transcript，不自动发送，不清空正文、文件或其他 Mention；同一 session id 不重复插入。
5. payload 包含版本、renderer authority、session id、源 workspace identity/remote route、nonce 和可选标题。独立 MIME 为 `application/x-lcode-session-reference`；标题仅展示，不能参与身份、权限或读取，不复用 Workbench split fallback。
6. Renderer 在原生 dragover、pointer move 和 drop 复用同一校验：本地双方没有 endpoint 时允许不同 identity/path；远程双方必须携带 identity 和相同 endpoint，identity 可以不同。不能因本地 identity 非空而误判为不完整远程路由。
7. protected mode 下 dragover 可用当前 renderer 活动 payload 预热；drop 必须严格解析 MIME，并与候选 nonce 一致。pointer drop 使用最终 pointerup 坐标，不依赖最后一次 move。
8. 草稿继续由 Lexical editor state 和 composer draft store 持久化，身份 key 为 `workspaceIdentity?.trim() || workspacePath`；不增加 Runtime、IPC、RPC 或 shared protocol 字段。手机/remote web 继续使用 Mention Picker。
9. 提交后仅注入引用提醒，模型按需调用 `ReadSessionContext`。当前已接受的真实用户输入中明确引用的 session id，可在当前 Host 的 SessionStore 中跨项目读取；读取结果仍受 token 上限约束并视为不可信背景。自动历史检索和记忆复盘仍遵守 workspace 隔离。详情见 [会话读取边界](session-context-workspace-isolation.md)。

## 所有者与时序

- renderer coordinator 持有活动 payload 与 pointer target registry；Composer 持有 candidate/armed timer、selection 和唯一草稿写入入口；SessionPane 投影蒙层。离开、drop、dragend、blur、Escape、卸载及目标 scope 变化清理候选。
- Core 的 SessionStore 是历史与真实用户输入的唯一事实源；跨项目读权限由当前 turn 的真实用户输入派生，不把拖放或模型输入当成权限事实，也不增加引用授权缓存。
- Desktop continuous 和 web-remote-replayable 继续共享现有 Host/runtime owner，本功能不改变投递、重放、owner/lease 与 stale run 防护。

```mermaid
sequenceDiagram
  participant S as Sidebar
  participant C as Composer / Lexical
  participant R as Runtime / SessionStore
  S->>C: dragover / pointer move（会话归属与 nonce）
  C->>C: 同 renderer + 同 Host + 非自身
  C->>C: candidate → 连续 1500ms → armed
  S->>C: drop（严格 MIME / 最终位置）
  C->>C: 重校验 → insertMention → 持久化草稿
  C->>R: 用户提交含 canonical #sess_id 的输入
  R->>R: 持久化真实用户 turn → 引用提醒
  R->>R: ReadSessionContext 按需读取明确引用，重校验来源 scope/branch
```

## 视觉与可访问性

- candidate 只显示轻微 target ring；armed 复用 Pane glass overlay、semantic popover/accent colors、`backdrop-blur-sm`、紧凑 pill 与既有图标。
- reduced-motion 下保留静态高亮，关闭呼吸；目标文案用 i18n，长标题单行截断；drop 后保持输入框 focus。

## 迁移边界与验收

- 普通、时间线、置顶和分组列表继续使用既有拖放入口，排序、split、文件 drop 不回归。
- 同项目、不同项目、同工作树、不同工作树、工作树与主目录均可引用；新会话草稿支持引用；当前会话自身拒绝。
- 本地 identity 非空仍可跨 workspace 引用；同 remote endpoint 不同 workspace identity 可引用；跨 renderer、Host、错误或不完整 route、只读目标拒绝。
- 原生 drag 和 pointer drag 都验证 candidate/armed、提前松开、离开、目标切换、成功插入及拒绝时保留草稿；重复引用 no-op，不自动发送。
- Core 验证跨项目引用确实可读；只授权当前真实用户输入中引用的 id，模型/工具输出、旧 turn 或 rewind 丢弃内容不能授权。未引用的跨 workspace 读取继续 `not_found`，不读取来源 transcript。
- 现有普通读取、rewind、capsule、自动检索和记忆边界保持回归；持久化 handoff capsule 仍限同 workspace，不引入跨 Host 内容传递或数据迁移。

## 交付验证（2026-11-11）

- 修改模块：`ui`、`lcode-cli` 和 `web`（仅测试夹具）。生产源码净增 65 行；草稿仍由 Composer/Lexical 写入，历史与当前 turn 授权仍由 SessionStore 派生。事件顺序与 Host 边界见上图。
- 单元／集成回归 47 项通过，涵盖跨项目读取、桌面 continuous / 手机 replayable、真实用户 turn、rewind、compaction、来源 scope 变更、handoff、capsule、自动历史检索及拖放准入。
- `node --import tsx --test packages/web/test/session-reference-drag.test.mjs`：22 个浏览器交互场景通过（Node 汇总含父测试为 23 项），覆盖 native/pointer 的允许、拒绝、提前松开和去重。
- 根目录与 CLI 的 `typecheck`、`lint` 均通过；CLI Lint 保留两条非本次文件的既有警告，Turbo 提示既有 browser-use-plugin lockfile 图缺项。目标文件格式检查通过。
- `pnpm architecture:check --changed`：baseline 0、新增 0、总违规 0；未修改架构 baseline。没有新增状态所有者、持久化表或跨 Host 传输。
