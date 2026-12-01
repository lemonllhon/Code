# macOS 电脑控制 Helper 安装校验

## 普通 macOS 安装版的架构校验

LCode 5.4.6 在未安装 Xcode Command Line Tools 的 Intel Mac 上调用 `/usr/bin/lipo -archs` 校验随包 Helper。该命令在 Helper 启动前失败，设置页因此无法取得辅助功能和屏幕录制的授权状态。

- `createCuaHelperInstaller` 继续负责随包、临时及最终 Helper 的校验。默认架构读取器使用异步文件读取解析 Mach-O 的薄文件头或通用二进制的架构表和对应切片头。普通用户运行安装版无需安装开发工具。
- `x86_64` 和 `arm64` 分别匹配相应的桌面构建。`x86_64h`、`arm64e` 等专用架构仍按各自身份识别。截断、越界或切片身份与架构表不一致时停止安装，并沿用现有错误诊断和回滚流程。
- 验收覆盖 Intel、Apple Silicon、FAT32/FAT64、损坏文件及架构不匹配。真实 macOS x64 包验证 Helper 启动和两项系统授权读数，实际控制与抓屏能力由系统授权后的功能探针确认。

```text
Host / Main 请求安装 → Installer 读取并校验 Mach-O 架构 → 执行现有安装事务
                       └─ 读取或格式错误 → 返回安装失败，保留已有 Helper
```

## 独立发版后的安装与复用

桌面安装包携带对应架构的完整 Helper。安装器继续读取 Helper 的 bundle ID、版本、构建号及架构。首次从旧桌面版本迁移时，版本发生变化的 Helper 进入已有安装事务。随后两个桌面版本携带同一份已签名 Helper 时，新启动的 Host 复用既有安装路径；验收比较已安装可执行文件的文件标识并统计复制次数。真正更新 Helper 时，最终校验失败须恢复原文件，下一次启动可重试。

## 更新后权限结果的诊断

Local Host 在权限查询结束后记录本代 Helper 的授权结果。每项记录包含常驻 Helper 报告的辅助功能与屏幕录制状态、新进程录屏预检的返回值、实际执行的功能检测结果和 Helper 代次。仅 `getStatus OK` 无法解释升级后设置页的红点。诊断字段只包含枚举、数字及布尔值，省略窗口内容、应用列表、路径与凭据。

```text
当前 Helper 读取系统授权 → Local Host 请求短命 Helper 检查录屏 → 按显式请求验证截图
                         → 再次确认 Helper 仍有效 → 日志和设置页接收同次查询结果
```

验收覆盖常驻与新进程返回值不同、预检不可用、普通刷新未执行截图，以及查询中途 Helper 被释放。已知构建升级时间可以和同一轮权限结果对照。

## 系统权限界面的 Helper 图标（2026-11-29）

Helper 的 Info.plist 缺少图标配置，包内也没有对应资源，macOS 因此显示通用图标。
`stageMacCuaHelperApp` 复用桌面端已有的 LCode `build/icon.icns`，在签名前复制到
`Contents/Resources/LCode Computer Use.icns`，由 `CFBundleIconFile` 指向该文件。
图标作为固定资源进入完整性清单，随新构建的 Helper 安装。回归验证 plist 引用、资源字节和清单摘要，
并在 macOS 对嵌套签名后的实际包验证系统能读取其图标。

## 发行包启动回归（2026-11-29）

macOS 15.2 Intel 上的 LCode 4.9.0 随包 Helper 和已安装副本均通过系统验签，但 SEA 启动均因
`Contents/_CodeSignature/CodeResources` 的 SHA-256 不一致而在 IPC 握手前退出。
本机预签会生成该文件，随后嵌套发行签名重写它。

- `stageMacCuaHelperApp` 继续生成唯一的资源清单。清单不收录 bundle 根签名资源
  `Contents/_CodeSignature/CodeResources`，其完整性由现有系统验签负责。
- SEA 启动仍校验 Info.plist 与 runtime 文件集和固定资源摘要。主 executable、PiP、原生模块
  继续沿既有签名可变路径规则处理。新构建沿既有版本号触发安装器替换旧 Helper。
- macOS 原生测试用真实 Node SEA 和 Swift PiP 完成临时包封印及外层嵌套签名。签名完成后启动
  Helper 并确认进入入口模块。跨平台回归模拟签名资源改写，同时验证 runtime 内同名目录下的文件仍受摘要校验。

```text
Stager 封印 Mach-O → Stager 写资源清单 → 签名工具重写 CodeResources
  → Installer 按签名策略验签 → SEA 验证运行资源 → Helper 入口
```

Intel macOS 15.2 的 13 项打包测试全部通过，包含真实 SEA 注入、Swift PiP 编译、嵌套签名和签名后启动。
另外使用实际 Helper runtime 在隔离目录打包、验签并安装，生产 Host 完成 IPC 握手和健康检查。
LaunchServices 录屏预检在用户授权后返回 `granted`。

