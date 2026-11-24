# 桌宠气泡拖动与透明区域穿透

## 原因与产品规则

- 已确认旧实现只给身体绑定 pointer 手势，气泡不可拖动；透明无边框窗口只有视觉透明，整块 280×320 画布仍拦截鼠标。仅设置 CSS pointer-events 不能让点击落到其他原生窗口。
- 气泡与身体共用原 useDesktopPetDrag 和 moveTo 路径，超过 5 DIP 才移动窗口，拖动时宠物继续显示方向动作；气泡单击不打开快捷对话，身体单击/键盘激活仍沿原快捷对话入口。右键菜单、文件 drop、窗口约束与显示位置保持原合同。
- 只有可见气泡和宠物图像的有效命中范围接收鼠标；窗口边缘、气泡与身体之间的留白、身体左右留白及精灵帧中固定的透明边距均穿透给下方应用。
- 以当前宠物的 idle/running 与 waving 帧 alpha 并集生成有界保守掩码，避免悬停切换和帧动画让命中区域抖动；不追求逐帧透明孔洞穿透，不用动画计时器持续截图或同步形状。图片只解码一次并按素材 URL 换代，保留小网格掩码，临时像素缓冲释放；加载/失败占位使用占位自身的小范围，不恢复整窗拦截。
- 身体按钮收窄到精灵宽度并居中；键盘焦点轮廓可进入命中范围。拖动期间暂时保留整画布捕获，松开/取消后恢复稀疏范围，避免跨越透明区域时丢失手势。气泡收起、尺寸/字号变化、换宠物、缩放、显示器变化及重新显示时更新范围，不改变位置或抢焦点。
- Windows/Linux 由 Main 通过 Electron setShape 应用原生命中形状；macOS 由同一范围投影决定 setIgnoreMouseEvents，开启 forward 以在穿透状态收到鼠标移动并恢复交互（[Electron BaseWindow API](https://www.electronjs.org/docs/latest/api/base-window)）。两种适配不保存会话事实，不对所有窗口开启鼠标穿透。未实际验证的平台单独说明。

## 接口、所有者与时序

- shared 的既有 QuickConversationWindowControl 增加仅 pet 可用的严格 input-regions 命令：最多 256 个非负有限矩形（CSS px）与 pointerInside。Main 再按窗口实际 zoom 转换为 DIP 并裁剪到当前内容范围；空范围保持鼠标忽略，不能用 setShape([]) 意外恢复完整矩形。
- QuickConversationWindowHandle 暴露可选 setInputRegions，经原 IPlatformService adapter/preload 和同一 UUID/owner/角色校验进入 Main；不新增 CLI 协议、Host、任务状态或持久化。所有请求仍来自登记目标的原 Renderer，不由 pet 子窗口自行调用 preload。
- Renderer hook 唯一派生命中范围，监听布局、素材和鼠标/焦点事件，以 rAF 合并并保持一个请求在途、仅保留最新待处理值；相同范围不重复写入。卸载、换 handle、素材替换和晚到解码均受代际保护，不能操作新窗口。没有轮询或失败重试循环。
- Main 唯一拥有原生形状/忽略鼠标状态和原几何，初始 pet 在取得有效范围前先忽略鼠标；缩放与约束后沿同一控制器重新应用已接受的 CSS 范围。形状信息仅为当前窗口的有界几何缓存，不复制 UI 的拖动或会话状态。
- 换绑可编辑目标时，Main 保留原生形状和画面，先忽略鼠标，待新目标提交范围后再恢复命中。命中请求同时携带稳定 pet 窗口 UUID 和当前目标 UUID。
- 原生形状的应用签名同时包含当前显示器 scaleFactor；移动到不同 DPI 的屏幕后沿原窗口控制器重放同一 CSS 范围，同 DPI 移动不重复设置形状。

```mermaid
sequenceDiagram
  participant U as 用户鼠标 / 焦点
  participant H as 原 Renderer 命中 hook
  participant P as IPlatformService handle / 原 adapter
  participant M as Main 窗口 owner
  U->>H: 布局、素材、鼠标位置或拖动变化
  H->>H: 可见气泡 + alpha 掩码，rAF 合并/去重
  H->>P: setInputRegions（一个在途，最新待处理）
  P->>M: input-regions（owner + token + pet）
  M->>M: CSS px → DIP，裁剪，应用平台命中能力
  M-->>H: ACK（旧代晚到结果丢弃）
  U->>M: 点击透明留白
  M-->>U: 操作系统直接把点击交给下方窗口
  U->>H: 拖动气泡或身体
  H->>M: 原 moveTo；结束后恢复稀疏命中
```

## 验收

- 单测先覆盖 alpha 透明边距、并集稳定、掩码压缩上限、缩放裁剪、空范围语义、macOS forward 适配、严格 schema 的非法角色/矩形/超限拒绝。
- Windows 原生 E2E 使用真实系统鼠标点击桌宠下方的独立测试窗口，确认留白和精灵透明顶部确实穿透；不能用 JS 转发点击或只断言 CSS。气泡和身体拖动仍移动同一 pet 窗口，不创建 chat，不丢失方向动作；松手、气泡收起和 0.5×/2×缩放后仍能穿透。
- 原生鼠标测试显式把 Electron DIP 转为物理屏幕坐标，使用 Windows 物理光标 API 移动并校验实际位置，避免测试进程 DPI 感知模式影响结论；测试结束恢复光标并释放按键。
- 回归任务气泡、透明桌宠生命周期、文件投递、原右键菜单、五种位置、快捷对话和 CF 远控隐藏；执行 typecheck、lint、架构与目标格式检查，保留无关本地改动。

## 实现与验证（2026-10-30）

- ui 派生有界命中几何，shared 扩展既有窗口命令，desktop Main 唯一应用原生形状和 DPI 几何；没有新增会话状态、Host、队列或持久化。气泡和身体复用同一手势 hook。现有功能图的快捷对话种子已更新，YAML、125 个唯一节点、190 条边与本能力的源码种子校验通过。
- 单测 8 项通过，覆盖协议、alpha 并集、透明边距、数量上限、空范围、缩放裁剪、跨屏 DPI 重放及 macOS forward 适配。
- Windows 150% DPI 的新增系统鼠标 E2E 通过：独立原生下层窗口真正收到透明顶部和左右留白的点击；气泡拖动触发方向动作且不打开 chat，松手、气泡收起及 0.5×/2×/1×后仍穿透。输入助手校准线程 DPI，并在点击前校验原生 HWND，不向真实应用误发点击，也不用 JS 转发事件。
- 最终原生回归为 5/6 通过：新增输入用例、气泡动态、五位置、市场、快捷窗口通过。旧桌宠综合用例在草稿一致性断言失败，实际草稿多出外部键盘文本；此前该用例完整通过，保留断言并将最终失败如实记录，没有修改产品逻辑掩盖它。系统鼠标验证结束后已恢复光标、释放按键并关闭独立夹具。
- Web 快捷对话与远端目录附件回归最终 15 项通过，包含 CF 隐藏入口、宽窄屏、主题语言、独占 Composer、输入贴底与附件投递。首次首屏 load 超时，串行复核通过，未延长产品超时或增加重试。
- Node 24.21.0；最终 pnpm typecheck、pnpm lint、架构检查与 20 个范围文件格式检查通过。架构 baseline 0、新增 0；ui/shared/desktop 当前属于未纳管源码，不能把检查通过理解为这些目录已有强制模块合同。期间全仓 Lint 曾被其他本地账号模块的行数上限阻塞，最新执行已通过。
- 开工 freshness 检查已执行，远端 Git SSH 断开导致 fetch 未完成，未修改 Git 连接。macOS/Linux 原生点击、不同 DPI 的物理跨屏与显示器热插拔未实测；适配与几何由单测覆盖。未替换已安装客户端或部署远控。
- 本次限定 20 个文件，净增 1009 行（含 spec、测试和输入夹具）；其余本地改动保持原状。
