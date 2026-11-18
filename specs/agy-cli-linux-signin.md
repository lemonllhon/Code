# local agy CLI 的 Linux 登录态

## 规则、边界与所有者

- 修复默认账号在 Linux 恒为 unknown 的缺口；覆盖导入已有登录、显式 Google 登录完成后的身份确认、模型目录、额度和推理前的身份检查。
- agy 仍独占凭据和 ACP 会话，Host ProviderAccounts 独占连接、CAS、取消及 grant。adapter 只读凭据，不复制 token、不续签、不启动登录、不写系统钥匙环。
- 隔离账号优先使用原 account scope 的 token 文件，绝不查询默认账号。默认 Linux 账号在 SSH、WSL、容器或无 D-Bus 会话时读取 HOME 下 `.gemini/antigravity-cli/antigravity-oauth-token`；其他 Linux 会话只读取 Secret Service，不在错误时退回另一种存储。HOME 未指定时使用系统 home。
- Secret Service 按 go-keyring 的 `service=gemini` / `username=antigravity` 精确查找。使用 `secret-tool search --all`，不传 `--unlock`，只接受唯一且可读取的匹配项，防止后台检查弹出解锁窗口或选择其他 collection 中的账号。
- 文件 ENOENT / 空搜索为 missing；文件权限错误为 unknown。钥匙环缺读取工具、会话错误、锁定、多个匹配项或输出格式变化均返回固定 `OAUTH_AGY_KEYRING_REQUIRED` 准备诊断，不伪装成缺 agy CLI、Google 拒绝或退出登录。原始命令输出和 token 不进入错误、UI 或日志。
- API key / ADC / Vertex 环境和显式 skip 沿用上游保护，不拿默认 Google 存储替代。macOS / Windows 原读取路径不变。构建副本增加 Linux reader，原 vendor 固定字节和哈希不变。
- 身份、token 和登录态共用同一个 reader；仅原上游登录态缓存保留，身份每次重新读取，账号变化时在 ACP 派发前拒绝。没有新的持久化、lease、重放或异步提交路径；Desktop continuous 和 Mobile replayable 都复用原 Host 事件。

```mermaid
sequenceDiagram
  participant Host as Host ProviderAccounts / Runner
  participant Worker as account Worker
  participant Store as agy 文件 / Secret Service
  participant CLI as agy ACP
  Host->>Worker: 授权回调 / 当前 grant / signal
  Worker->>Store: 按 account scope 只读当前登录
  Store-->>Worker: raw 或 missing / unknown / 固定依赖错误
  Worker->>Worker: 解析邮箱并校验 grant.accountId
  alt 身份一致
    Worker->>CLI: 原目录 / 额度 / prompt 路径
    Worker-->>Host: 原结果（沿用 CAS / 取消规则）
  else 缺依赖或身份不一致
    Worker-->>Host: 准备诊断 / 身份错误，不派发
  end
```

## 回归验收

1. Linux 默认文件登录的邮箱、token、过期和可续签事实一致，支持中文/空格路径；文件切换账号立即可见。
2. SSH / WSL / 容器 / 无 D-Bus 仅读文件；桌面 D-Bus 仅读唯一解锁的钥匙环项，不接受陈旧文件作为降级。
3. Secret Service 测试断言精确命令及无 unlock；覆盖多行 JSON、编码值、缺项、锁定、多个项、缺 secret-tool、超时及畸形输出；诊断不含凭据或 stderr。
4. 隔离账号、skip、API key、macOS 和 Windows 路径不进入 Linux reader；构建副本中的 storedEmail / storedToken / readStoredSignIn 确实接入同一个 reader。
5. 新诊断通过既有依赖契约和中英文准备提示展示；桌面/手机尺寸的授权 E2E 不显示“授权失败”。
6. 执行目标回归、完整 provider routing、typecheck、lint、格式、架构、Worker 重建与生成物/许可核验。本机没有可用 Linux 运行环境时，明确区分 Linux 条件夹具和真实 Linux / Google 验证。

## 协议依据

- 固定上游 `agy-cli/account.mjs` 的隔离文件规则，以及 `index.mjs` 的 fileSignIn / geminiDirArgs。
- [go-keyring Secret Service 属性](https://github.com/zalando/go-keyring/blob/master/keyring_unix.go)。
- [libsecret secret-tool search 的无 unlock 行为及输出](https://github.com/GNOME/libsecret/blob/master/tool/secret-tool.c)。实现独立编写，只调用工具，不复制这些项目的源码。

## 本次验证记录（2026-11-18）

- 先运行新增失败回归：16 项中 13 项失败，确认默认文件与钥匙环均未读取；实现后补齐容器/内核标记与系统 home 测试，17/17 通过。
- `pnpm test:provider-routing`：45 项时序 + 1716 项功能通过，包含真实 Worker / 假 ACP 的既有完整调用回归。
- `provider-authorization-readiness.test.mjs`：1280 中文、320 英文共 2/2 通过；已检查实际截图中的 keyring 准备提示与换行。
- `pnpm typecheck`、`pnpm lint`、`pnpm fmt:check` 通过；`pnpm architecture:check --changed` 为 0 violations / 0 baseline / 0 new。改动位于原 provider-node 和 UI 边界，未增加账号 owner、状态写入或协议。
- Worker 已重建，`desktop-agent-sync.test.mjs` 7/7 通过；许可材料按实际依赖重新生成，vendor 原字节与 pins 不变。
- Windows 主机的 WSL 清单没有已安装发行版；未运行真实 Linux Secret Service、真实 agy Google 登录或线上推理。Linux 条件夹具和 Windows 上的实际 Worker 验证分别计数，不宣称真实 Linux 全链路通过。
- 提交前核验 index 与生成输入；本次仅创建本地修复提交，不推送、不发布、不更新运行中的旧安装包。
