# 桌面控制截图、传输与焦点可靠性

## 三平台窗口目标与本地检测（2026-11-29）

- Windows、Linux 和 macOS 共用 Helper 的目标裁决。元素编号属于本会话、该窗口、已向调用方展示的观察。静默重新绑定不得把旧编号指向新控件。无法确认原目标时在发送前失败，重新展示后按新观察操作。
- 坐标点击、拖动两端及其它坐标输入共用截图签发时的窗口几何。读树或重新绑定不得更新旧栅格的几何。动作前发现移动、缩放或几何无法验证时，返回过期状态且不发送输入。新截图重新建立可操作映射。
- 自绘窗口读取子树失败时，常用 SDK 绑定入口可以使用 Helper 已验证的同一进程和窗口建立绑定。显式截图由调用方发起；只有本会话中已展示、属于同一窗口且几何仍匹配的截图可用于坐标输入，静默绑定不能签发新截图或授权元素编号。保留权限、窗口身份、截图失败和取消的原始错误。
- 本地三平台可按偏好显示输入框入口；Web 和远程工作区保持隔离。Windows/Linux 插件启用后的入口显示「已启用」。设置页显式检测通过当前 Local Host 的受管 Helper 枚举窗口，成功读取实际窗口后展示本次检测结果。测试不操作键鼠、不拉起被测应用、不上传图像或窗口内容；界面挂载、切换工作区和重连不自动检测，过期结果不得显示在其他工作区。
- 本轮不调整 macOS 系统授权流程。三平台动作均需覆盖窗口移动、控件变化、自绘窗口三种回归场景；入口检测覆盖成功、失败、重复点击和远程限制。Windows 实机验证、本轮无可用图形会话的平台及测试夹具分别记录。

```text
模型看到控件或截图 → Helper 记录目标与几何 → 输入前校验 → 执行一次或要求重新观察
用户点设置页检测 → 本地 Host 取得当前 Helper → 读取窗口 → 返回成败 → 原工作区展示
```

Windows/Linux 的检测接口为 `ICuaPermissionService.testWindowRead(workspacePath, workspaceIdentity?)`。Desktop Main 提供自身 PID，Helper 使用一次窗口观察完成该进程内的窗口选择和控件树读取。独立的前置枚举在 Windows 实测中曾单独超时。用户只看到本次结果或失败阶段。每次测试使用独立的临时会话，结束即关闭。

Windows 真机双窗口夹具验证了输入只到指定窗口。只读检测连续三次成功，每次一次观察读取 8 个控件。Linux 和 macOS 的窗口目标变化使用模拟原生接口验证；Linux 设置入口另在 Chromium 中验证。macOS 安装版失效仍需专项真机排查。

## 已确认问题与范围

2026-10-31：排查用户指定的桌面控制会话。只读记录确认组合截图调用两次 Worker 提前退出，
并存在前台锁、窗口引用失效及图片尺寸变化。隔离构建宿主用
`({state:"fixture",screenshot:new Uint8Array(2*1024*1024)})` 复现相同 exit 0 错误；
3 MiB 时可得到 transfer budget 错误。组合返回值把嵌套图片展开为数字键 JSON，是已确认
的放大原因；IPC 错误发送与退出没有完成屏障，是错误偶尔消失的原因。

模型截图压缩可改变宽高，而 Helper 的 screenshot/imageToDesktop 映射仍对应原始栅格；
客户端在更早的调用阶段收到原尺寸，无法获知后续模型归一化产生的新尺寸。不能只改
frame ref 的宽高就宣称坐标已同步。窗口失效与稀疏 AX 本身不证明可绕过身份或前台校验。

## 产品规则与单一所有者

- REPL 对嵌套 TypedArray/Buffer 使用有界文本摘要，不逐字节展开。原始截图仍由原
  structured image sink 投递，不改变图像字节、frame authority 或 App 归属。
- Bounded Worker 的 IPC adapter 先完成已排队的结果/错误发送，再断开 IPC 或退出。
  保留原有内存、节点数、字节预算、取消和 fresh kernel；不增大预算或用延迟重试遮掩。
- CUA 图片压缩明确请求保持原始栅格尺寸，仅优化编码/质量。共享 ImageProcessorPort
  增加可选 preserveDimensions，普通图片保持现有行为。CUA 核对返回宽高，不接受忽略
  此约束的端口；压缩不能在预算内完成时沿原有失败语义保留原帧，不伪造坐标映射。
