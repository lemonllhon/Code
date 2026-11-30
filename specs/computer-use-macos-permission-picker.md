# macOS 系统与 App 保护覆盖授权

客户录屏中，macOS 已启动原生拖拽，但在 System & App Protection Override 列表释放后没有添加 Helper。Apple 从 macOS 27.3 beta 2 起改为通过系统选择器添加请求权限的应用。[Apple 开发者公告](https://developer.apple.com/news/?id=oqng0zjk)

- Desktop Main 按系统产品版本和当前权限阶段决定引导方式。27.3 起的控制权限阶段引导用户通过系统设置的「＋」选择 Helper，并由用户审核系统提示。较早版本的控制权限和所有版本的屏幕录制沿用原生拖拽。
- 浮窗显示安装校验得到的 Helper 名称。点击「复制应用路径」复制同一已验证 Helper 的完整路径，再在系统文件选择器中用 Shift-Command-G 前往。未完成准备时禁用复制，路径失效时重新准备。
- Main 仅接受当前系统选择器浮窗发出的复制请求。复制复用拖拽前的 Helper 指纹检查，系统设置返回后仍由现有授权流程验证身份和权限结果。浮窗根据每次阶段更新重置复制反馈。
- 使用现有控制权限设置链接。录屏中的新版系统已出现在系统设置的 System & App Protection Override 页面。
- 两种模式均提供「收起」按钮。Desktop Main 仅接受当前可见浮窗自己的请求。收起只隐藏本阶段引导并停止定位，系统确认与返回监听继续；下一个权限阶段可以重新显示浮窗。系统是否授权由返回后的检测决定。

```mermaid
sequenceDiagram
    participant Main as Desktop Main
    participant Panel as 授权浮窗
    participant User as 用户
    participant Settings as macOS 系统设置
    Main->>Settings: 打开权限页面
    Main->>Panel: 下发权限阶段与引导方式
    Panel->>Main: 预热已验签 Helper
    User->>Panel: 复制 Helper 路径
    Panel->>Main: 请求复制
    Main->>Main: 核对来源、阶段及 Helper 指纹并写入剪贴板
    User->>Settings: 点＋并选择 Helper，处理系统提示
    alt 用户返回 LCode
        User->>Main: 返回应用窗口
        Main->>Main: 重新检查 Helper 身份与权限
    else 用户在引导期间退出 LCode
        User->>Main: 退出应用
        Main->>Main: 取消所有参与窗口的请求并释放浮窗
    end
```

自动验收覆盖 27.2、27.3 及之后版本，验证选择器模式下不可拖拽、可复制路径，以及切换到录屏阶段后恢复拖拽。系统原生验收在 macOS 27.3 实机上从 LCode 打开控制权限页，使用「＋」添加 Helper，处理系统提示后返回 LCode 重新检查权限。

在系统设置尚未返回时退出 LCode，Main 通过原有 IPC 取消结果结束引导。若用户在退出确认框选择留下，引导继续等待。确认退出时，参与窗口不弹失败提示，也不取得重启 Helper 的恢复权。下次启动时按当前 Helper 的检测结果显示权限。若系统设置打开失败，参与窗口仍能看到具体错误。

## 多窗口生命周期、定位与返回检测修复（2026-11-30）

- 权限拖拽浮窗由引导会话单一持有生命周期：非首发加入窗口不创建冗余窗口监听器，首发窗口取消/关闭后不再销毁仍被会话复用的浮窗；已销毁的浮窗实例禁止在 `show()` 中复活，避免泄漏 `screen-saver` 层级窗口。
- `waitForCuaApplicationReturn` 在注册监听器时若应用已处于非焦点状态（例如前置准备阶段用户已切到系统设置），允许前台采样建立系统设置出现证据，避免卡死至 2 分钟超时。
- 多显示器场景下，浮窗按系统设置窗口所在显示器的 `workArea`（`screen.getDisplayMatching`）定位，不再强行夹回主屏；`macos-window-bounds` 改按进程 `bundleIdentifier == "com.apple.systempreferences"` 匹配，兼容所有系统语言。
- 浮窗初始状态同时兼容 `ready-to-show` 与页面脚本就绪握手，避免 `<script type="module">` 竞态丢状态；仅在 Main 实际启动原生拖拽后，拖拽结束才隐藏浮窗。
