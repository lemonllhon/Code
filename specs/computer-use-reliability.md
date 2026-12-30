# 桌面控制截图、传输与焦点可靠性

## P2 操作确认与 P3 只读回查（2026-12-30）

官方插件的已绑定应用增加可选 `verify` 参数。无此参数保留原来的 void、异常和 14 个底层方法。例子见下。

```js
const outcome = await app.click(save.index, {
  verify: { kind: "appears", role: "status", name: "已保存" },
});
```

```text
模型明确给出条件 → 本次 SDK 串行校验绑定与动作前实际状态
               → 已满足、旧提示、无证据、取消、并发冲突 → 未执行
               → Helper 最多写一次 → 即时读树 → 有限退避回查 → 已确认或结果未确认
用户停止 → 中止该次确认，忽略迟到结果 → 保留实际派发信息，原停止链负责释放
```

- 只在原本获准的 desktop-continuous 会话内走已有 bridge，进程和窗口必须能钉住。工作区、会话、轮次与权限继续由宿主校验，手机恢复不重放。本次 Worker 只持有在途验证和已观测身份，不新增持久任务、后台重试或权限。Host/Broker 与 Helper 保持实际调度及原生动作的唯一所有权。
- `checked` 和 `value` 需同一窗口唯一稳定控件身份、同一角色及可读值，预先满足则跳过。键入和粘贴还需确认为焦点目标。敏感或不可读字段不作值确认。富文本只确认可读纯文本，不证明格式。`appears` 要求操作前未出现，之后同窗新出现唯一可见、角色和名称完全一致的提示。先前已有同名提示不能确认本次保存。须使用真实树的结构化字段，不匹配树文本片段。
- 动作只提交一次。回读沿用 `get_app_state`，固定不截图、`tree_shown_to_model=false`，不把内部树投影给宿主或改变模型已见基线。当前 Helper 的动作 `return_state` 会登记已展示的树，故此处使用分离的只读回查，完整结构化回执不重复解析同一份大树 JSON。
- 最多等待 5 秒，默认等待 1.5 秒，计入首个回查。等待预算仅约束只读操作，原生动作沿用原 Broker 时限和取消链路。超时、取消、权限变化、目标变化、动作可能送达、读取失败均不重放。回查结束后只输出无原文的 `lcode_cua_outcome`，包含 status、reason、dispatch、retryable=false、observations、elapsedMs。它是模型可见的执行摘要，不作为新的权限依据。
- 验收用例包含两行中文、已勾选、保存延迟、旧成功提示、敏感值、控件替换、权限错误、超时迟到、停止和重复请求。记录实际写入次数、观察次数、截图请求数、耗时与未确认数。桌面 staging 与 SEA 校验 SDK 及验证模块同时交付。模拟时延仅用于回归，真机分平台单列。
- 普通动作冷启动重试只适用于未派发的请求。回执同时提示可重试和可能已派发时，以防重复写入为先。显式 stop 取消在等待冷启动重试的旧请求，之后全新的显式调用仍按原契约处理。
- 键入和粘贴的 `verify.kind=value` 需要已聚焦且可编辑的唯一目标。Windows UIA 可同时报告祖先容器聚焦，非编辑祖先不构成第二个输入目标。出现多个聚焦编辑框、目标失焦或失去可编辑性时，派发前不执行，派发后不宣称已确认。SDK 将同一编号作为 `target: {type: "element", index}` 送入 `type` 和 `paste`，Helper 仍负责原生身份与冲突焦点的最终裁决。
- `paste` 带目标时单次鉴权探测必须含 `pasteTarget`，HTML 或 Markdown 还必须同时含 `richPaste`。只有无目标的旧式普通粘贴可以跳过探测。能力缺失、探测失败、同会话在等待期间停止、关闭或取消时不得派发，不得移除目标或格式重试。测试覆盖祖先焦点、同窗矛盾焦点、停止后迟到回执、不同会话隔离和两种能力的全部组合。

```text
SDK 预检聚焦编辑框 → 固定目标编号和窗口 → Broker 校验所需能力并检查取消
  → Helper 复核最新原生焦点 → 仅发送一次 → 同窗同字段回读
  → 失去目标或出现冲突焦点 → 保留派发状态，禁止重放
```

- `node --test scripts/computer-use-observation-perf.test.mjs` 分别预制 32 个和 5,000 个控件，计量 SDK 处理同份响应的解析次数及 P50 / P95，限制每份树至多解析一次。把 `LCODE_CUA_HELPER_SOURCE` 指向 Helper 工作树后，运行 `node --import tsx --test scripts/computer-use-helper-outcome.test.mjs` 可联测两边源码与 MCP 结果，替换系统输入接口并核对零截图、每个动作一次和延迟保存证据。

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

## 条件回查扩展与滚动定位

在同一个已授权的本地应用绑定上扩展可选 `verify`。观察由原 Helper 提供，SDK 在当前动作内持有基线和等待预算。回查不授予权限、不投影原文、不更新模型已见索引，也不改变手机恢复链。没有 `verify` 的调用保留原返回类型。

```js
await app.click(close.index, { verify: { kind: "disappears", role: "status", name: "处理中" } });
await app.pressKey("right", { verify: { kind: "changed", index: slider.index } });
await app.scroll(panel.index, "down", 1, { verify: { kind: "scrolled", index: panel.index } });
```

```text
已绑定目标 → 同窗新观察 → 目标与弹窗校验 → 最多一次写入
   → 同窗只读回查 → 已确认 / 超时、取消或证据无效时未确认 → 必要时要求重新观察
```

- 点击、按键和次级操作可选择 `disappears` 或 `changed`。前者要求操作前只有一个可见的同名同角色控件，操作后完整树中该匹配与原稳定身份消失。原先不存在、改名或替换不能证明消失。若原上传提示消失，只确认提示消失，不能推断上传完成。
- `changed` 只比较指定编号控件的公开字符串值。操作前须与绑定时的值一致，之后须保持可见、唯一、同一稳定身份与角色。缺值、敏感字段、控件替换不作为证据。两个条件的编号指观察对象，允许与触发动作的按钮不同。
- `scrolled` 仅接受与操作目标相同的面板编号。依据 `parent_index`、可见边界与稳定行身份建立锚点，排除同名重复行、嵌套滚动区和相邻面板。至少两个不同位置的可见锚点沿预期方向同步移动才确认。单行抖动、反向位移、虚拟列表整体替换、到达边界但未移动均不宣称成功，也不追加滚动。
- 现有 `tree_unavailable_reason`、明确的不完整或截断标志、结构损坏、根节点退化、重复快照、窗口切换都不能作为新条件的确认证据。兼容缺少 `tree_complete` 的旧版完整结构化树。中断、出现意外弹窗、回执不明确时沿用实际派发状态，放弃迟到结果。验收覆盖中英文名称、四向滚动、失效索引、错误目标、保密和一次写入。