- Helper producer 是窗口选择、snapshot、焦点裁决与事件输入的唯一所有者。观察和
  accessibility 语义动作不自动切前台；仅事件输入需要时，对本次已解析且具有稳定身份
  的同一窗口尝试一次原生 focus，再重新解析同一 pid/window 并核实前台与几何。
- 聚焦失败、焦点未生效、窗口消失/歧义或几何变化时停止本次输入，返回可诊断错误。
  不关闭弹窗、不选另一个窗口、不发送合成 Alt 等旁路、不循环重试、不重放已发送动作。
  已经 active/focused 的窗口不重复聚焦。原有 owner/lease、stale index/frame 与权限链保持。
- 技能与参考明确稀疏 AX 的截图路径、当前栅格坐标、显式窗口绑定及聚焦失败的恢复方法。
  不记录真实聊天内容、进程清单或原图作为仓库测试输入。

```mermaid
sequenceDiagram
  participant A as Agent/SDK
  participant H as Helper snapshot/lease owner
  participant W as 原生目标窗口
  participant I as 图片/IPC adapter
  A->>H: 已解析 app/window 的事件输入
  H->>W: 必要时 focus 一次
  H->>W: 重读同一身份、前台与几何
  alt 仍不满足
    H-->>A: 明确错误，不发送输入
  else 校验成功
    H->>W: 输入一次
    H-->>I: 动作收据/原始栅格
    I->>I: 保持尺寸压缩；IPC flush 屏障
    I-->>A: 图像、同坐标系引用与结果
  end
```

Desktop continuous 与 Web replayable 仍复用同一 Helper 执行事实，投递恢复不触发输入重放。
安装版需要更新 Agent/Helper 才能使用实现，修改源码不等于热更新用户进程。

## 验收

1. 真实宿主可返回含 2–3 MiB 嵌套截图的组合结果，无数字键 JSON 放大；超限普通结果
   明确返回 transfer budget 错误，随后调用成功，取消/OOM 边界仍有效。
2. IPC 大结果与即时退出不会丢消息；超限/循环对象错误在关闭前可被父进程观察。
3. 实际图片处理端口保持原宽高，不能完成时明确失败；CUA 拒绝尺寸不一致的候选，
   普通图片仍可缩放。frame ref/MIME/envelope 与实际图像一致。
4. 后台事件输入只聚焦目标一次，重新核对后执行；后台语义动作不聚焦；聚焦拒绝、
   焦点未变化、几何变化和过期窗口均无原始输入，已发送动作失败不自动重放。
5. 执行相关单测、实际 MCP/Worker 端到端及可用平台验证、根与 CLI typecheck/lint、
   架构与打包检查。记录实测范围、已有警告及未验证的平台。

## 验证记录（2026-10-31）

- CUA 包完整回归：在包目录执行 `node --test --test-concurrency=3`，并显式设置
  `LCODE_CUA_FOREGROUND_E2E=1`：197 passed、0 failed、0 skipped。
- 真实 Windows UIA/InputSim 使用临时 Electron 双窗口、主进程 PID 和真实 window_id；
  目标窗口聚焦后输入成功，兄弟窗口为空。另一次运行验证系统拒绝前台时返回
  FOREGROUND_REQUIRED/actionSent false，两个窗口均无输入；不绕过操作系统前台锁。
  macOS/Linux 只有现有协议/模拟回归，未声称完成这两个平台的真机输入验收。
- REPL 文本摘要、IPC、大结果/OOM/取消及实际图片处理：13/13；新构建 MCP/Worker
  的 3 MiB 组合截图、fresh kernel、超时和 OOM 恢复集成：1/1。
- CUA seed/身份、SEA、共享宿主/Browser broker、Koffi 打包与 worker 同步回归：33/33；
  当前真实 CLI 构建及实际共享 staging：1/1。合计 245 项检查通过。
- 根与完整 CLI typecheck/lint 均 exit 0；CLI 27 项构建/类型任务成功。保留既有两条
  lint 警告（background-compact-durable optional chaining、core registry spread）和
  Turbo workspace lockfile 提示，不写成无警告。首次新增测试的 Uint8Array/Buffer
  类型错误已修正后重跑通过。
- 架构检查 0 violations / 0 baseline / 0 new，涉及既有 lcode-cli、shared 与独立
  lcode-cua 包。未新增会话或窗口状态 owner；Helper、图片 adapter 与 IPC adapter
  各沿上图的唯一写入路径处理。本次 17 个文件净增 454 行，不含前一任务或生成产物。
- 第三方 inventory/notices 已重新生成并校验。当前 CLI/宿主已构建；安装版 Desktop
  与常驻 Helper 未替换或重启，需要更新分发产物后才能使用修复，不宣称源码即热更新。
