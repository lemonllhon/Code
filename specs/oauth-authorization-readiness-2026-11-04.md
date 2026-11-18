# OAuth 授权准备与方式契约修复

> 当前状态：旧 `antigravity` HTTP 渠道已按 [移除规范](./antigravity-http-removal.md) 删除；Gemini CLI 与 `antigravity-cli` 保留（原 `agy-cli`，见 [重命名规范](./antigravity-cli-channel-rename.md)）。下文旧 HTTP 渠道的规则与验证为历史记录。

承接 2026-11-04 全渠道检查。Grok / Claude 依赖厂商 CLI 是现有产品能力；缺少 CLI 属于准备条件未满足。保留 CLI 登录、续期及原账号隔离，不改用另一套 OAuth 客户端，也不自动下载、安装或执行安装脚本。

## 规则与所有者

- 原 ProviderAccounts 独占 attempt、取消、终态、加密保存和 generation/CAS。准备阶段失败也必须在原 attempts Map 返回可查询的终态，包含固定安全 error 与 diagnostic；不漏掉 challenge 创建前的依赖错误。
- 复用现有 diagnostic.code=dependency 和 phase=preparing。缺失 CLI 的 attempt 结束后仍使用兼容的 failed 状态，但 UI 显示“缺少 Grok Build CLI / Claude Code CLI”及准备指引，使用提示样式，不出现通用“授权失败”或盲目重试建议。HTTP 拒绝、网络、取消和存储错误保留原分类；提交后的依赖错误仍是 completed 的 post-login 告警。
- 原 provider-node 纯分类 helper 统一识别固定依赖错误码和厂商适配器明确的缺 CLI 前缀，供诊断和 Host 安全错误码投影复用；有界读取 cause。不因任意正文包含 CLI/required/install 就误判。UI 不解析原始异常、URL、命令或厂商响应。
- 方法目录是 UI 与 Host 输入规则的共同契约。Kiro startUrl 仅在 loginMethod=enterprise 时必填；region 同条件显示且允许空值，由原厂商实现采用 us-east-1。builderid/portal 不需要企业输入。Worker 的方法投影和 authorize 校验使用同一份规范化 prompts；不把函数传给 Renderer，也不泛化推断任意函数。
- Grok CPA 导入是 Host 上的文件路径导入，标记为 credentials，保留 path 提交，不误用批量上传协议。Qoder PAT 同为 credentials，保持 pat 字段与原授权函数。CLI 依赖在 Grok 三种方式、Claude 相关方式中明确说明。
- 中文名称区分设备码/CPA、个人/团队、普通浏览器/PAT/VPC/专属域。Qoder 根据方法字段契约识别 pat/vpc/dedicated，避免位置移动导致误标；BigModel/Z.AI 团队使用原 catalog 已固定的规范 ID 4，并以真实 driver 测试验证该 ID 对应团队。英文原始名称、提交 ID、凭据格式不改变。
- 生产组件复用原 hooks、组件、国际化和平台接口；无新增状态 owner、缓存、轮询或自动授权。Desktop continuous 与手机 replayable 读取同一 Host 结果；切换、取消、迟到结果规则不变。

```mermaid
sequenceDiagram
  participant U as 桌面/手机表单
  participant H as 原 ProviderAccounts
  participant D as 原 driver/Worker
  U->>H: 当前方式与适用字段
  H->>H: 规范化目录校验，创建原 attempt
  H->>D: 原 authorize
  alt CLI 缺失
    D-->>H: 固定依赖事实
    H-->>U: failed + 安全错误码 + preparing/dependency
    U->>U: 显示缺少具体 CLI 与准备指引
  else 已具备依赖
    D-->>H: 原 challenge
    H-->>U: URL/设备码/回调要求
    H->>H: 原取消、代次与加密提交
  end
```

## 验收

1. Grok/Claude 在 challenge 前抛缺 CLI 错误时，Host 终态可查询、包含具体安全码与 dependency，未保存凭据；不存在泛化识别普通 HTTP 拒绝。
2. 完成阶段缺 CLI、嵌套 cause、旧 Worker 诊断为 unknown 时仍正确分类；已有拒绝/取消/已保存后告警不退化。
3. Kiro 的 builderid、portal、enterprise 三分支通过真实 Worker；企业 URL 必填、region 空值采用默认，非法 region 拒绝；取消释放回调监听。
4. 使用实际全部 25 个渠道的目录核对方式名称、kind、字段及默认/条件；Grok CPA 不再叫设备码，PAT/VPC/专属域和个人/团队明确区分。
5. 宽屏中文与 320px 英文生产组件 E2E：缺 CLI 返回 status 提示，无通用授权失败；Kiro 条件字段、可选 region、提交参数及方法区别均可操作，无横向溢出。
6. 执行受影响授权/生命周期/远端回归、根 typecheck/lint、格式与架构；重建 Worker 和第三方声明，验证提交快照后自动 commit，不推送、不发布。

真实厂商账号完整登录与安装包替换单独记录，受控 HTTP/Worker 与生产组件测试不冒充线上验证。

公共分类契约例：`readAuthorizationDependency(new Error("OAUTH_GROK_CLI_REQUIRED"))` 返回相同固定码；HTTP 403 的正文提及安装时返回 undefined。服务只将这个固定码投影到既有 error 字段，不公开原始错误。

## 实施与验证记录

已先复现 Host 丢失安全 error、CLI 诊断误归 unknown、Kiro 字段/空 region、普通 HTTP 拒绝被误识别及方式名称重复，再实施修复。保持当前 CLI 依赖；没有安装程序、替换正在运行的安装包或修改真实账号。

| 验证                                | 实际结果                                                                                             |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------- |
| 本机真实 driver + Host 的缺依赖路径 | Grok 0/1/2、Claude browser 4 项均返回具体 CLI_REQUIRED、preparing/dependency、credentialsSaved=false |
| 原生驱动整目录                      | 171/171                                                                                              |
| 插件整目录                          | 功能组 510/510；transport-close/preload 8/8，合计 518/518                                            |
| Host 终态、远端、文案、测试分组     | 47/47                                                                                                |
| 25 渠道协商及 Worker 生命周期       | 34/34（含上述 8 项），保留原期限                                                                     |
| 授权界面 E2E                        | 串行隔离后 20/20，覆盖已有授权/导入/取消/语言场景、新 CLI 提示、Kiro 三分支、桌面/窄屏               |
| 静态检查                            | 根 typecheck、lint、fmt:check 退出 0；架构 violations 0 / baseline 0 / new 0                         |
| 生成物                              | Worker 重建 2477849 bytes；声明重生：1203 包版本、35 copied components、18 native archives           |

并行静态/驱动/UI 检查期间采样 CPU 79%，曾有 4 项页面首次导航超时。新 E2E 按现有授权测试约定将冷启动导航与 7 秒交互预算分开，导航采用 30 秒；原有交互、产品及性能断言没有放宽。最终串行完整 20 项均通过。中间重复翻译键、fixture 超出行数及测试定位器问题已修正，不计为通过证据。

截图与本机复现保存在 .artifacts/oauth-readiness；原失败、修复后日志保存在 .artifacts/oauth-audit-2026-11-04。最终提交的快照校验使用原 verify:pre-push/verify:release-inputs，不以未提交工作区替代 HEAD。

暂存快照已通过 3051 项发行输入校验，19 项原有已登记材料记录保留。本修复的 commit SHA 以提交本规格的 Git commit 为准，可用 `git log -1 --format=%H -- specs/oauth-authorization-readiness-2026-11-04.md` 查询。
