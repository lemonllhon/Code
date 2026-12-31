# Desktop channel 1.0.11

1.0.11 修复[受管输入中断清理与 Windows 浏览器原生标签复核](safe-input.md)。输入中断时，Helper 尝试释放本次操作按下的键和鼠标按钮。仅在前台窗口、原生标签栏、选中页与关闭按钮均可复核时，允许使用重新枚举后的非当前标签关闭按钮。保留原有协议、权限与接管边界。

1.0.10 增加[只读指针查询和派发前目标复核](safe-input.md)及[跨进程输入互斥](computer-use-device-lease.md)。客户端协商 `pointerContext` 和 `deviceLease`。前者只代表 Helper 理解查询，无法确认窗口归属时拒绝读取。后者只在启用同用户设备锁时声明，释放未确认时不得转交输入权。

1.0.9 增加 [原生输入与观察可靠性](safe-input.md) 和 [按轮次接管](turn-takeover.md)。客户端分别协商 `safeInput`、`pasteTarget` 和 `turnTakeover`，不能仅凭版本或 `inputProbe` 推断。

受管 Helper 在 broker_info 声明 interrupt、inputProbe、richPaste 和 windowPreview。PiP 使用原有鉴权和代次，Host 显式发送 desktop-connect 后才允许反向展示及剪贴板请求。无新能力的旧端只走原协议。当前展示写者唯一，断线时未决请求失败，不能重放输入。仅传递经校验的活动轮次和可信帧，Mac 优先保留原生窗口。

```text
认证 → 活动写者登记 → 桌面能力握手 → 可信帧展示或剪贴板借用
富文本准备 → 确认剪贴板仍归本次操作，再检查焦点和取消 → 一次快捷键 → 安全释放
断连或替换写者 → 取消在途请求，清除窗口和临时剪贴板
```

覆盖可用与拒绝、断连、取消、粘贴清理、旧版、跨会话隔离，打包版须与源码版本及能力一致。

## macOS 原生预览短帧

上线前在 macOS 26.7.3 复现原生读取停在 Foundation 的 readDataOfLength，短命令在 stdin 保持打开时无法得到回执。Swift 的 StdinCommandReader 是唯一的输入缓冲区所有者。每次可读时最多取 64 KiB，收到换行立即提交，不以填满缓冲区或关闭输入作为消息边界。保留长度预算、单条在途、失败关闭和分片合并。

```text
Helper 写入短命令并等待 → 串行读取可用字节 → 按换行切分 → AppKit 更新 → 同 id 回执 → 恢复监听
```

macOS 两个架构的原生打包测试在签名解档后启动真实 Swift 展示器，用合成图依次测试展示、隐藏与关闭，不读取用户桌面，不依赖辅助功能或录屏授权。
