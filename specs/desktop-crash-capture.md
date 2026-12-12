# 桌面崩溃采集启动

桌面主进程的 `appCrashCaptureBootstrap` 统一管理 Electron 崩溃采集启动。先设置当前数据目录的 `crashDumps`，归档上次运行的稳定转储，再决定是否交给 ARMS。保留现有当日归档、文件数量和总容量规则，不迁移数据。

- 遥测关闭、端点缺失或只有空白时，启动本地采集，`uploadToServer` 为 `false`。
- 配置有效时，等待 ARMS 初始化。仅在初始化期间观察 SDK 对 Electron `crashReporter.start` 的成功调用，退出初始化时恢复原方法。SDK 已启动的原生采集器继续工作，后续初始化失败也不能重复启动。
- SDK 跳过采集、抛出异常或返回拒绝且尚未启动采集器时，启动本地采集。采集失败记录日志，应用仍可创建窗口。仅在 SDK 初始化成功后启用依赖它的遥测和用户身份更新。
- 测试覆盖无端点、总开关关闭、远端正常、未启动原生采集、启动前失败、启动后失败以及本地启动失败。验证顺序、单次启动、恢复方法引用和本地禁止上传。

```mermaid
sequenceDiagram
  participant M as 桌面主进程
  participant C as 崩溃采集启动模块
  participant A as ARMS
  participant E as Electron
  M->>C: 设置转储路径并归档
  opt 启用遥测且配置了端点
    C->>A: 等待 SDK 初始化
    opt SDK 启动采集
      A->>E: start
    end
    A-->>C: 成功或失败
  end
  opt 尚未启动原生采集
    C->>E: 本地 start，关闭上传
  end
  C-->>M: SDK 就绪状态
```
