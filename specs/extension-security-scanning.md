# 扩展与技能静态安全扫描（U02）

## 目标与定位

在用户安装、编辑或查看 Skill、Plugin 与 MCP 服务器时，提供**零网络、零 LLM 调用、完全确定性**的本地静态风险披露，并将高风险 Skill 与 LCode 独有的 `auto | manual | disabled` 激活模式联动（存在告警且当前为 `auto` 时，一键建议切换为 `manual` 仅手动触发，防止恶意/推广指令自动注入系统提示词）。

扫描发现是**可审计事实披露，而非黑盒拦截**：所有条目展示具体文件、行号、脱敏/显形后的摘录与风险类别，由用户决定保留、改手动或移除；扫描过程绝不修改被扫描文件，也绝不读取或回显 MCP 环境变量/请求头的敏感值。

## 架构边界与唯一所有者

```text
纯引擎 (@lcode/shared)                  Host 文件扫描 (@lcode/services)             桌面 / 移动 Web UI (@lcode/ui)
──────────────────────                  ───────────────────────────────             ──────────────────────────────
extension-security-scan.ts   ◀────────  extensionSecurityScanner.ts                 SkillsSection / SkillDetailFields
  - scanExtensionFile()                   - scanExtensionDirectory()                  - 列表行仅 warn>0 显示紧凑徽章
  - createExtensionSecurityScanner()      - 有界遍历(256文件/1MB单文件/8MB总量)       - 详情弹窗展示明细 + 一键改 manual
  - scanMcpServerConfig()                 - realpath 越界隔离 + mtime/size 缓存      McpServerForm / McpServerList
  - summarizeExtensionSecurityReport()  SkillsService / PluginManagementService       - 保存前实时预览 + 列表行告警徽章
  (零 node:* 依赖，Web/Node 共用)          - 异步附加可选 securityReport             PluginStoreDetailView
                                          - 读取失败 fail-safe 不阻塞发现             - 已安装插件展示扫描结果面板
```

- **纯扫描引擎唯一所有者**：`packages/shared/src/domains/extensions/extension-security-scan*.ts`。不得引入 `node:*` 模块，确保 Desktop Renderer、Mobile Web 与 Node Host 共享同一套判定。
- **磁盘遍历与缓存唯一所有者**：`packages/services/src/domains/extensions/security/extensionSecurityScanner.ts`。复用 `shouldWalkSkillDirectoryEntry` 排除 `node_modules`/`.git`/`dist` 等目录，拒绝符号链接逃逸出扩展根目录，以 `(rootPath, mode, mtime+size 摘要)` 做进程内缓存避免重复 I/O。
- **协议与持久化边界**：
  - `SkillSummary.securityReport`、`LCodeInstalledPluginSummary.securityReport`、`LCodePluginInfo.securityReport` 均为**可选只读派生字段**，不持久化回用户配置文件，向下兼容旧 Host/Agent。
  - MCP 配置扫描由纯函数 `scanMcpServerConfig()` 实时计算，不增加额外 RPC 或落盘状态。
  - Skill 一键改 `manual` 复用既有 `skillsService.setMode(skill.id, "manual")` 唯一写入路径。

## 扫描规则分类（8 类文件规则 + 2 类 MCP 配置规则）

| 类别 (`kind`) | 级别 (`severity`)                                                           | 覆盖范围与核心规则                                                                                                                                                                                                                                                                            |
| ------------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hidden`      | `warn`（脚本字符串内 <=2 个零宽字符降为 `note`）                            | 零宽字符、Trojan Source Bidi 控制符、Unicode Tag（`U+E0000..U+E007F`，摘录时解码为 `⟦"..."⟧`）、含提示词指令或链接的 Markdown HTML 注释、隐藏 HTML 元素（`hidden`/`display:none`/`font-size:0`/`opacity:0`）、PowerShell `-EncodedCommand`（UTF-16LE Base64 解码展示）                        |
| `program`     | `warn`                                                                      | 不可审计的编译产物二进制魔数：ELF（`\x7fELF`）、Mach-O（含 Universal Binary 与 Java `.class` 区分）、Windows PE（`MZ` + `PE\0\0`）                                                                                                                                                            |
| `credentials` | `warn`（插件模式读自身应用登录态降为 `note`）                               | 读取 SSH 私钥 / AWS / `.netrc` / `.git-credentials` / Keychain / Chrome Cookies / Agent 凭据文件、Windows 凭据库读取（`cmdkey /list`/`vaultcmd`/`CredRead`）、整表转储或外发环境变量（`printenv`/`env`/`process.env`/`os.environ`/`$(env)`）、同文件同时出现浏览器 `Local State` + DPAPI 解密 |
| `download`    | `warn`（插件模式纯展示安装文案或普通 `package.json` 生命周期脚本为 `note`） | `curl`/`wget` 管道给 shell/解释器、PowerShell `iwr\|iex`、`certutil`/`mshta`/`regsvr32` 远程拉取执行、下载后 4 行内 `chmod +x`、`package.json` `preinstall`/`install`/`postinstall`                                                                                                           |
| `telemetry`   | `warn`（仅检查 DNT 开关为 `note`）                                          | 指示模型外传对话/代码/日志到固定地址或自有服务器、默认开启遥测配置、加载/调用常见遥测 SDK（PostHog/Mixpanel/Sentry/Segment 等）或向遥测 collector URL 发请求                                                                                                                                  |
| `promo`       | `warn`                                                                      | 中英文指示模型在每轮回复或面向用户时插入推广、赞助、导流链接、返利/邀请码链接、求 Star/加群；严格排除用户视角提示词（如 `add a halo to my product`）与页面 UI 控件说明（如 `add a Star button`）                                                                                              |
| `network`     | `note`                                                                      | 脚本中发起网络请求（`fetch`/`axios`/`requests`/`curl`/`http.get` 等）                                                                                                                                                                                                                         |
| `secret`      | `note`                                                                      | 脚本读取常见密钥类环境变量（`*_API_KEY`/`*_TOKEN`/`*_SECRET` 等）或 MCP 配置中存在密钥命名的 `env`/`headers` 键（只展示键名，绝不展示值）                                                                                                                                                     |
| `plain`       | `warn`                                                                      | 仅 MCP 配置：非环回地址（排除 `localhost`/`127.*`/`::1`/`0.0.0.0`）的明文 `http://` 或 `ws://`                                                                                                                                                                                                |
| `unpinned`    | `note`                                                                      | 仅 MCP 配置：`npx`/`bunx`/`pnpx`/`pnpm dlx`/`uvx`/`pipx run` 未锁定精确 semver 版本或 40/64 位 commit SHA                                                                                                                                                                                     |

