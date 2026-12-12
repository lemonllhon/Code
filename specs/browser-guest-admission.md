# Agent Browser guest 挂接

## 产品规则与边界

- 生产 Desktop renderer 的每个打包 HTML 在脚本前声明 CSP。脚本来自随包资源，允许预览使用 WebAssembly、Web Worker、blob 媒体和本地预览协议，保留开发服务器热更新。
- 交给系统浏览器的链接由 Main 和 UI 共用 HTTP(S) 校验。文件卡片中用户明确点击的本地文件继续走独立的 OpenExternalFile 接口。guest 的内部导航和系统打开分开授权。
- 主进程拒绝附带自由格式 WebPreferences 的 guest。产品 guest 强制 sandbox、上下文隔离和 webSecurity，子 frame 只运行随包的受控 alert/confirm preload，保留跨源对话框及自动化原生对话框路径。

- Agent `newTab` 必须通过既有 BrowserViewReady 通知创建真实 `<webview>`，在 guest 经
  `browserViewAttachGuest` 校验并挂接后返回成功。空白页不依赖一次额外导航才能创建 guest。
- 浏览器 shell 属于原项目，而非任务的 execution checkout。Broker 使用既有
  `originWorkspaceRef` 计算 `workspaceKey = origin.workspaceIdentity?.trim() || origin.workspacePath`；
  无 origin 时沿用 execution workspace。协议中的 `workspacePath`、`workspaceIdentity` 保留
  execution 上下文，供录屏等文件输出使用，不能为修复 UI 路由而改写文件目录。
- Main 优先使用非空的显式 `workspaceKey` 作为 browser owner，旧请求缺省时才按
  `workspaceIdentity?.trim() || workspacePath || sessionId` 回退，不用 execution identity 覆盖
  Broker 已确定的原项目身份。没有新增协议字段，也不迁移已有 tab 或持久化数据。
- 面板首次打开、折叠、非活动会话以及设置覆盖层不能阻断挂接；只有来源 scope 匹配当前
  workspace/session 时才展开或激活面板。失败不留下 provisional tab，不复活已关闭 tab。
- 首次打开侧栏时，`SidePaneTabSurface` 把当前项目的网页直接接入最终插槽。一个逻辑标签只创建一个原生 guest，折叠、后台创建另一标签和重复 Ready 均保留已有 guest。
- `UnifiedBrowserView` 只提交完整的地址、历史和标题快照。网页脱离、frame 销毁或 Electron 报 `Invalid guestInstanceId` 时丢弃本次读取，保留上次可用状态；其他异常继续抛出。旧挂接请求的迟到响应不能重置新绑定。
- 不延长 attach timeout，不增加 Renderer 命令队列或以轮询重复创建 guest。保留 Main 的
  window/workspace/remoteSessionId/session/generation 校验和关闭 tombstone。
- Desktop continuous 与手机 replayable 仍经原 Host attachment 路由到同一个桌面 guest；
  手机不创建 Agent、Host 或另一份 Browser owner。本修复不修改消息恢复语义。

## 唯一所有者与事件顺序

- BrowserGuestManager 拥有 tab、guest 与执行 admission；useAppPanels 拥有 Renderer
  side-pane 投影；UnifiedBrowserView 拥有 webview DOM 与其事件订阅，不持有已接受命令。
- 创建通知携带冻结的 owner scope，投影按 tabId 幂等更新；原 tab 的迟到回报只属于原代。
- Broker 的 lease 同时检查原项目 key、execution path/identity、remoteSessionId 与 delivery kind；
  worktree 更换不能复用旧 scope。清理仍使用创建时冻结的 route。
- 现有 guest 事件订阅、fingerprint 和 Main 幂等挂接机制保持；不新增 UI 状态所有者。

```mermaid
sequenceDiagram
  participant H as 原 Host attachment
  participant M as Main BrowserGuestManager
  participant P as useAppPanels 投影
  participant V as UnifiedBrowserView
  participant G as Electron guest
  H->>M: newTab（原项目 key，执行目录上下文）
  M->>P: BrowserViewReady(tabId, scope)
  P->>V: 侧栏插槽就绪，首次连接空白 webview
  V->>G: DOM 连接，创建 guest
  G-->>V: attach / dom-ready 或订阅后读取已存在 guest
  V->>M: browserViewAttachGuest(tabId, guestId, scope)
  M->>M: 校验 owner/generation，绑定 guest，结算 waiter
  M-->>H: tab ready
```

