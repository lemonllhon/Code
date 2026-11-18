# 上游吸收轮次记录：Antigravity CLI 按需下载

## 任务与基线

- 范围：承接 Magpie 已有 agy 下载行为，实现 LCode 缺失依赖按需下载；非全量上游升级。先 spec/失败回归，验证后本地提交，不推送、不发布。
- LCode：`L-GO`，起点 `3d06d351`（3.26.2），工作区干净；freshness 正常 fetch 后 ahead 7 / behind 0。Node 24.21.0、pnpm 10.34.6；架构 baseline/new 均 0。

| 上游    | 当前采用点 / 本轮目标 revision             | fetch/快进                             | 实际审阅范围                                                                                              |
| ------- | ------------------------------------------ | -------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Magpie  | `00d6c8dbfcad6b6cae58fae27d63b549d0770eab` | 本轮未请求全量拉取；使用已检出固定源码 | `internal/provider/pluginsignin.go`、`install.go`、`internal/plugin/host.js` 的 auth.cli 安装/代理/取消链 |
| plugins | `89df5a62c5ab27b426e585eaa852a52f1316162d` | 不变                                   | `packages/agy-cli` install/platform/index 及测试闭包；LCode 已固定同一原字节                              |

| 包/适配 | 旧版本 → 目标                  | 采用方式                                | 原字节/许可/依赖闭包                                      |
| ------- | ------------------------------ | --------------------------------------- | --------------------------------------------------------- |
| agy-cli | 0.1.94 → 0.1.94，revision 不变 | 原授权/ACP/MCP + LCode 托管下载 adapter | vendor 原字节不改；继续使用固定 MIT 声明；无新增 npm 依赖 |

## 候选处置

| 候选                                        | 来源                                  | 差异与收益                                    | 处置                                                 |
| ------------------------------------------- | ------------------------------------- | --------------------------------------------- | ---------------------------------------------------- |
| 登录缺失时下载                              | Magpie auth.cli / plugins install.mjs | 当前 LCode 删除 hook，仅报缺 CLI              | 采用：显式连接请求先准备依赖，成功后原 OAuth         |
| 官方平台 manifest / SHA-512 / 固定 TAR 成员 | plugins install/platform              | 覆盖 Windows/macOS/Linux 8 组合               | 采用：异步 IO、容量限制与完整取消补强                |
| 私有安装且用户 CLI 优先                     | plugins ownAgyPath / agyCandidates    | 不覆盖用户安装、不修改 PATH                   | 采用：LCode 自己的数据目录，同一受控路径解析         |
| 下载并发、失败回滚                          | 上游测试与缺口                        | 上游无跨进程互斥，Windows 发布失败未回滚      | 本地补强：锁与 staging 发布，失败清理/回滚           |
| 启动后 1 分钟及每 6 小时更新                | keepAgyCurrent                        | 无停止接口；LCode 尚无更新设置/就绪状态 owner | 延续暂缓，保留既有禁用补丁，首次安装不扩张为后台更新 |
| HTTP payload URL / 同步 IO                  | 上游 install.mjs                      | 不适合 LCode 下载边界                         | 不采用，改为 HTTPS + 异步、有界 IO                   |

其他 OAuth、非 OAuth 和插件版本无本轮变化；不将本次 scoped 审阅描述成完整上游增量审阅。原先其他上游暂缓项继续由此前轮次清单管理。

## 实施边界与 spec

领域规则、状态所有者、接口和事件顺序见 [antigravity-cli-managed-install.md](antigravity-cli-managed-install.md)。provider-node 唯一安装 owner，原 Host 唯一授权/凭据 owner；仅复用现有授权命令、代理、取消与安全诊断投影。无账号迁移、协议变更、计费请求或新依赖。

补丁：保留 ACP/MCP、Linux 凭据读取、单次派发政策；追加平台私有目录适配。继续移除 `keepAgyCurrent` 与不受 LCode 管理的 `auth.cli` hook。生成 Worker 与声明清单按最终源码刷新。