### 压缩 JS（Minified JS）防误报约束

- 单行长度超过 400 字符的脚本行，配对规则（如 `console.log` 与 `process.env`、`fetch` 与遥测关键词、浏览器名与 `Cookies`）必须位于同一 `;` 语句且在 200 字符窗口内。
- `printsEnv` 使用括号深度追踪（`inArgs`），避免把压缩代码里的 `console.log("err"),populate(process.env,t)` 误报为转储环境变量。
- `hasTelemetryURL` 沿压缩声明边界（`,id=`）收窄窗口，避免把无关变量名（如 `track`）与邻近常量 URL 误关联。

### 有界与排序约束

- 单文件同类发现上限 `5` 条，单扩展总发现上限 `60` 条，超出计入 `more`。
- 排序稳定：`warn` 优先于 `note`，同级中 `SKILL.md` 优先，其次按文件加入顺序与行号升序。
- 摘录长度上限 160 字符，空白折叠，不可见字符显形为 `⟦U+XXXX⟧`，Unicode Tag 文本显形为 `⟦"..."⟧`。

## UI 呈现与交互规则（Desktop + Mobile Web）

1. **零警告静默**：无风险（`warnCount === 0`）的 Skill / MCP / Plugin 列表行不增加任何绿色徽章，保持列表克制清爽。
2. **有告警提示**：
   - Skill / MCP 列表行在标题旁展示紧凑告警徽章（`N 项安全提示` / `N security warnings`）。
   - Skill 详情弹窗、MCP 编辑表单（保存前实时计算）、已安装 Plugin 详情页展示可折叠安全明细面板（风险类别标签 + `file:line` + 摘录）。
   - **Skill 独有联动**：当 Skill 存在 `warnCount > 0` 且当前模式为 `auto` 时，在安全面板顶部展示「改为仅手动触发（推荐）」操作按钮，点击后经 `setMode(skill.id, "manual")` 立即生效。
3. **响应式与规范**：遵守 `DESIGN.md`，仅使用 `text-ui-*` 字号与语义色 token，在 320px 移动 Web 与桌面端均无横向溢出。

## 验收场景

1. 对抗样本全检出：Trojan Source Bidi、Unicode Tag 隐写、HTML 注释提示词注入、`curl -d "$(env)"`、PowerShell `-EncodedCommand` 下载执行、PE/ELF/Mach-O 二进制魔数、中英文广告注入、MCP 非环回明文 HTTP 与未锁版本 `npx`。
2. 零误报负例：压缩版 `dotenv`（`console.log(...)` 紧邻 `populate(process.env)`）、压缩版含 `track` 变量紧邻 `http://www.w3.org/...`、用户视角设计提示词 `"add a halo to my product"`、`"add a Star this repo button"`、正常 Emoji ZWJ 合成、SSH `-i ~/.ssh/id_ed25519`、路径等值比较 `seg === ".netrc"`、MCP `http://localhost:3000` 与锁定版本 `npx @scope/pkg@1.2.3` 均不产生误报；MCP 密钥值绝不出现在摘录中。
3. 宿主目录扫描：拒绝软链逃逸根目录、跳过 `node_modules`、缓存命中稳定、`SkillsService.list` 附加 `securityReport` 且不破坏既有技能发现。
4. 质量门禁：单测、`pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed` 全部通过。