## 已确认问题

macOS 安装版日志记录 `Helper installation failed: ... path is not an application bundle`。
源码将合法 `.app` 复制到 `.app.install-<nonce>` 后交给真实身份校验器；后者要求目录以
`.app` 结尾，因此首次安装及升级都会被拒绝。旧测试替换了身份校验器，没有覆盖此冲突。

## 产品规则与所有者

- `createCuaHelperInstaller` 唯一负责安装事务、验证、替换、回滚和临时文件清理。
- 临时根目录位于已有 installRoot 内，以私有权限创建；其内部保留原 `.app` 文件名。
- 临时包与最终包继续经过同一真实身份校验，不放宽扩展名、目录边界、bundle id、架构或签名规则。
- 首次安装成功后可复用；升级成功才替换旧包；复制或最终验证失败后清理临时根并恢复旧包。
- 不改变插件启停、Broker capability/generation、TCC 主体、Windows/Linux 路径和会话生命周期。
- 默认 `installRoot` 在 `LCODE_HOME` / `ZCODE_HOME` 未设置时统一落到 `~/.lcode/computer-use`，与 `desktopRuntimeEnv` 及日志目录保持一致。
- Preview 发行包在 Desktop Main（授权引导/拖拽）与 Local Host（运行启动）之间使用同一 `preview` 安装变体，避免引导和运行指向两份不同 `.app`。
- `ensureInstalled()` 对同一 `installRoot` 使用进程内队列与锁文件串行化，防止 Main 与 Host 并发安装/升级时在 rename 和回滚阶段互相破坏。
- 非打包开发态显式注入 `bundledHelperAppPath` 时不剥离 `LCODE_CUA_HELPER_ALLOW_UNSIGNED_LOCAL`；`services` 解析随包路径尊重调用方传入的 `env`，不回退到未打包 `Electron.app` 资源目录。
- 独立发布脚本重试草稿发布时，自动清理 GitHub 中断上传遗留的 `state: "starter"` 资源后再重新上传。
- macOS Local Host（`packages/desktop/src/host/index.ts`）不覆写 `process.title`，保留 Electron `utilityProcess.fork()` 的原始 `--utility-sub-type=node.mojom.NodeService` 参数（进程识别由 `serviceName` 与主进程注册表承担），避免 `uv_set_process_title` 改写 `argv` 导致 Helper 侧 `verifyMacHost()` 握手失败。
- macOS Helper 在 `receiveMacBootstrap()` 校验失败时，在关闭 bootstrap socket 之前将错误原因写入 `--exit-log`（`startup_failed` 事件）；Host 侧 `launchManagedMacHelper()` 遇到 `Incomplete Helper bootstrap frame.` 时读取本次启动后的最新 `startup_failed` 原因并附加到错误消息中，不再吞掉根因。

```mermaid
sequenceDiagram
  participant Host
  participant Installer as Helper Installer（事务所有者）
  participant Verifier as 身份/架构/签名校验器
  Host->>Installer: ensureInstalled
  Installer->>Verifier: 校验随包 Helper.app
  Installer->>Installer: 创建私有 installRoot/临时根/Helper.app
  Installer->>Verifier: 校验临时 Helper.app
  Installer->>Installer: 旧包备份，原子改名为最终 Helper.app
  Installer->>Verifier: 校验最终 Helper.app
  alt 成功
    Installer->>Installer: 清理备份及临时根
    Installer-->>Host: 最终 appPath
  else 失败
    Installer->>Installer: 清理失败新包/临时根，恢复备份
    Installer-->>Host: 原始安装错误
  end
```

## 验收

使用真实文件系统与 `resolveHelperPermissionSubjectIdentity`；仅替换平台命令（plist、架构、签名）。
覆盖带空格路径、首次安装、重复调用复用、构建升级、复制失败、最终验证失败回滚、临时根清理。
在 macOS 实机对真实随包 Helper 执行身份校验与隔离临时目录安装回归；不修改已安装应用或用户配置。
实际桌面操作仍需 macOS 授权及重新构建后的完整产品链路验证。

## 本次验证记录（2026-10-23）

- 修复前新增真实文件系统回归复现相同 `invalid_helper_bundle`；修复后首次安装、复用、升级、失败回滚和清理通过。
- macOS 15.2 x64、应用 3.20.7 的真实随包 Helper 在隔离临时目录安装/校验/复用成功，
  使用现有 IPC challenge 和 capability/generation 启动后健康检查成功。
- 只读权限查询返回 accessibility/screen recording 均为 denied，`list_apps` 明确返回系统辅助功能权限错误。
  没有请求或修改系统授权，未修改安装应用、用户配置或插件目录；临时 Helper 关闭并清理诊断目录。
- 因系统授权未授予，未宣称实际鼠标/键盘/截图及重新构建后的完整模型链路已通过。
