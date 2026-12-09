# 远程执行账号与启动 Shell 边界

## 产品规则（2026-10-31）

- SSH、WSL、Docker 的连接探测、资源部署和 Server 启动统一采用非交互、非 login 的 `/bin/sh -c`。这是 transport 的启动协议，不读取本机 `integratedTerminalShell`，也不替代远程 Agent 或交互 PTY 自己的 Shell 选择。
- WSL 使用 `wsl.exe -d <distro> -u <user> --exec /bin/sh -c <source>`，直接传递参数数组。命令源码只能由目标 Shell 解析一次；`$HOME`、`$()`、引号、换行和重定向不能被发行版默认 Shell 提前处理。
- WSL 首次解析实际 distro/user/HOME 后，本连接的命令、上传、存在性检查和读取均通过同一账号的执行通道。禁止通过使用发行版默认用户的 UNC 文件接口旁路访问；取消、进度参数的有无不能改变执行账号或上传路径。
- wrapper 内容统一经已有 POSIX literal-file 写入与可执行文件替换接口发布，移除为旧 WSL 二次解析添加的独立本地临时文件上传分支；保留历史损坏 wrapper 的内容检查与修复能力。部署锁保留自己的 stdin 控制协议。
- SSH 继续使用认证 username；Docker 继续使用容器配置的默认用户，不增加用户覆盖设置。root 和普通用户均在自己的 HOME 部署，不自动 sudo/su、修改权限策略或借用其他用户的资源。
- HOME 来自实际执行环境，必须是绝对路径。无可用 HOME、写入被拒绝、命令失败时保留可诊断错误；不把失败当作已部署，不跳过 manifest/SHA/版本校验。
- 本机「常规 → 内置终端 Shell」仅影响本机新建交互 PTY，不再下发给本机或远程 Agent（2026-12-09 解耦更新）。本地与远程偏好桥接在两个 scope 下均不传播 `integratedTerminalShell`；远程终端读取远端 SettingService，本地与远程 Agent 均独立使用各自宿主机的原生自动探测执行环境。

## 所有者、接口与事件顺序

| 事实或职责                   | 唯一所有者                 | 接口                                    |
| ---------------------------- | -------------------------- | --------------------------------------- |
| 连接目标、认证或容器用户选择 | 既有连接配置 / Backend     | `createRemoteBackend`、`IRemoteBackend` |
| bootstrap Shell 语义         | server remote POSIX helper | POSIX argv / SSH command wrapper        |
| WSL 实际身份与 HOME          | 当前 WSLBackend            | 首次身份探测、连接内缓存                |
| 文件访问与子进程             | 同一 Backend               | `upload`、`exists`、`readFile`、`exec`  |
| 部署互斥、组件身份及完成标记 | 既有 remote deploy owner   | 原锁、staging、SHA 校验与 marker        |
| 本机 Shell 设置              | 本机 SettingService        | 原 settings / runtime-preferences 通道  |

```mermaid
sequenceDiagram
  participant H as 窗口 Host
  participant B as 当前 Backend
  participant U as 选定账号的 /bin/sh
  participant R as 远程 Server / Agent
  H->>B: 连接目标与取消信号
  B->>U: 直接 argv / SSH POSIX wrapper，探测身份和环境
  U-->>B: 用户 HOME / 平台
  B->>U: 同账号检查、上传、校验资源
  U-->>B: 真实退出码及错误
  B->>R: 同账号启动 Server，stdio 握手
  R->>H: 既有偏好请求
  H-->>R: 全局偏好，省略本机 Shell 路径
```

不改变 CommandInbox、owner/lease、workspaceIdentity、remoteSessionId、连接取消与 stale generation 屏障。
Desktop `desktop-continuous` 与手机 `web-remote-replayable` 保持原交付边界，共用原 attachment 和 Runtime。

## 验收与证据分类

1. 修改实现前，WSL 回归先证明旧 argv 缺少 `--exec`，且无上传选项的文件操作会访问 UNC；修复后所有操作只使用已解析的 distro/user。
2. SSH、WSL、Docker 各覆盖 root 与普通用户名/HOME：含空格、单引号、中文的路径、字面量 `$HOME`/`$()`、多行命令、二进制上传、缺失文件、失败退出码和 stderr。测试明确标注模拟身份，不将当前 Windows 用户执行的 POSIX fixture 写成 Linux UID 隔离实测。
3. 三种 transport 的 bootstrap 均不运行 login Shell；上传、读取和执行命中同一 HOME。WSL 的进度、取消和无选项上传保持相同身份与所有权语义。
4. 对三种目标，保存本机 PowerShell、POSIX、自定义 Shell 或自动选择后，远程两个偏好 scope 均省略 `integratedTerminalShell`；本地 user-execution 保留显式选择。
5. 提供可显式选择真实 SSH/WSL/Docker 目标的原生验收入口，检查 `id -u`、HOME、文件 owner、读写执行及禁止其他账号目录访问。root 与普通用户目标分别配置；缺少目标时明确 skip，不能冒充通过。
6. 执行定向回归、根 `pnpm typecheck`、`pnpm lint`、changed architecture 与改动文件格式检查。真实环境的运行结果及限制记录在本文。

