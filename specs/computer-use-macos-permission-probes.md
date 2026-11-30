# macOS Helper 权限检测

macOS 管理两项授权。设置页展示已安装的 LCode Computer Use 进程通过 Apple 公开只读接口查询到的授权状态。Helper 在自己的进程内分别调用 `AXIsProcessTrusted` 和 `CGPreflightScreenCaptureAccess`。返回 true 对应 granted，false 对应 denied，接口加载或调用失败对应 unknown。预检不触发授权弹窗。

xa11y 0.15.0 的 macOS provider 在枚举应用之前同时检查辅助功能和窗口可见性。截图失败也可能由显示器状态、绑定或图像编码引起。功能验证的结果与授权状态分别传递。已授权时用现有应用列表和有效截图检查功能，其失败只更新对应 probe。诊断给出能力及固定原因，不返回窗口内容。Windows 与 Linux 沿用各自的能力检查。

```text
设置页 → Host → 签名 Helper → 两项原生预检 → 已授权项各自执行功能检查 → 设置页
录屏重新检测 → LaunchServices → 同一 Helper 的新进程 → 只读录屏预检 → Host
```

打包时为独立 Helper 携带锁定版本 koffi 的目标架构模块，连同运行代码一起参与资源清单与嵌套签名。升级由现有 Helper 安装器负责。验收覆盖分项授权、授权后功能检查异常、预检不可用、新进程预检跳过截图，以及 Intel 和 Apple Silicon 包的资源闭包。

普通 `permission_status` 不抓屏。只有已通过现有 capability 与 generation 校验的 Host 可以通过 `probeScreenCapture: true` 显式请求截图检查；该接口只返回检查结果。辅助功能的应用枚举仅在所依赖的两项 macOS 授权都已确认时执行。主动请求授权模式保留原有显式访问行为。

正式桌面版通过 Launch Services 启动已验签、已安装的独立 Helper。常驻控制和单次预检均归属这份 .app。仅更新桌面时复用同版本组件。Local Host 拥有启动与停止，Helper 拥有两项原生授权读数。系统返回后的功能验证复用同一个常驻进程。新进程只读录屏预检可以发现撤销；单独的新进程授权不能把仍不能录屏的常驻 Helper 显示为可用。

```text
Local Host 开启单次私有套接字 → Launch Services 启动已验证的 Helper → 返回真实 PID
Helper 核对内核提供的 Host 身份 → Host 核对连接 PID 与启动结果 → 交换一次性 challenge 与凭据
Helper 建立 broker → Host 核对健康响应的 PID 和 bundle ID → 才允许实际控制
```

## 状态恢复、探针真实性与关停可靠性（2026-11-30）

- 录屏权限在引导外或取消后被授予时，新进程预检返回 `granted` 而常驻 Helper 仍非 `granted`，状态映射为 `unknown`（待重启生效）。设置页对屏幕录制处于 `unknown` 时提供「重启」入口（而非死锁在「打开系统设置」），重启 Helper 后由新常驻进程重新验证。
- 前端权限状态缓存的 `withStickyProbes` 仅在只读刷新（未执行抓屏探针）时保留上次已确认的 `screenCaptureProbeOk`；不得覆盖真实的 `accessibilityProbeOk === false` 或显式 `includeFunctionalProbes: true` 的抓屏失败结果。
- macOS PiP Presenter `dispose()` 必须清理退出等待定时器，避免拖住 Helper 进程 5 秒触发 `helper_shutdown_unconfirmed`。`createProductCuaHelperHost` 保留 `launchResult.terminate` 句柄，RPC `shutdown` 未能在宽限期内退出时主动调用 `terminate()` 回收进程。
