# Computer Use 分项检测与能力协商

适用范围为本地桌面 Windows、Linux、macOS 的已启用工作区。Web、手机和远程工作区不获取本机控制权限，不能提交或回放检测。保留 macOS 授权面板与按需授权流程。

```text
用户点击检测 → Local Host 检查工作区身份和启用态 → 受管 Helper 启动
  ├─ 启动前失败 → IPC error.reasonCode 白名单 → 固定本地化建议
  └─ 已就绪 → 认证 broker_info 核对 PID 与代次 → macOS 独立权限检查
       → 同进程 inputSim 初始化探测 → 独立临时会话中按桌面 PID 观察一次
       → 释放会话 → 核对原 Host / PID / 代次 / 启用态 → 只向发起窗口返回分项状态
```

- Helper 独占功能声明与原生操作。Broker v1 的 broker_info 可以返回 helperVersion 与 features，如 `{"bundleId":null,"pid":42,"helperVersion":"1.0.8","features":["inputProbe","interrupt"]}`。旧版缺少声明时仍可读窗口和显式检测截图，增强功能不推测可用，未知字段不授予能力。
- 沿用 ICuaPermissionService.testWindowRead，第三参数可选 `{probeWindowCapture:true}`。默认只读窗口且不截图，用户另行选择才允许对 LCode 自身窗口执行一次 include_screenshot。必须校验主进程 PID 和同一次观察的图像引用，控件读取与截图分别给出结论。macOS 辅助功能、录屏权限分别展示，授权不充分时遵守原生访问门槛，不隐式请求授权。
- 只有声明 inputProbe 的受管 Helper 才请求经鉴权的 `permission_status({probeInput:true})`，仅检查模拟器初始化与键盘、鼠标、文字接口，明确提示未实际发送输入。不要使用全屏抓取路径。诊断不上传、不落盘、不返回窗口或图像内容，结果只归属本地 UI 当前工作区。
- 同一页面只允许一次手动检测，切换工作区和关闭插件时废弃旧结果。Linux 无显示、X11 未就绪、输入后端无效、Wayland 输入权限不足、AT-SPI 或输入模拟失败、原生模块加载失败，都要在 Broker 尚未启动时通过受管子进程控制通道传回原因码。未知原因保留通用失败。
- 验收涵盖旧版和新版协商、错误原因透传、截图失败与窗口读取成功独立、输入接口缺失和释放、拒绝匿名探针、重试、键盘操作、远程隐藏及跨工作区迟到响应。真实权限与真实键鼠效果只在相应系统的隔离桌面单独验收。