## 实际验证

- 先行失败：受控目录/诊断契约 0/2；真实打包 Worker 下载、校验与取消场景仍直接返回缺 CLI。UI 新下载错误提示先行回归失败。安装器测试由独立 fixture 覆盖。
- 最终验证如下；平台参数场景与真实 Windows 执行分别记录。

| 验证层                     | 实际入口 / 场景                                                                                              | 结果                                                                                                                               |
| -------------------------- | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| 安装器                     | `node --test`：`agy-cli-install.test.mjs` + `agy-cli-install-platform.test.mjs`                              | 15/15；真实本机 Node 二进制 fixture 下载/探测，TAR、SHA、取消、限额、并发、死亡锁和 Windows 回滚                                   |
| 真实 Worker / 父 transport | `node --import tsx --test`：`agy-cli-install-worker.test.ts`、`agy-cli-install-contract.test.mjs`            | 7/7 + 2/2；三种连接入口、仅授权下载、固定诊断、用户 CLI 优先、复用、取消及确认线程退出后的清理                                     |
| 原 ACP / MCP / 账号边界    | `agy-cli-worker`、`agy-cli-linux-signin`、`agy-cli-mcp-launcher`、`transport-*`、授权及 vendor 20261118 回归 | 55 通过，1 项 POSIX 原生执行在 Windows 明确 skip；沙箱 taskkill 导致 9 项失败，放宽沙箱重跑相关两文件 10/10 通过，未修改断言或阈值 |
| UI                         | readiness 浏览器回归、providerAccountErrors / providerAuthorizationCopy                                      | 1280 中文 + 320 英文 2/2，文案/错误单元 12/12；截图检查无溢出；浏览器测试沿用 force-exit 处理现有残留句柄                          |
| 远端 owner / attachment    | `pnpm test:remote-providers`                                                                                 | 36/36，通过原 Host 授权、恢复和取消边界                                                                                            |
| 构建 / 生成物              | `node scripts/build-desktop-agent-cli.mjs --no-stage`                                                        | 通过：重新生成 2,880,070 字节 Worker、声明清单、CLI 依赖和 18.6 MB 桌面 Agent、必要插件 runtime                                    |
| 构建输入回归               | desktop-agent-sync、desktop-agent-network-alias、notice-artifacts                                            | 17/17                                                                                                                              |
| 根检查                     | `pnpm typecheck`、`pnpm lint`、`pnpm fmt:check`、`pnpm architecture:check --changed`                         | 全通过；架构 baseline/new 均 0                                                                                                     |
| 提交门槛                   | release-inputs index / `pnpm verify:pre-push`                                                                | index 已验证 3100 项输入；提交后 HEAD 门槛实际执行，结果见交付；不进行 push                                                        |

- 真实厂商：本轮不安装真实 CLI、不登录真实账号。参数化平台测试不能代替 macOS/Linux 原生执行。
- 官方分发只读核验：2026-11-18，8 个平台 manifest 均 HTTP 200，版本 `1.5.11`，HTTPS payload 与 128 位十六进制 SHA-512 有效；未下载真实二进制。

## 提交与交付

只提交本轮安装 adapter、锁/退出清理、固定诊断、文案/回归、spec 与 Worker/声明生成物。没有上游包版本或 vendor 原字节变化。实际文件统计与本地功能 commit SHA 在交付回复列出；无推送、合并或发布，也未替换用户已安装客户端。

共 29 文件；手工实现及类型/文案/注册净增 614 行，测试净增 951 行，生成物净增 6 行；vendor 原字节无变更，spec 文档另计。无未提交的无关改动。

## 延续到下一轮

| 未吸收候选        | 原因/价值                                          | 重审条件                                                   |
| ----------------- | -------------------------------------------------- | ---------------------------------------------------------- |
| 托管 CLI 自动更新 | 版本持续可用；现有上游后台计时器缺少生命周期 owner | 明确更新入口、版本状态/回滚与运行中 ACP 使用版本边界后实现 |
