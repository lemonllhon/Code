# macOS Helper 权限检测

macOS 管理两项授权。设置页展示已安装的 LCode Computer Use 进程通过 Apple 公开只读接口查询到的授权状态。Helper 在自己的进程内分别调用 `AXIsProcessTrusted` 和 `CGPreflightScreenCaptureAccess`。返回 true 对应 granted，false 对应 denied，接口加载或调用失败对应 unknown。预检不触发授权弹窗。

xa11y 0.15.0 的 macOS provider 在枚举应用之前同时检查辅助功能和窗口可见性。截图失败也可能由显示器状态、绑定或图像编码引起。功能验证的结果与授权状态分别传递。已授权时用现有应用列表和有效截图检查功能，其失败只更新对应 probe。诊断给出能力及固定原因，不返回窗口内容。Windows 与 Linux 沿用各自的能力检查。

```text
设置页 → Host → 签名 Helper → 两项原生预检 → 已授权项各自执行功能检查 → 设置页
录屏重新检测 → LaunchServices → 同一 Helper 的新进程 → 只读录屏预检 → Host
```

打包时为独立 Helper 携带锁定版本 koffi 的目标架构模块，连同运行代码一起参与资源清单与嵌套签名。升级由现有 Helper 安装器负责。验收覆盖分项授权、授权后功能检查异常、预检不可用、新进程预检跳过截图，以及 Intel 和 Apple Silicon 包的资源闭包。

普通 `permission_status` 不抓屏。只有已通过现有 capability 与 generation 校验的 Host 可以通过 `probeScreenCapture: true` 显式请求截图检查；该接口只返回检查结果。辅助功能的应用枚举仅在所依赖的两项 macOS 授权都已确认时执行。主动请求授权模式保留原有显式访问行为。
