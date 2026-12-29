# 辅助进程分项诊断

启动失败 → 受管子进程 IPC error.reasonCode → Host 仅显示识别的固定原因。
启动成功 → 经鉴权的 permission_status({probeInput:true}) → 初始化原生模拟器 → 仅检查方法存在性 → 释放 → 返回 keyboard、pointer、text 三个布尔值。

- Linux 在绑定 Broker 之前检查图形会话、AT-SPI、Wayland 输入权限及输入模拟。错误码与提示分开，不向界面转发原生异常。
- 只有支持该探针的 Helper 声明 inputProbe，只有通过认证的请求可触发。不得在探针中截图、发送键鼠事件、写剪贴板或修改应用。接口缺失、初始化或清理失败不得报告成功。
- 验收覆盖启动错误码、部分方法缺失、只读探测、释放、匿名拒绝及旧版 Host 兼容。