## 验证记录

使用 Node 24.21.0 / pnpm 10.34.6 验证：

| 检查                                                         | 实际结果                                                                                                      |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| 修复前 WSL 回归                                              | 3 项失败：缺少 `--exec`；root/普通用户文件操作均访问 UNC                                                      |
| `pnpm test:remote-identity`                                  | 47 / 47 通过；包含真实本地 SSH 协议、两种模拟账号、二进制上传、wrapper 原文、取消竞态、HOME 和本机 Shell 隔离 |
| `pnpm test:remote-assets`                                    | 39 / 39 通过；含完整资源部署、mise、下载失败与锁回归                                                          |
| 连接注册表 / 部署锁 / 下载失败 / OAuth relay / SFTP 补充回归 | 32 / 32 通过；部分与资源套件重叠，不累计成独立场景总数                                                        |
| `pnpm test:remote-identity:native`                           | 3 个 transport 套件明确 skip：未配置真实目标；未声称 root/普通 OS UID 实测通过                                |
| `pnpm typecheck`、`pnpm lint`                                | 通过                                                                                                          |
| `pnpm architecture:check --changed`                          | 通过：violations 0、baseline 0、new 0                                                                         |
| 本次 19 个文件格式、`git diff --check`                       | 通过                                                                                                          |
| 功能图谱                                                     | YAML、唯一 ID、边端点、rank 及新增源码种子校验通过                                                            |

`pnpm verify:pre-push` 未通过：发行输入校验通过（3039 项），但 `desktop-agent-sync.test.mjs` 为 6 / 7 通过，内嵌 OAuth `worker-source.ts` 与按当前源码生成的内容不一致。该生成器、worker 源码、provider-node/shared 依赖及 lockfile 均无本次改动，属于当前基线的生成产物失配；本次未重生成无关 OAuth 资产。综合脚本在此停止，Lint/架构的通过结果来自上表单独执行的命令。

生产改动位于 legacy server 模块；desktop 只扩展既有偏好隔离测试。无新增业务状态所有者、协议或依赖边界。
当前执行环境未提供可用 WSL 发行版、Docker CLI 或外部 SSH 测试账号；真实 OS UID、文件 owner 与权限隔离由下述原生入口验收，尚未实跑。未构建或发布桌面安装包。

## 可执行验证入口

- `pnpm test:remote-identity`：运行 transport 回归、真实本地 SSH 协议 fixture、mise 部署和本机 Shell 偏好隔离测试。fixture 身份不等同于真实 OS UID。
- `pnpm test:remote-identity:native`：读取环境变量 `LCODE_REMOTE_IDENTITY_TARGETS_FILE` 指向的仓库外 JSON，连接明确配置的真实目标；未配置时三种 transport 全部明确 skip。配置后缺少任何 root/user 目标都失败，不静默缩减矩阵。

配置结构如下；SSH 认证材料只写入仓库外文件，示例不含凭据：

```json
{
  "ssh": {
    "root": {
      "target": {
        "kind": "ssh",
        "host": "fixture.invalid",
        "username": "root",
        "privateKeyPath": "C:/test-config/fixture-key"
      }
    },
    "user": {
      "target": {
        "kind": "ssh",
        "host": "fixture.invalid",
        "username": "tester",
        "privateKeyPath": "C:/test-config/fixture-key"
      },
      "expectedUid": 1000
    }
  },
  "wsl": {
    "root": { "target": { "kind": "wsl", "distro": "TestDistro", "user": "root" } },
    "user": {
      "target": { "kind": "wsl", "distro": "TestDistro", "user": "tester" },
      "expectedUid": 1000
    }
  },
  "docker": {
    "root": { "target": { "kind": "docker", "container": "identity-root" } },
    "user": { "target": { "kind": "docker", "container": "identity-user" }, "expectedUid": 1000 }
  }
}
```

SSH/WSL 两个账号应处于同一文件系统。Docker 使用分别配置 root/普通默认用户的两个运行容器，并共享 root HOME 的测试卷，以便普通用户真正遇到权限拒绝；也可在 user 项提供预置 root-owned 受限文件的 `forbiddenPath`。仅文件不存在不能算权限拒绝通过。
原生验收不创建账号、启动容器或修改系统配置，只在各目标 HOME 的 `.lcode/remote-identity-<uuid>` 下建立并清理自有 fixture；检查真实 UID、上传二进制字节、文件 owner、多行/引号/变量语义和普通用户被拒绝的写入及读取。