## 验收

1. 真实 Electron + 生产 React hook/组件：首次 Agent newTab 得到真实 guest，能够导航和
   evaluate；不通过测试代码直接调用 attachGuest 代替 Renderer 握手。
2. 本地/远程 worktree 的 browserList、browserExecute、cleanup 保留原项目 key 和执行目录；
   相同物理路径下执行 identity 更换、原项目更换均撤销旧 lease。
3. 已折叠面板与同项目非活动会话仍能挂接，不抢当前会话焦点；重复 ready 不创建多份 guest。
4. 超时或关闭后迟到的回报仍拒绝；失败清理和 owner/remoteSessionId/generation 防护保留。
5. 执行根 typecheck、lint、changed 架构检查和相关 Electron 回归；原 macOS 安装包现场
   与本地 Windows 源码回归分开记录，未运行的环境不宣称通过。

## 复现与验证记录（2026-11-17）

- 提供的日志确认多次 `newTab` 在 10 秒后因 guest 未挂接失败，手动 Browser 能挂接；
  日志未记录 Browser workspace key，不能据此断言现场一定使用 worktree。
- Windows 真实 Electron 复现：生产 Broker → Host bridge → Main scope 解析 →
  BrowserGuestManager → 生产侧栏 hook/组件。修复前 Ready 已送达，Renderer tab 记录存在，
  但 `<webview>` 数量为 0，10 秒后得到相同错误。修复后创建、导航、evaluate、后台会话、
  replayable attachment scope 和重复 Ready 均通过。preload 仅转发 IPC，不直接替 Renderer 挂接。
- 改动模块为 lcode-cli、desktop、shared 和 web 测试夹具；状态所有者不变，新增代码只修正
  原项目身份在路由中的选择顺序。架构检查 baseline/new/total 均为 0。
- 根与 CLI 的 typecheck、lint 完成；CLI lint 有未涉及文件的既有警告，exit code 为 0。
  `pnpm test:side-pane-windows` 的 45 项场景通过；另执行 Broker 生命周期、Main 边界、
  guest 资源和 workspace scope 回归。Main 边界中的既有 Chromium helper 场景被跳过，
  本次真实 guest E2E 已实际执行。macOS 安装包未现场复测。
- 基线 fetch 受 SSH 连接失败限制，`check-workspace-freshness.mjs --no-fetch` 对已缓存
  origin/main 的检查通过；未更新远端或推送。

## 内置浏览器换代与崩溃隔离

- BrowserGuestManager 以现有 tab、WebContents 和 guestGeneration 确定一次绑定。恢复 CDP、重放视口、统计在途命令和空闲释放均属于该绑定。相同绑定共享恢复结果，旧绑定完成、失败或被取消时不能覆盖新绑定的连接状态和计数。
- 恢复、排队或等待截图呈现结束后，发送前重新检查绑定、可用性和取消信号。正在解绑、已崩溃或被换代的网页停止接收输入及截图，旧命令返回失败，不在新页面自动重试。已经送达的原生命令按真实结算时间收口。
- guest 进程退出时立即阻断派发并断开调试器，保留现有换代 ACK。生产日志记录异常退出、旧请求被拒和带连接销毁，包含标签页和代次，不记录页面内容。桌面和手机共用原有 owner 与租约检查，沿用已有错误响应和恢复协议。

```mermaid
sequenceDiagram
  participant C as 原调用方
  participant M as BrowserGuestManager
  participant G as 原 guest
  C->>M: 请求操作，绑定当前代次
  M->>G: 恢复调试连接和视口
  alt 绑定仍有效且请求未取消
    M->>G: 发送命令
    G-->>M: 结算本代命令
    M-->>C: 返回结果
  else 解绑、换代、崩溃或取消
    M-->>C: 结束旧请求
    M->>M: 旧回调只清理原绑定
  end
```

验收覆盖恢复中解绑、换代、取消、旧恢复失败和正常并发恢复。独立 Electron 临时配置目录中验证网页进程退出后主窗口及其他网页仍可用，替换网页可重新执行命令。组合项目设置页使用独立 Chromium 验证。
