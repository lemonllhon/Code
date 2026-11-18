# Antigravity CLI 按需下载

## 产品规则与所有者

- 用户选择 Antigravity CLI 的任一连接方式时，Host 先查找可执行的 `agy`；缺失时从固定官方 manifest 下载本平台版本，成功后进入原登录流程。方法列表、目录、额度、推理和应用启动不触发安装。
- `AGY_PATH`、PATH、常见安装位置的用户 CLI 优先；LCode 不覆盖它们、不修改 PATH、不执行 shell 安装脚本。实际命令仍为 `agy`，公开渠道仍为 `antigravity-cli`。
- provider-node 的托管安装器独占发布状态。Windows 使用 `%LOCALAPPDATA%/lcode-antigravity-cli/agy.exe`；macOS/Linux 使用绝对 `XDG_DATA_HOME` 或 `~/.local/share` 下的 `lcode-antigravity-cli/agy`。兼容补丁与安装器使用同一解析规则，不复用 Magpie 私有副本。
- Windows/macOS 支持 x64、arm64；Linux 支持 x64、arm64 的 glibc/musl。未知组合返回明确的依赖准备错误，不尝试其他架构。
- 下载走现有 Worker 请求网络 owner，继承当前授权代理及取消域。下载与解压有容量上限；manifest 和 payload 使用 HTTPS，SHA-512 校验通过且 `--version` 探测成功后才发布。
- 安装锁按目标文件跨 Worker/进程串行；后到请求重新检查已发布文件。死亡进程锁可回收，不能用等待超时强占存活进程锁。临时文件只归创建者清理。取消贯穿锁等待、下载、解压和探测；取消后不启动登录或发布迟到结果。
- 锁 ticket 绑定 PID、Worker threadId 和唯一标识；Worker 与 Host 共享 PID，父 transport 必须确认该线程退出后回收其 ticket。Host 崩溃后其他进程仅回收已死亡 PID 的 ticket，不能按时间抢占。
- 发布使用同目录 staging + rename；Windows 替换失败恢复旧文件。安装失败保留原副本，并用固定错误码区分下载/校验/不支持平台/安装失败，不把它们称为 Google 拒绝授权。取消保持取消语义。
- 本轮只承接首次按需下载；已有托管版本继续使用。后台自动更新及更新设置没有明确产品入口，继续禁用上游无生命周期计时器。

## 接口及事件顺序

安装器接口为 provider-node 内部 `ensureManagedAgy({ bin, platform, signal })`。Worker 只向适配器提供当前操作取消信号 getter，Renderer 不能提供下载地址、执行路径或目录。测试的临时目录与 HTTP 重写沿用 Host 内部 fixture 注入。

```mermaid
sequenceDiagram
    participant UI as Desktop / 手机 UI
    participant Host as 原授权 owner
    participant Worker as antigravity-cli Worker
    participant Install as 托管安装器 / 文件锁
    participant Official as 官方 manifest / payload
    UI->>Host: 原 authorize 命令
    Host->>Worker: 当前请求网络配置 + 取消域
    Worker->>Worker: 查找用户 CLI / 托管 CLI
    alt 缺失
        Worker->>Install: ensureManagedAgy
        Install->>Install: 获取文件锁，重新检查
        Install->>Official: HTTPS 下载 + SHA-512
        Install->>Install: 解压 / 探测 / 检查取消 / 原子发布
        Install-->>Worker: 就绪
    end
    Worker->>Worker: 原 OAuth / 导入流程
    Worker-->>Host: 原 challenge / credentials 提交通道
    Host-->>UI: 原授权状态投影
```

账号凭据、授权代次和持久化仍由原 Host owner 管理；安装不迁移账号或写入凭据。Desktop continuous 与手机 replayable 继续复用同一 Host 授权请求，不增加队列、协议或第二套业务状态。

## 验收与回归

1. 缺失 CLI 的授权先下载，方法枚举及非授权操作不下载；用户 CLI 存在时零安装请求。
2. 八种平台映射和三平台私有路径；兼容源码解析相同路径。
3. 本地 fixture manifest、原始 Windows 二进制和 POSIX gzip tar 成功；SHA 错误、非 HTTPS 地址、超限、坏包、坏版本探测不发布。
4. 下载/探测/锁等待取消后无发布；并发安装只发布一个有效副本；死亡锁可恢复，存活锁不被抢占。
5. Windows 替换失败保留原副本，临时文件清理；失败后可以重试。
6. 真实打包 Worker 的授权依赖错误与取消回归，UI 中英文说明更新并验证；原 ACP/MCP、模型和账号隔离回归保持通过。
7. 插件惰性初始化构建夹具覆盖生产 adapter 使用的 vendor 导出，包括平台模块的 `ownAgyPath`；夹具不能因过时的导出清单误报生产缺少导出，也不能初始化未选中的供应商。

真实厂商下载、账号登录与各 OS 的原生执行只在明确执行后记为通过；平台参数测试不能冒充原生 OS 验证。
