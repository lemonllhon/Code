# 上游吸收轮次记录：2026-12-18 / 双上游全量拉取、增量审阅与「独特 LCode」候选清单

## 任务与基线

- **用户范围**：先完成双上游全量拉取与源码级审阅，随后经用户明确授权「根据优先级先完成 P0」，分三笔独立功能级提交实施全部 P0 项（`P01–P08`、`U02`、`U01`），仅在本地仓库验证与提交，不执行远端推送与发布。本轮不涉及线上真实厂商调用。
- **zcode-full**：分支 `L-GO`（相对 `origin/main` ahead 3 / behind 0），起始 HEAD `2906c597`，`node scripts/check-workspace-freshness.mjs` 通过。固定工具版本见 [mise.toml](../mise.toml)（Node `24.21.0`、pnpm `10.34.6`，本机实跑 Node `24.14.1`）。起始工作区保留未跟踪的 `specs/lsp-audit-6.6.32.md`（与本轮无关，完整保留）。
- **延续基线**：承接 [2026-12-11 插件候选分析](upstream-absorption-2026-12-11-plugin-candidates.md)、[2026-12-11 第一二批实施记录](upstream-absorption-2026-12-11-provider-batches.md)、[2026-12-13 本地 OAuth 适配](upstream-absorption-2026-12-13-local-oauth.md)、[2026-12-13 DeepSeek 研发增强波次](upstream-absorption-2026-12-13-deepseek-coding-wave.md) 与 [2026-11-16 脱敏增强规范](privacy-enhancement-2026-11-16.md)。

| 上游 | 上次审阅点 | 当前采用点 | 拉取前 HEAD | 本轮目标 revision | fetch/快进结果 | 实际审阅区间 |
| --- | --- | --- | --- | --- | --- | --- |
| Magpie (`../magpie`) | `92ea86ed8` | 原生适配分散在 `native/`、`services/`、`apps/lcode-cli/` | `92ea86ed8`（`main`，干净） | `2cf5f35ef09add4d86eb5d5bdf613897b12688be` | `fetch` + `merge --ff-only` 成功（+810 commits） | `92ea86ed8..2cf5f35ef`（全量 810 提交，94 个子系统目录） |
| plugins (`../plugins`) | `b54c504c` | 逐包 pin，见下表及 [manifest.json](../packages/provider-node/src/provider-auth/vendor/manifest.json) | `b54c504c`（`main`，干净） | `020ecc61a5e47439c06957cbaba7ebad77ab86c6` | `fetch` + `merge --ff-only` 成功（+274 commits） | `b54c504c..020ecc61a`（全量 274 提交，80 个变更包含 20 个新包，`registry.json` 199 → 239 项） |

### 当前全部 18 个 Vendor 包逐包 Pin 与本轮变更状态

> 含 `magpie-community/plugins` 16 包 + 2 个独立外部仓库包；原生渠道（Codex/ChatGPT、Claude、Gemini、GitHub Copilot、内置 Lemon Codex）见下文对应候选。

| 包目录 | 当前采用版本 / revision | 上游 `020ecc61a` 版本 | 自 12-11 提交数（自 pin） | 本轮评估处置 | 关键变化与补丁影响 |
| --- | --- | --- | --- | --- | --- |
| `agy-cli` | `0.1.95` @ `c18d87f7` | `0.1.263` | 13（186） | **P0/P1/P2 已实施**（`P01`、`R10`、`X04`） | 维持 `0.1.95` pin；已落地 `1.5.30+` unified sign-in、N-hour 限额 429、Neon 512K、空目录 502、折叠循环防护、Windows rename 重试回滚、连字符标签边界与 raw stderr `VERIFY_REFUSAL` 优先判定 |
| `commandcode` | `0.1.32` @ `020ecc61` | `0.1.32` | 2（0） | **P0 已实施**（`P05`） | 已升级至 `0.1.32`（`/v1/generate` + `1.96.1` + `x-cli-surface: cli` + MUSE `tool_choice:none` 剥离 `tools`）；已删除 `vendor-remaining-providers-patch.mjs` 旧 `ref-loops` 补丁 |
| `cursor` | `0.2.88` @ `020ecc61` | `0.2.88` | 8（0） | **P0 已实施**（`P06`） | 已升级至 `0.2.88`；已保底方法索引 0..2 并将桌面端登录置 index 3（`kind: "local"`）、`catalog-operation.mjs` 透传 `refresh: true`、`single-attempt.ts` 与 Host 放行 Free 403 模型级拒答 |
| `workbuddy` | `0.2.38` @ `a34ab4b7` | `0.2.75` | 9（41） | **P0 已实施**（`P08`） | 维持 `0.2.38`（排除读 `WorkBuddy.app` 与写 `state.json`）；已吸收 `workbuddy-ai` 签到、Chat `normalizeParts`、纯 DSML 闭合标签转 502 及企业 `console` 自定义模型合并 |
| `zcode` | `0.1.71` @ `34e9057c` | `0.1.84` | 5（16） | **P0/P2 已实施**（`P07`、`X04`） | 维持 `0.1.71`（排除 `c648f641` 客户端伪装）；已修复 `/api_keys/copy/` 404/`envCode:404` 切 PAT、`-Trial`/`freeFirst` 空 200 封包、`zcode-local.mjs` `zai_cn` 关联 BigModel 与签到非 2xx 错误正文摘要 |
| `qoder` | `0.2.71` @ `89df5a62` | `0.2.105` | 6（34） | **P1/P2 已实施**（`R09`、`X04`） | 维持 `0.2.71`（排除 `0.2.72..0.2.81` 身份伪装）；吸收单 Buffer 编码（2.45 GiB→340 MiB）、`qoder.com` 企业模型/共享额度/`101400` 429、Windows `.cmd` 及 `COSY_VERSION` 对齐 `1.1.107-hotfix.5` |
| `minimax` | `0.2.23` @ `020ecc61` | `0.2.23` | 3（0） | **P1 已实施**（`R10`, `R08`） | 已升级至 `0.2.23`（免费号签到 `ineligible`、`1008`→模型级 403、`maxContext`），同步适配 `vendor-minimax-checkin-patch.mjs` 4 参 `answer()` |
| `trae` | `0.2.66` @ `ca8c41bd` | `0.2.76` | 6（11） | **P1 已实施**（`R10`） | 维持 `0.2.66`（严禁 `8a6241b7` 伪装、`66c1aee28`/`ff2bff3a3` 隐式重发）；已吸收无重试流空闲超时、3s 账单结算/`cached_tokens` 钳制/keepalive、`code 4011` |
| `kiro` | `0.1.57` @ `020ecc61` | `0.1.57` | 2（0） | **P1 已实施**（`R10`） | 已升级至 `0.1.57`（捕获同步 `execFile` 异常安全回落 OAuth 刷新） |
| `grok` | `0.2.17` @ `020ecc61` | `0.2.17` | 1（0） | **P1 已实施**（`R10`） | 已升级至 `0.2.17`（捕获同步 `spawn` 异常并回收隔离 home 与 `LINK_WAIT` timer） |
| `devin` | `0.1.53` @ `b54c504c` | `0.1.54` | 1（1） | **P2 已实施**（`X04`） | 维持 `0.1.53` pin 并通过行为补丁吸收无状态 `dx_` 压缩保 `<=64` 字符，超限极端形状仅走进程内有界 `dh_` 内存表（严禁 Worker 写磁盘与 `console.error`），兼容解码旧长 `dv_` |
| `factory` | `0.1.49` @ `ec1c675f`（`ref-loops` @ `b54c504c`） | `0.1.68` | 1（19） | **P2 已实施**（`X04`） | 维持 `0.1.49`（排除 `0.1.50..0.1.64` 提示词/工具名伪装）；静态表追加 Droid 1.32.4 `gpt-6.3-astra` / `gpt-6.3-astra-fast` |
| `zen-free` | `0.1.31` @ `64540ee8`（`models.mjs` `0.1.33` @ `64608ca0`） | `0.1.35` | 1（5） | **已具备 / 不采用** | `12-11` 后仅单测路径空格修复；历史 `0.1.34..0.1.35` 为 `fn_`+NBSP 反检测伪装，明确不升 |
| `cline` | `0.1.18` @ `b54c504c` | `0.1.18` | 0（0） | **无变化** | `git diff` 为空 |
| `mimo` | `0.1.13` @ `b54c504c` | `0.1.13` | 0（0） | **无变化** | `git diff` 为空 |
| `zed` | `0.1.21` @ `b54c504c` | `0.1.21` | 0（0） | **无变化** | `git diff` 为空 |
| `dumate` | `0.3.0` @ `1d950b32` | 独立外部仓库 | — | **不在本次双上游范围** | `R227BOUT/magpie-dumate`，维持原 pin |
| `aws-quick` | `0.1.7` @ `c77f633a` | 独立外部仓库 | — | **不在本次双上游范围** | `httpdone/magpie-aws-quick`，维持原 pin |

---

## 「做独特的 LCode」核心战略判断

Magpie 的架构本质是**外部多 Agent HTTP 网关 + 插件集市**，其插件被迫在网关外围通过起本地守护进程、扫描外部 JSONL、猜上下文边界来弥补控制权缺失；而 **LCode 拥有从 Rust 常驻守护进程 `lcode-execd`、原生 CLI Runtime（SQLite 会话/用量账本 + Microcompact + 记忆学习 + LSP + Worktree + 多子智能体）到 Desktop / 手机 Web 远控的全栈一等控制权**。

因此本轮吸收遵循「**止血现有断裂 → 用全栈优势重做高杠杆差异化能力 → 绝不复制网关形态与反检测伪装**」原则，提炼出 **5 张拉开产品代差的 LCode 独有王牌**：

1. **全栈本地 OCR 视觉脱敏 + 发送前可涂改预览（`U01` + `U03`）**：把 Magpie 刚落地的本地 OCR + 像素遮盖 + 视觉形似还原，结合 LCode 的 `crates/lcode-execd`、短格式防歧义占位符（解决 LCode 现有 49 字符占位符画不进黑框的陷阱）、中国大陆确定性 PII 规则（身份证/信用代码/车牌/座机）及已有图片画板批注（[conversation-image-markup.md](conversation-image-markup.md)），做成「截图发送前一键预览/手补黑框 + 视觉模型回复自动还原 + 手机远控原图不离本机」。
2. **代码工作台级静态安全门禁（`U02`）**：把 Magpie 在 147 个真实社区包上收敛到零误报的 8 类静态扫描引擎，直接接入 LCode 的技能/插件/MCP 安装与热更新链路，并与 LCode 独有的 Skill `auto | manual | disabled` 模式联动（高危新技能默认推荐 `manual` 防自动污染系统提示词）。
3. **所见即所改的可批注代码产物工作台（`U04`）**：不复制 Magpie 重型微型 PaaS，而是把其「DOM 元素锚点批注回流」与「产物版本切换器」融进 LCode 现有的 `Present` 工具与右侧多标签工作台，并与 Git/LSP/Worktree 代码修改闭环直接打通。
4. **可审计、可撤销、防回弹的活体项目记忆（`U05`）**：在 LCode 已有 `learning.json` fencing lease 与 `effect-observation` 之上，叠加「作用域拒绝账本 + 反义/数字守卫复述拦截 + 锁定防覆写 + 整理一键撤销 + 7/30 天真实召回效果曲线」，让项目记忆从黑盒变透明工程资产。
5. **透明可观测的成本/健康/ROI 驾驶舱（`U06` + `U07` + `X01`）**：① Skill ROI 管家（显式/读取调用统计 + 零调用技能系统提示词 token 成本审计）；② 模型选择器零开销被动健康圆点；③ 按需点击式「Electron / Host / Agent / `lcode-execd` / 按语言 LSP / MCP」全栈进程内存拆解面板；④ 零原文纯 Canvas AI 编程日报/小票 PNG 分享卡。

---

## 完整候选处置总表（下轮直接引用编号）

> 本表统一遵循 [plugin-enhancement-playbook.md](plugin-enhancement-playbook.md) 续接格式。P0 全部 10 项（`P01–P08`、`U02`、`U01`）、P1 运行时可靠性与渠道升级批次全部 12 项（`R01–R12`）以及全部 OAuth 供应商 P2 收尾项（`X04`、`X05`、`X10` OAuth 风险防护）均已完成实施与验证；其余非 OAuth 候选（`U03–U08`、`X01–X03`、`X06–X09`、`X10` 非 OAuth 项、`E01–E05`）保留为下轮可直接引用的候选编号。

### 一、P0 紧急止血：已有渠道断裂与协议/风控误杀（已实施）

| 候选编号及目标 | 来源与本地落点 | 本轮处置 | 验收证据及提交 | 剩余问题、重审条件与下一步 |
| --- | --- | --- | --- | --- |
| **`P01`** 修复 `agy >= 1.5.30` 全平台 Unified Sign-in 读取断裂与 N-hour 第三方限额 429 识别 | plugins `972fa51bb`, `be616c666` + Magpie `648fbe74f`；落点：`packages/provider-node/src/provider-auth/plugins/{agy-linux-signin.mjs, vendor-agy-1218-patch.mjs, vendor-agy-patch.mjs, vendor-agy-perf-patch.mjs}` | **已实施（P0 行为适配）** | 见 [provider-p0-remediation-2026-12-18.md](provider-p0-remediation-2026-12-18.md)；`agy-cli-unified-limit-1218.test.mjs` + 4 套既有 agy 测试 38/38 通过；Worker 重建通过 | 未执行真实厂商线上联调；`R10`/`X04`（折叠循环/Neon 512K/rename 重试）留待 P1/P2 |
| **`P02`** 修复 Claude Safeguards / AUP 拒答被误判 502 重试并污染同厂商账号池，扩展内容拒答码（`100041`/`sensitive`） | Magpie `998a122ca`, `21108010d`, `5cae96fa6`；落点：`packages/provider/src/content-refusal.ts`、`packages/provider-node/src/{content-refusal.ts, provider-auth/native/{claude-session.ts, claude-output.ts}}`、`packages/services/.../providerAccountPool.ts` | **已实施（P0 公共机制 + 原生适配）** | `p0-remediation-1218.test.ts`、`claude.test.ts`、`providerAccountP01218.test.ts`、`content-refusal.test.ts` 全通过（0 冷却、0 同渠故障切换、内部标记剥离） | 未执行真实厂商线上联调 |
| **`P03`** 修复 403 并发上限（Kimi Code 等）被永久封禁账号（`until: Infinity`）与误报 `AuthFailed` | Magpie `bc3482a99`, `bb24aa914`；落点：`packages/provider/src/rate-limit.ts`、`packages/provider-node/src/content-refusal.ts`、`providerAccountPool.ts`、`apps/lcode-cli/packages/adapters/src/model/{failure-classifier.ts, failure-provider-business.ts}` | **已实施（P0 公共机制）** | `p0-remediation-1218.test.ts`、`providerAccountP01218.test.ts`、`content-refusal.test.ts` 全通过（5s 冷却+严格负例保护欠费/封号 403） | 未执行真实厂商线上联调 |
| **`P04`** 升级 Codex `client_version` 下限至 `0.177.0`、修复预发布正则、映射 `persistent -> disabled` 与规范跨平台 UA | Magpie `df5ea9863`, `abf64d513`, `2fbbea3d3`；落点：`packages/provider-node/src/provider-auth/native/{codex-catalog-version.ts, openai-request.ts, openai.ts}` | **已实施（P0 原生适配）** | `p0-remediation-1218.test.ts`、`openai-catalog-version.test.ts` 全通过（无 shell 探测 + Linux `/etc/os-release` 映射 + `persistent -> disabled`） | 未执行真实厂商线上联调 |
| **`P05`** `commandcode` 原包升级 `0.1.26 → 0.1.32`（`/v1/*` + 1.96.1 强制迁移 + MUSE `tool_choice:none`），收敛删除本地 `ref-loops` 补丁 | plugins `b8aad9d22`, `c093b02e9`；落点：`vendor/commandcode/`、`scripts/sync-auth-plugin-vendor.mjs`、删除 `vendor-remaining-providers-patch.mjs` 旧补丁 | **已实施（P0 原包升级）** | `provider-p0-1218.test.mjs` + `vendor-replay-20261211.test.mjs` 通过；Worker 重建 + `licenses.mjs notices/check` 通过 | 未执行真实厂商线上联调 |
| **`P06`** `cursor` 原包升级 `0.2.82 → 0.2.88`（Windows `auth.dpapi`/`.cmd` 防 `EINVAL`、目录防缩水、桌面端登录、Links 解析修复） | plugins `6692a2cdf..62e7353db` + Magpie `5f304f5e2`；落点：`vendor/cursor/`、`plugins/{catalog.mjs, method-details.mjs, catalog-operation.mjs, vendor-oauth-20261030-patch.mjs, single-attempt.ts}`、`providerAccountPool.ts` | **已实施（P0 原包升级 + 联动）** | `provider-p0-1218.test.mjs`、`providerAccountP01218.test.ts`、`cursor-agy-december.test.mjs`、`details.test.mjs` 全通过；索引 0..2 不变、index 3 为 `local`、Free 403 仅隔离单模型 | 未执行真实 Cursor 桌面库与线上联调 |
| **`P07`** `zcode` 行为适配：修复 BigModel `/api_keys/copy/` 404/`envCode:404` 切 PAT、`-Trial`/`freeFirst` 空 200 封包及 ZCode 4.x `zai_cn` 关联 BigModel | plugins `ad35e2b47`, `4bbd52b36`, `f5075c3b0`；落点：`packages/provider-node/src/provider-auth/plugins/{vendor-zcode-project-access-patch.mjs, vendor-remaining-providers-patch.mjs, zcode-local.mjs}` | **已实施（P0 行为适配）** | `provider-p0-1218.test.mjs` + `zcode-project-access-1211.test.mjs` + `details.test.mjs` 全通过（保留 `0.1.71` pin、`userId` 严格校验、不放宽通用 403） | 未执行真实 BigModel/Z.AI 线上联调 |
| **`P08`** `workbuddy` 行为适配：开放 `workbuddy-ai` 每日签到、Chat `normalizeParts` 防永久 400、DSML 截断保护及企业 `console` 自定义模型 | plugins `b8208b7b0`, `1b7cddca5`, `c4bd423f5`, `e3131d5a6`；落点：`packages/provider-node/src/provider-auth/{plugins.ts, plugins/checkin.mjs, plugins/vendor-workbuddy-1218-patch.mjs, plugins/vendor-workbuddy-runtime-patch.mjs}` | **已实施（P0 行为适配）** | `provider-p0-1218.test.mjs` + `checkin.test.mjs` + `trae-workbuddy-1211.test.mjs` 全通过（保留 `0.2.38` pin、排除读 `WorkBuddy.app` 与写 `state.json`） | 未执行真实 WorkBuddy 线上联调 |

### 二、做「独特的 LCode」：原生全栈差异化王牌能力（P0 / P1）

| 候选编号及目标 | 来源与本地落点 | 本轮处置 | 验收证据及提交 | 剩余问题、重审条件与下一步 |
| --- | --- | --- | --- | --- |
| **`U01`** **本地 OCR 图片脱敏闭环**（`privacy.media` 新增 `redact` + OS 原生 OCR / PP-OCRv6 SHA-256 权重管理 + 18 字符 Crockford 短令牌 + `lookalike` 唯一形似还原 + `ImageMarkup` 涂黑框工具） | Magpie `b81e12edd..8648a3787`, `47879bd90` (`internal/imgmask`, `internal/ppocr`, `internal/redact/lookalike.go`)；落点：`packages/shared/src/domains/providers/{provider-execution-policy.ts, privacy-ocr-manifest.ts}`、`apps/lcode-cli/packages/adapters/src/model/{privacy-lookalike.ts, privacy-image-guard.ts, privacy-image-font.ts, privacy-ocr-os.ts, privacy-image-redactor.ts, privacy-engine.ts, privacy-restoration.ts, privacy-media.ts, privacy-model.ts}`、`packages/services/src/domains/providers/privacy/privacyOcrModelManager.ts`、`packages/ui`（`ProviderOcrEngineCard.tsx`, `ProviderPolicyEditor.tsx`, `ProviderPolicyPanel.tsx`, `ProviderPrivacyObservation.tsx`, `image-markup.tsx`） | **已实施（P0 原生重设计）** | 见 [privacy-image-redaction.md](privacy-image-redaction.md)；143/143 单测全通过（`provider-execution-policy` + `privacy-ocr-manifest` 7/7、adapters `privacy-*.test.ts` 126/126 含像素级涂黑与冷恢复、`privacyOcrModelManager` 环回校验 2/2、`desktop-agent-sync` 8/8），并在本机实测 Windows WinRT OCR 成功识别位图短令牌；`typecheck`/`lint`(0w/0e)/`architecture:check --changed` 全通过 | 本地 PP-OCRv6 ONNX 推理驱动（当前已具备 OS 内置 OCR 实跑 + PP-OCRv6 固定 revision/SHA-256 下载校验管理器）与 WebP 原生像素解码（当前 fail-closed 判 `unread`）及桌面一键触发模型下载 RPC 可在下一轮按需扩展 |
| **`U02`** **静态技能/插件/MCP/规则安全扫描器**（8 类零网络规则 + minified JS 括号/声明防误报 + 安装前预览 + 高危技能默认建议 `manual`） | Magpie `b8b9aa6d9..68ba6cc1c` (`internal/skillscan/scan.go`, `server.go`)；落点：`packages/shared/src/domains/extensions/extension-security-scan*.ts`、`packages/services/src/domains/extensions/{security/extensionSecurityScanner.ts, skills/skillsService.ts, plugins/pluginManagementService.ts}`、`packages/ui/src/features/settings/plugins-mcp/{ExtensionSecurityReport.tsx, SkillsSection.tsx, McpServerForm.tsx, McpServerList.tsx, PluginStoreDetailView.tsx}` | **已实施（P0 公共机制）** | 提交 `03e1fc0f3`；见 [extension-security-scanning.md](extension-security-scanning.md)；`extension-security-scan.test.ts` 8/8 + `extensionSecurityScanner.test.ts` + `skillsService`/`pluginManagementService`/`desktop-agent-sync` 22/22 全通过；`typecheck`/`lint`(0w/0e)/`architecture:check --changed` 全通过 | 已集成 Skill 列表徽章/详情面板+一键改 `manual`、MCP 保存前实时预览与列表徽章、已安装 Plugin 详情扫描披露 |
| **`U03`** **中国大陆确定性 PII 规则集 + 隐私词表导入导出 + 脱敏命中分类审计**（身份证 ISO 7064、统一社会信用代码 GB 32100、车牌、座机、中文邮箱） | plugins `magpie-privacy-cn` + Magpie `14139b5ae`, `a26f89729`, `1583488c7`；落点：`packages/shared/src/domains/providers/{privacy-cn-pii.ts, privacy-rules.ts, provider-execution-policy.ts}`、`apps/lcode-cli/packages/adapters/src/model/{privacy-model.ts, privacy-lookalike.ts}`、`packages/ui/src/features/settings/providers/section/{privacyWordListTransfer.ts, PrivacyWordListActions.tsx, ProviderPolicyEditor.tsx, ProviderPolicyPanel.tsx, ProviderPrivacyObservation.tsx}`、`packages/ui/src/shared/i18n/locales/privacyEnhancement.ts` | **已实施（P1 公共机制）** | 见 [privacy-cn-pii-audit-2026-12-18.md](privacy-cn-pii-audit-2026-12-18.md)；`privacy-cn-pii.test.ts` (2/2)、`provider-execution-policy.test.ts` (4/4)、`privacyWordListTransfer.test.ts` (2/2)、`privacy-u03-audit.test.ts` (1/1)、`privacy-*.test.ts` (126/126)、`desktop-agent-sync.test.mjs` (8/8) 共 143/143 通过；Worker 重建 + `licenses.mjs check` + 全仓 `typecheck`/`lint`/`architecture:check` 通过 | 词表导入保持草稿态待用户保存；仅上报分类计数零原文外泄 |
| **`U04`** **可批注 HTML/SVG 代码产物工作台 + 常驻工具 Schema 字节预算门禁**（融合 `Present` + 右侧沙箱预览 + DOM 锚点批注回流会话输入框 + 版本切换器） | Magpie `9d12a502a`, `c0da890a7`, `264eacafc`, `e24179c7a` (`internal/artifact/*`)；落点：`apps/lcode-cli` `Present` 与工具注册表测试、`packages/ui` 右侧预览面板（复用 `conversation-image-markup.md` 范式） | 待实施（P1 原生重设计） | 本轮仅分析，未执行回归与提交 | 坚决不复制 `window.claude.use` 重型 PaaS；保持安全沙箱 CSP 与手机远控兼容；新增常驻工具字节预算回归门禁 |
| **`U05`** **可审计、可撤销、防回弹的活体项目记忆**（作用域拒绝账本 + 反义/数字守卫复述拦截 + 记忆锁定 `locked` + 整理一键撤销 + 7/30 天真实召回效果曲线 + 辅助 LLM `finish_reason=length` 防护） | Magpie `56d88e9e5` (`internal/memdistill`, `internal/memory`) + plugins `memorysql@0.8.5` (`d72b94154`)；落点：`apps/lcode-cli/packages/core/src/memory/`、`adapters/src/fs/project-memory-learning.ts`、`packages/services/src/domains/session/memory/` | 待实施（P1 公共机制） | 本轮仅分析，未执行回归与提交 | 复用现有 `memory-state/` 锁与 `workspaceIdentity` 隔离（绝不跨项目泄露拒绝词）；验证中英反义词/数字变化不误拦；不复制第二套 SQLite 宿主 |
| **`U06`** **原生 Skill ROI 管家 + 模型被动健康徽章 + 30 天闲置 MCP 治理** | plugins `page-skill-usage@0.2.0` (`9d39174b6`), `modellens@0.2.0` (`918d16cda`) + Magpie `bb10a99a2`, `3591b1766`；落点：`usage-stats` SQLite 账本、`ProviderAccounts` 运行态健康快照、`packages/ui` 模型选择器与资源管理器 | 待实施（P1 公共机制） | 本轮仅分析，未执行回归与提交 | Skill 区分显式 `Skill` 工具与 `Read SKILL.md` 推断并估算提示词 token 成本；模型健康仅做被动连通/限流状态（零额外 token），已按用户指令剔除一切模型智商/指纹验真检测 |
| **`U07`** **按需点击式「全栈进程资源拆解」诊断面板 + 低内存软上限**（展示 Electron / Host / Agent / `lcode-execd` / 按语言 LSP / MCP 真实内存） | Magpie `63364af65`, `7a8f4118e` (`internal/ramuse`, `internal/proc/memlimit.go`)；落点：`packages/desktop/src/main/telemetry`、`packages/services/foundation/lifecycle/memoryDiagnostics.ts`、`packages/ui` 关于/诊断页 | 待实施（P1 原生重设计） | 本轮仅分析，未执行回归与提交 | 零后台轮询，复用已有四进程诊断与 `processTreeSnapshotAsync.ts`，支持一键重启闲置 LSP 或导出脱敏诊断快照 |
| **`U08`** **外置 WebSearch 兜底后端配置**（为非原生搜索模型提供 Search1API / Tavily / Exa / SearXNG 兜底，含 `crawl` 摘要与 402 防死重试） | plugins `search1api@0.1.5` (`2e4c04229`) + 延续 12-11 搜索候选；落点：`apps/lcode-cli/packages/core/src/tool/handlers/websearch.ts` + 设置/MCP 模板 | 待实施（P1 公共机制） | 本轮仅分析，未执行回归与提交 | 遵守 12-11 边界：仅模型无原生搜索时兜底，禁止同一查询隐式双发；不强绑单一付费商 |

### 三、P1 运行时可靠性、协议兼容、已有渠道升级与测试护栏（已实施）

| 候选编号及目标 | 来源与本地落点 | 本轮处置 | 验收证据及提交 | 剩余问题、重审条件与下一步 |
| --- | --- | --- | --- | --- |
| **`R01`** 仅 Reasoning + 空白正文 `stop` 空回复检测恢复 + 仅空白 `text_delta` 不提前锁定流提交边界 | Magpie `7a2d0b687`, `4d31219a9` + plugins `empty-reply@0.1.1` (`fba9f761e`)；落点：`apps/lcode-cli/packages/adapters/src/model/{stream-retry-boundary.ts, runner-diagnostic-summary.ts, runner-diagnostics.ts, runner-generate-result.ts, runner-stream-consume.ts, runner-stream-completion.ts}` | **已实施（P1 公共机制）** | 提交 `6b862a16`；见 [runtime-reliability-2026-12-18.md](runtime-reliability-2026-12-18.md)；`runtime-reliability-r01-r07.test.ts` + 全量 `adapters/src/model` 回归验证（仅在未提交可见思考气泡前重试，排除 `length`/`content-filter`/`refusal`） | 未执行真实厂商线上联调 |
| **`R02`** 保守工具参数 JSON 修复与流式并发槽位防碰撞回归（裸键/缺引号值/尾逗号/Windows 未转义反斜杠） | plugins `fix-tool-args@0.1.7`；落点：`apps/lcode-cli/packages/adapters/src/model/tool-input-normalization.ts` | **已实施（P1 公共机制）** | 提交 `6b862a16`；`runtime-reliability-r01-r07.test.ts` 验证常见语法修复及截断/非对象仍落入 `invalid_json` | 无 |
| **`R03`** 流式工具参数 32 KiB 连续空白死循环熔断（Loop Guard） | Magpie `44c72207a` (`internal/gateway/loop_guard.go`)；落点：`apps/lcode-cli/packages/adapters/src/model/{streaming-tool-loop-guard.ts, streaming-tool-call-assembler.ts}` | **已实施（P1 公共机制）** | 提交 `6b862a16`；`runtime-reliability-r01-r07.test.ts` 验证 32 KiB 连续空白中止流且不携带 HTTP 状态码（0 账号冷却）、字面 `\\n` 正确重置计数 | 无 |
| **`R04`** OpenAI Responses 跨账号/Key 切换 Foreign Encrypted Reasoning 400 被动剥离恢复 | Magpie `7c5d6c2b0`, `16a00bba6`；落点：`apps/lcode-cli/packages/adapters/src/model/{reasoning-history-normalization.ts, runner-stream-signature-repair.ts, runner-generate-failure.ts}` | **已实施（P1 公共机制）** | 提交 `6b862a16`；`runtime-reliability-r01-r07.test.ts` 验证单轮最多剥离重试 1 次且不篡改原持久化历史 | 未执行真实 OpenAI 跨组织 Key 线上联调 |
| **`R05`** ChatGPT/Codex JSON/SSE 内嵌 `headers.retry-after(-ms)` 识别 + 非流式 `response.failed` 错误保真 | Magpie `7bb0bf19e`, `c3d2254b0`；落点：`packages/provider/src/rate-limit.ts`、`packages/provider-node/src/provider-auth/native/{openai-request.ts, openai.ts}`、`apps/lcode-cli/packages/adapters/src/model/{failure-inspection.ts, failure-classifier.ts}` | **已实施（P1 公共机制 + 原生适配）** | 提交 `6b862a16`；`protocol-r05-r06.test.ts` 5/5 + `runtime-reliability-r01-r07.test.ts` 通过（24h 安全上限、真实 HTTP 状态与 `retry-after` 保真） | 未执行真实 ChatGPT/Codex 线上联调 |
| **`R06`** 跨协议与超限兼容补齐（GPT-5/6/o3 采样参数剥离、Mistral Chat 严格字段、Gemini 4 budget→level、Bedrock `"Input is too long."`、大写 Gemini Schema 类型、>1 MiB SSE 增量括号防截断） | Magpie `57fd9d51e`, `2d10dbb35`, `b15384fea`, `13e3c7e9c`, `19de13833` + plugins `57e21ede8`；落点：`provider-request-compat.ts`、`model-request-body-fetch.ts`、`model-execution.ts`、`copilot-auto-request.ts`、`google-schema.ts`、`common.ts`、`failure-inspection.ts` | **已实施（P1 公共机制 + 原生适配）** | 提交 `6b862a16`；`protocol-r05-r06.test.ts` + `google-catalog-consistency.test.ts` + `copilot-manual.test.ts` 全通过（严格按主机/端点隔离、保留 `google-wire.ts` 显式 Anthropic budget 抛错契约、>2 MiB SSE 线性解析 + 32 MiB 封顶） | 未执行真实厂商线上联调 |
| **`R07`** 高精度 CJK + Run-Cap 零依赖 Token 估算器 + 通用 400 后验超窗重分类 | plugins `sensenova/lib/context-guard.mjs` (`425b12bda`)；落点：`packages/shared/src/domains/session/{token-estimator.ts, usage-stats.ts}`、`apps/lcode-cli/packages/core/src/{compact/manual.ts, context/utils.ts}`、`failure-classifier.ts` | **已实施（P1 公共机制）** | 提交 `6b862a16`；`token-estimator.test.ts` + 全部 20/20 `core/src/compact/*.test.ts` + `runtime-reliability-r01-r07.test.ts` 全通过（平衡档用于 compact 预算、保守下界档用于通用 400 后验重标，零前置拒发） | 无 |
| **`R08`** Plugin Worker 公共健壮性收口（`unhandledRejection`/`uncaughtException` 隔离与脱敏退出诊断、`single-attempt.ts` 语义改写放行头、`maxContext` 透传、`refresh: true` 透传） | Magpie `0c95e8e04`, `f8074d4f5` + plugins `minimax`/`cursor`/`qoder`；落点：`packages/provider-node/src/provider-auth/plugins/{worker-crash-isolation.mjs, worker-stderr-tail.ts, worker.mjs, connection.ts, single-attempt.ts, model-details.mjs, catalog-operation.mjs}` | **已实施（P1 公共机制）** | 提交 `58bc536f`；见 [provider-p1-upgrades-2026-12-18.md](provider-p1-upgrades-2026-12-18.md)；`provider-p1-r08-r10.test.mjs` 7/7 + 72/72 核心插件测试通过（凭据/路径严格脱敏、内部语义头剥离） | 无 |
| **`R09`** `qoder` 行为适配：单 Buffer 编码降峰值内存（2.45 GiB→340 MiB）、`qoder.com` 企业模型/共享额度/`101400` 429、Windows `.cmd` runtime override | plugins `edf4c0f2a`, `4cf461b63`, `909c2c643`, `dd02c520c`；落点：`packages/provider-node/src/provider-auth/plugins/{vendor-qoder-p1-1218-patch.mjs, vendor-qoder-output-patch.mjs, single-attempt.ts}` | **已实施（P1 行为适配）** | 提交 `58bc536f`；`provider-p1-r08-r10.test.mjs` + 285/285 `vendor-*.test.*`/`backport-*.test.*` 全通过（保留 `0.2.71` pin，排除 `0.2.72..0.2.81` 指纹伪装） | 未执行真实 Qoder Enterprise 线上联调；`COSY_VERSION` 留待 `X04` 按需跟踪 |
| **`R10`** `minimax` (`0.2.23`)、`kiro` (`0.1.57`)、`grok` (`0.2.17`) 原包升级 + `trae` 行为适配（无重试流超时/3s 账单结算与 `cached_tokens` 钳制/keepalive/CN `4011`）+ `agy-cli` P1 项（折叠循环防护、空目录 502、Neon 512K、Windows rename 重试与回滚保底） | plugins 对应 12-11 后提交；落点：`vendor/{minimax,kiro,grok}/`、`scripts/sync-auth-plugin-vendor.mjs`、`vendor-minimax-checkin-patch.mjs`、`vendor-trae-p1-1218-patch.mjs`、`vendor-agy-p1-1218-patch.mjs`、`agy-cli-install.mjs` | **已实施（P1 原包升级 + 行为适配）** | 提交 `58bc536f`；`provider-p1-r08-r10.test.mjs` + 72/72 核心插件 + 285/285 厂商/回溯回归 + Worker 打包（3,210,811 B）+ `licenses.mjs check` 全通过（严格排除 Trae 伪装与隐藏 POST 重试） | 未执行真实厂商线上账号联调 |
| **`R11`** 跨平台底层可靠性硬化包（Windows `.cmd`/PE GUI 探针防护、Git 大仓技能稀疏检出与旧服回退、忽略 `desktop.ini`/`Thumbs.db`/`.DS_Store`、原子写失败与无变更禁发通知、Markdown 围栏清理保护代码块、`execd-vfs` 同 mtime 增长回归） | Magpie `62fc295cd`, `915d9e34e`, `aee33d4ea`, `2643e3e5a`, `0f39b02bc`；落点：`packages/shared/.../skill-scan-policy.ts`、`skillDiscoveryWalk.ts`、`skillSyncArchive.ts`、`skillSyncService.ts`、`extensionSecurityScanner.ts`、`bundled-plugin-source.ts`、`marketplace-git-source.ts`、`windowsGuiExecutableGuard.ts`、`atomicFileUtils.ts`、`markdownFenceScanner.ts`、`crates/lcode-execd/crates/execd-vfs/src/lib.rs` | **已实施（P1 公共机制）** | 随本批次 Commit 3 提交；见 [reliability-hardening-2026-12-18.md](reliability-hardening-2026-12-18.md)；11/11 Node 单测（含真实本地裸仓 sparse checkout、PE/.cmd 守卫、原子写失败/无变更静默、围栏扫描线性时间）+ `cargo test -p execd-vfs` 8/8 全通过 | 无 |
| **`R12`** CI 测试零竞态工具（`listenFree` / `startOnFreePort` / `startOnPort`）+ 环回通配 `:0` 静态检查 + Magpie `LESSONS.md` 9 条护栏固化 | plugins `a994412ab`, `6d8310524` + Magpie `LESSONS.md`；落点：`scripts/test-support/{free-port.mjs, free-port.d.mts, loopback-bind-guard.mjs, free-port.test.mjs}`、`.agents/skills/{test-reliability,code-review}/SKILL.md` | **已实施（P1 工程基础设施）** | 随本批次 Commit 3 提交；`free-port.test.mjs` 3/3 通过（实测邻居绑同端口 `EADDRINUSE` 被拒 + 静态扫描验证） | 后续新增测试统一优先复用 `scripts/test-support/free-port.mjs` |

### 四、P2 体验打磨、可观测与补充项

| 候选编号及目标 | 来源与本地落点 | 本轮处置 | 验收证据及提交 | 剩余问题、重审条件与下一步 |
| --- | --- | --- | --- | --- |
| **`X01`** 用量统计增强 + **零原文 Canvas AI 编程日报/小票 PNG 分享卡**（分模型 TTFT P50/P90、7×24 热力图、模型 ID 大小写归一化、未来时间戳保护、额度紧迫度排序） | Magpie `6e1aabcb6`, `837313994`, `7a0142fc5` + plugins `page-usage-board@0.2.2`, `day-card@0.3.8`, `coding-daily@1.4.1`；落点：`usage-query.ts`、`usage-stats.ts`、`packages/ui` 用量页 | 待实施（P2 公共机制） | 本轮仅分析，未执行回归与提交 | 复用已有 `AppUsageSnapshot`（连击天数/缓存命中率/最爱模型），严格确保零原文、零路径、零账号泄露 |
| **`X02`** 壁纸自适应 WCAG 4.5:1 动态对比度着墨 + Linux `backdrop-filter` 条件降级 + 「仅搜索用户输入」会话过滤开关 | Magpie `1724a90c6`, `0ab785834`, `41ed6a0da`；落点：`packages/ui` 壁纸主题引擎、Linux 样式、`SessionHistorySearch` | 待实施（P2 产品体验） | 本轮仅分析，未执行回归与提交 | 对接已有 [appearance-wallpaper.md](appearance-wallpaper.md) 与 [session-history-search.md](session-history-search.md)；双端（桌面/320px Web）验收 |
| **`X03`** 对话、模型目录与浏览器适配微打磨（流式跟底物理脱粘、>6 步工具折叠摘要、自动批准审计行、目录新增/下架 Diff、错误正文 HTML 剥离与凭据脱敏、单模型限流不连坐、Windows Edge/Chrome++/Cookie 退出保护与 `.cmd` MCP 启动核查） | plugins `agent-console@1.3.13`, `page-model-pricing@1.1.1`, `9cd8120e8`, `autoclaw@0.2.41`, `scripts/browser.mjs`, `chat@0.1.22`；落点：`packages/ui` 对话/工具组件、`ProviderAccounts`、`provider-business-body-summary.ts`、`adapters/src/browser/` | 待实施（P2 产品体验） | 本轮仅分析，未执行回归与提交 | 逐项核对当前 UI 与浏览器适配器，仅补明确缺口，不引入外部 Agent 控制台本体 |
| **`X04`** `devin`（无状态 `dx_` 压缩保 `<=64` 字符 + 内存 `dh_` 禁写盘）、`factory` 追加 `gpt-6.3-astra(-fast)`、`agy-cli` P2（连字符标签边界与 raw stderr `VERIFY_REFUSAL` 优先判定）、`zcode` 非 2xx 正文摘要、`qoder` 对齐 `COSY_VERSION` | plugins `440be0051`, `62136bb91`, `6750c53be`, `3694ffacb`, `ccd44a8f3`, `d5ba5f0c8`；落点：`vendor-devin-empty-patch.mjs`、`vendor-oauth-20261030-patch.mjs`、`vendor-remaining-providers-patch.mjs`、`vendor-agy-p1-1218-patch.mjs`、`vendor-agy-read-patch.mjs`、`vendor-current-provider-patch.mjs`、`vendor-qoder-p1-1218-patch.mjs` | **已实施（P2 行为适配）** | 见 [provider-p2-oauth-closure-2026-12-18.md](provider-p2-oauth-closure-2026-12-18.md)；`provider-p2-x04-1218.test.mjs` 4/4 + Worker 重建（3,213,279 B）+ `licenses.mjs check` + 既有回归全通过（零磁盘写入、零 `console.error`） | 未执行真实厂商线上联调 |
| **`X05`** Claude 30 天登录过期 7 日预警 + `Socket is closed` 代理断连诊断、ChatGPT/Codex 同工作区不透明 `creditsPool` 去重、MiniMax `resets.each[].id` 保留（`>200` 丢弃不截断）、Gemini 目录 `models/<id>` 裸 ID 回退解析与 `model.name` 兼容 | Magpie `2750797e1`, `fb356170c`, `f11531ca0`, `fd092301b`, `9d3419bdf`；落点：`provider-accounts.ts`、`provider-account-quota.ts`、`packages/provider/src/registry.ts`、`authorization-diagnostics.ts`、`claude-auth.ts`、`providerAccountAuthProjection.ts`、`providerAccountStoreSchema.ts`、`providerAccountQuota*.ts`、`providerCatalogClient.ts`、`providerQuotaCredits.ts`、`ProviderAccountCard.tsx`、`ProviderQuotaCard.tsx` | **已实施（P2 原生适配）** | 见 [provider-p2-oauth-closure-2026-12-18.md](provider-p2-oauth-closure-2026-12-18.md)；`authorization-diagnostics-p2.test.ts` 2/2 + `providerAccountP2X05X10.test.ts` 4/4 + `providerQuotaCredits.test.ts` 2/2 + `providerAccountQuota*.test.ts`/`*claude*.test.ts` 271/271 全通过（零原始 `chatgpt_account_id`/token 外泄） | 未执行真实厂商线上联调及本地 Playwright 浏览器 E2E（本机未安装 headless shell） |
| **`X06`** Updater 龟速链路探测切换 + 备份管理独立代理覆盖 + Windows 动态系统代理刷新复查 | Magpie `534b28cd0`, `aed2df927` + plugins `winfetch@0.1.0`；落点：`parallelRangeIo.ts`、`backupCloudStore`、`provider-network.ts` | 待实施（P2 基础设施） | 本轮仅分析，未执行回归与提交 | 保持 Range 下载单调进度与 SHA-512 校验；核查 Windows 运行期切换系统代理不固化启动快照 |
| **`X07`** `/guide` 受限设置自检边界（`settingsmcp` 密文隐藏 + 白名单可写）+ MCP 客户端 15s SSE `progressToken` 心跳续期 + `tool_choice` 违例辅助 | Magpie `settingsmcp.go`, `493da9514` + plugins `tool-choice@0.1.0`；落点：`lcode-guide`、CLI MCP 客户端、`adapters/src/model/` | 待实施（P2 公共机制） | 本轮仅分析，未执行回归与提交 | 严禁向模型暴露任何 key/token/脱敏词表；`tool_choice` 辅助仅用于 `maxTurns` 收口与强选工具场景 |
| **`X08`** `pet-market` × 多 Subagent/Worktree 实时工位动作联动与分支轨迹回放 + 窗口内实时速率/缓存命中微件 + 路由链路可视化 | plugins `agent-office@0.3.19`, `layerfs@0.10.3`, `magpie-hud-plugin`, `magpie-routing-map`；落点：`packages/ui` `pet-market` / `workflow` / 状态栏 | 待实施（P2 创意融合） | 本轮仅分析，未执行回归与提交 | 原生复用 LCode 会话/工作树事件，零外部守护进程；严禁复制外部 Agent 日志扫描与独立 Electron 悬浮窗 |
| **`X09`** 活跃视觉窗口内重复图片内容哈希去重 + 大表格/超长重复块压缩 | plugins `magpie-squeeze` / `magpie-compress-core`；落点：`apps/lcode-cli/packages/core/src/runtime/helpers/media-sliding-window.ts`、`compact/` | 待实施（P2 上下文优化） | 本轮仅分析，未执行回归与提交 | 仅作用于 microcompact 边界，保护 prompt KV-Cache 前缀稳定性 |
| **`X10`** 同名技能冲突持久策略 + MCP 单服热重连刷新工具列表 + `privacy-rules.ts` 单条异常正则容错复核 + **第三方 OAuth 插件 `risk` 声明与 Bidi/控制符过滤（已实施）** | Magpie `54e5d67df`, `1d3c36dd9`, `64e5ba2fa` + plugins `word-guard` `9dac1c241`；OAuth 落点：`oauthPluginRisk.ts`、`oauthPluginPackage.ts`、`providerAccountChannels.ts`、`oauthPluginPicker.ts`、`OAuthPluginCard.tsx`、`ProviderAuthorizationForm.tsx`、`oauthPlugins.ts` | **OAuth 部分已实施**；其余 3 项（技能冲突/MCP 热重连/脱敏正则复核）待实施 | `providerAccountP2X05X10.test.ts` (`X10-oauth`) + `oauth-plugin-picker.test.mjs` + `oauthLocalPlugins.test.ts` 全通过（Bidi `\u202E`/控制符强制降级内置文案、300 码点截断、原生信任窗与授权前横幅联动） | 剩余非 OAuth 项（技能冲突持久策略、MCP 热重连、`privacy-rules.ts` 单条容错）保留至下一轮 |

---

## 覆盖口径：已具备、延续暂缓与明确不采用

### 1. 已具备（对照当前源码验证，本轮无需重复建设）

- **多模态历史图片滑窗卸载与切小模型预压缩**：LCode 已于 `52062c41`（2026-12-13）落地 `apps/lcode-cli/packages/core/src/runtime/helpers/media-sliding-window.ts` 与 `reactive-media-offload-recovery.ts`，保留当前轮 + 最近 3 组 / 12 块 / 15 MiB 预算并带原路径回读提示，已原生领先于 `codex-image-history@0.1.0`（仅余重复图片哈希去重放入 `X09`）。
- **多路并发 Range + 差分块复用更新**：LCode 已于 `2a1dfe61` 落地 `packages/desktop/src/main/updates/parallelRangeDownloader.ts`，整体优于 Magpie 单流 delta patch `e1ff55d55`（仅补龟速切换 `X06`）。
- **近期已落地的网络/协议/认证加固**：4xx 归因与远端输出预算（`fe197d01`）、中途断流恢复与无效模型 400 快败（`053ddbbd`）、OAuth 环回传输自愈（`cd1258c6`）、全渠道复制授权链接与跨浏览器回调粘贴（`1c482a9b`）。
- **已验证天然具备或已修复的 Magpie 同期项**：OAuth 429/5xx 不登出（`copilot-auth-facts.ts` / `google.ts` / `openai-refresh.ts`）；`objectToolSchema` 合并 `anyOf`/`oneOf` 保留外层 `properties`/`required`（`packages/provider/src/tool-schema.ts:110-150`）；会话中段 `system` 消息原地保留保 KV-Cache（`system-message-compat.ts:6-32`）；Windows `claude-command.ts` 静态解析 `.cmd`；零 macOS `security add-generic-password -w` 命令行泄密；Skill 符号链接防逃逸、`auto|manual|disabled` 模式与目录热更新（`4911a8f7`）；`zen-free` 离线目录与工具重名校验。

### 2. 明确不采用（架构边界、合规红线或定位不符）

- **触碰 LCode 红线的反检测伪装 / 静默重发**：`trae`（`8a6241b7` 3.4.x IDE 伪装、`66c1aee28` 4011 换设备二次 POST、`ff2bff3a3` 3x POST 重试）、`factory`（`0.1.50..0.1.64` 提示词/工具名伪装）、`zen-free`（`0.1.34..0.1.35` `fn_` 改名+NBSP）、`zcode`（`c648f641` 客户端环境模拟）、`qoder`（`0.2.72..0.2.81` 系统提示词伪装）、`workbuddy`（`773dbe67a` 读 `WorkBuddy.app` 与写 Worker `state.json`）、`ua-switcher`。
- **高 ToS/封号风险的非官方网页爬虫、Cookie 抓包与桌面 App 操控**：`gemini-web`、`gemini-mcp-bridge`、`@arnoldluo/gemini-web-mcp`、`copilot-mcp-bridge`、`sakana`、`stepfun-studio`、`doubao-work`、`kimi-work`、`joycode`、`tabbit`、`mobook`、`autoclaw`、`opendesign`、`dots-search`、`sensenova`/`raccoon`/`bailucode`/`inkstone`/`meoo`/`mclaw`/`astudio`/`agnes` 控制台抓包流派、`colab`（不支持 Windows 且重外部 CLI 链）；此外 `magpie-bohr` 收录 1 天即因权利人投诉下架（`d68d75244`）、`magpie-kettu-quotas` 篡改外部 `app.asar`、`magpie-mihomo-proxy` 无 checksum 下载二进制，均坚决不采用。
- **模型智商 / 能力测试 / 防掺水验真类工具（用户明确不需要）**：`page-pelican-bench`（鹈鹕骑车盲测与定时巡检）、`fingerprint@0.2.7`（防掺水/降智指纹验真）及所有同类模型智商/能力测试插件，一概不采用。
- **Magpie 网关/聚合器专属架构（不适合 LCode）**：跨插件共享单 Node 进程模型（LCode 单账号/通道独立 Worker 隔离更优）、`skill-router` 折叠代理、全量网关录屏会话库、20+ 外部 Agent 写配置连接器（`agent-agy`, `agent-best-agent`, `agent-freefall`, `uos-ai`, `aemeath`, `visual-studio`, `astravia`, `netcatty` 等）、`window-warmup` 定时刷额度（高风控）、`tool-summary`、`amp-usage`、`window.claude.use` 重型微型 PaaS、目标导向侧边栏裁剪、代理 HTML 正则猜字节上限（已有 32 MiB `request-byte-budget.ts`）、`NtQueryInformationProcess` 入站 PID 探针、`claudetui`、`kirocrew`。

---

## 实施边界、插件清单、验证与提交（P0 全部 3 批已完成）

- **实施边界与行为 spec**：已按用户授权顺序完成全部 P0 项，拆分为 3 笔职责清晰的功能级本地提交（均未推送）：
  1. **Commit 1（`186b03cd2`，`P01–P08`）**：spec 见 [provider-p0-remediation-2026-12-18.md](provider-p0-remediation-2026-12-18.md)；
  2. **Commit 2（`03e1fc0f3`，`U02`）**：spec 见 [extension-security-scanning.md](extension-security-scanning.md)；
  3. **Commit 3（`U01`，本记录随该笔一并提交）**：spec 见 [privacy-image-redaction.md](privacy-image-redaction.md)。
- **插件与补丁清单（`P01–P08`）**：
  - 原包升级：`commandcode` `0.1.26 → 0.1.32`、`cursor` `0.2.82 → 0.2.88`（均 pin 自 `020ecc61a5e47439c06957cbaba7ebad77ab86c6`），删除已过时的 `commandcode` `ref-loops` 本地补丁；
  - 行为适配：`agy-cli`（`vendor-agy-1218-patch.mjs` + `agy-linux-signin.mjs` + `vendor-agy-perf-patch.mjs`）、`zcode`（`vendor-zcode-project-access-patch.mjs` + `vendor-remaining-providers-patch.mjs` + `zcode-local.mjs`）、`workbuddy`（`vendor-workbuddy-1218-patch.mjs` + `checkin.mjs` + `plugins.ts`）；
  - 产物已重建：`packages/provider-node/src/provider-auth/plugins/worker-source.ts`（3,200,038 B）与 `third-party/inventory.json` / `THIRD-PARTY-NOTICES.md`。
- **实际验证（全部 3 批汇总）**：
  - **`P01–P08`（`186b03cd2`）**：`agy-cli` 5 套测试 38/38、`p0-remediation-1218` + `claude` + `openai-catalog-version` + `content-refusal` 19/19、`provider-p0-1218.test.mjs` 5/5、`checkin.test.mjs` 10/10、`providerAccountP01218.test.ts` 3/3、`desktop-agent-sync.test.mjs` 8/8、`pnpm test:remote-providers` 46/46；`pnpm test:provider-routing` 277/280 文件通过（3 个既有失败与本批改动零交集：`network-epochs.test.ts:285/326` 为基线既有失败，`providerAccountErrors.test.mjs` 与 `providerAuthorizationCopy.test.mjs` 为 `68adef65` 重构 `@/` 路径别名后直跑 `node --import tsx` 的既有解析失败）；
  - **`U02`（`03e1fc0f3`）**：`extension-security-scan.test.ts` 8/8、`extensionSecurityScanner.test.ts` + `skillsService.remediation.test.ts` + `pluginManagementService.test.ts` + `desktop-agent-sync.test.mjs` 22/22；
  - **`U01`（Commit 3）**：`provider-execution-policy.test.ts` + `privacy-ocr-manifest.test.ts` 7/7、全部 `apps/lcode-cli/packages/adapters/src/model/privacy-*.test.ts` 126/126（含像素级涂黑、64MP/动图 GIF 守卫、`lookalike` 碰撞拒猜、全切片流式还原与冷重启恢复）、`privacyOcrModelManager.test.ts` 本地环回下载/回落/SHA-256 校验/离线导入 2/2、`desktop-agent-sync.test.mjs` 8/8，以及本机实跑 Windows WinRT OCR 识别位图短令牌验证通过；
  - **全仓静态与发布输入门禁（三批均通过）**：`pnpm typecheck`、`pnpm lint`（0 warnings / 0 errors）、`pnpm architecture:check --changed`（`violations: 0, baseline: 0, new: 0`）、`node scripts/licenses.mjs check`、`node scripts/verify-release-inputs.mjs --source=index`；
  - **未执行**：真实厂商线上账号调用、真实远程 Hugging Face 权重下载、真实 Electron 窗口点击 E2E 与安装包打包（未在本次授权范围）。

---

## 实施边界、插件清单、验证与提交（P1 `R01–R12` 全部 3 批已完成）

- **实施边界与行为 spec**：按用户授权完成 P1 运行时可靠性与渠道升级批次全部 12 项（`R01–R12`），拆分为 3 笔职责清晰的功能级本地提交（均未推送）：
  1. **Batch R-1（`6b862a16`，`R01–R07`）**：spec 见 [runtime-reliability-2026-12-18.md](runtime-reliability-2026-12-18.md)；
  2. **Batch R-2（`58bc536f`，`R08–R10`）**：spec 见 [provider-p1-upgrades-2026-12-18.md](provider-p1-upgrades-2026-12-18.md)；
  3. **Batch R-3（`R11–R12`，本记录随该笔一并提交）**：spec 见 [reliability-hardening-2026-12-18.md](reliability-hardening-2026-12-18.md)。
- **插件与补丁清单（`R08–R10`）**：
  - 原包升级：`minimax` `0.2.20 → 0.2.23`、`kiro` `0.1.55 → 0.1.57`、`grok` `0.2.16 → 0.2.17`（均 pin 自 `020ecc61a5e47439c06957cbaba7ebad77ab86c6`）；
  - 行为适配：`qoder`（保留 `0.2.71` pin，`vendor-qoder-p1-1218-patch.mjs`）、`trae`（保留 `0.2.66` pin，`vendor-trae-p1-1218-patch.mjs`，严禁伪装与隐藏 POST 重试）、`agy-cli`（保留 `0.1.95` pin，`vendor-agy-p1-1218-patch.mjs` + `agy-cli-install.mjs`）、`minimax`（`vendor-minimax-checkin-patch.mjs` 适配 4 参 `answer()` 与 `1008` 模型 403 标记）；
  - 产物已重建：`packages/provider-node/src/provider-auth/plugins/worker-source.ts`（3,210,811 B）与 `third-party/inventory.json` / `THIRD-PARTY-NOTICES.md`。
- **实际验证（`R01–R12` 三批汇总）**：
  - **Batch R-1（`6b862a16`）**：新增 `token-estimator.test.ts` + `protocol-r05-r06.test.ts` + `runtime-reliability-r01-r07.test.ts` + `desktop-agent-sync.test.mjs` 19/19 通过、`apps/lcode-cli/packages/core/src/compact/*.test.ts` 20/20 通过、`google-catalog-consistency.test.ts` + `copilot-manual.test.ts` 全通过、`api-key-dispersed-performance.test.ts` 单独复跑通过（`hotP95: 11.24ms`）；全量 `adapters/src/model/*.test.ts` 869/872 通过，剩余 2 条核查确认为基线既有失败（`system-message-compat.test.ts:129` 源自既有提交 `3b67a88a` 补齐 `type: "message"`；`api-key-rate-limit-runner.test.ts:269` 源自未改动之 `createProviderBusinessErrorSseTransform` 同 chunk `enqueue+error` 行为）；
  - **Batch R-2（`58bc536f`）**：新增 `provider-p1-r08-r10.test.mjs` 7/7 通过、核心插件 + 安装 + 签到 + `desktop-agent-sync` 72/72 通过、全量 `vendor-*.test.*` + `backport-*.test.*` 285/285 通过；
  - **Batch R-3（`3eba0d24`，`R11–R12`）**：新增 `reliability-hardening-r11.test.ts` + `marketplace-git-source-r11.test.ts` + `markdownFenceScanner.test.ts` + `free-port.test.mjs` + `extensionSecurityScanner.test.ts` 11/11 通过、`cargo test --manifest-path crates/lcode-execd/Cargo.toml -p execd-vfs` 8/8 通过；
  - **全仓静态与发布输入门禁（三批均通过）**：`pnpm typecheck`、`pnpm lint`（0 warnings / 0 errors）、`pnpm architecture:check --changed`（`violations: 0, baseline: 0, new: 0`）、`node scripts/licenses.mjs check`、`node scripts/verify-release-inputs.mjs --source=index`；
  - **未执行**：真实厂商线上账号调用与桌面端手工 E2E 打包（未在本次授权范围）。

---

## 实施边界、验证与提交（P2 OAuth 供应商全量收尾 `X04` / `X05` / `X10-OAuth` 已完成）

- **实施边界与行为 spec**：按用户明确授权（「进行做完」），将 2026-12-18 轮次全部剩余 OAuth 供应商候选（`X04`、`X05` 及 `X10` 本地 OAuth 插件 `risk` + Bidi 过滤）一次收口，spec 见 [provider-p2-oauth-closure-2026-12-18.md](provider-p2-oauth-closure-2026-12-18.md)（仅本地验证提交，未推送）。至此本轮所有 OAuth 供应商吸收项（`P01–P08`、`R08–R10`、`X04`、`X05`、`X10-OAuth`）全部闭环。
- **产物与重建**：`packages/provider-node/src/provider-auth/plugins/worker-source.ts`（3,213,279 B）与 `THIRD-PARTY-NOTICES.md` 已按序重生成并通过 `node scripts/licenses.mjs check`。
- **实际验证**：
  - 新增测试：`provider-p2-x04-1218.test.mjs`（4/4）、`authorization-diagnostics-p2.test.ts`（2/2）、`providerAccountP2X05X10.test.ts`（5/5）、`providerQuotaCredits.test.ts`（2/2）、`oauth-plugin-picker.test.mjs`（1/1），共计 14/14 通过；
  - 既有回归：`remaining-providers.test.mjs`、`provider-p0-1218.test.mjs`、`provider-p1-r08-r10.test.mjs`、`oauthLocalPlugins.test.ts`、`providerCatalogClient.test.ts`、`model-antigravity-cli-rename.test.ts`、`desktop-agent-sync.test.mjs`（53/53），以及全量 `providerAccountQuota*.test.ts` + `*claude*.test.ts`（271/271）、`vendor-*.test.*` + `backport-*.test.*` + `providerQuotaSummary.test.ts` 全通过；
  - 全仓门禁：`pnpm typecheck`、`pnpm lint`（0 warnings / 0 errors）、`pnpm architecture:check --changed`（`violations: 0`）、`node scripts/licenses.mjs check`、`node scripts/verify-release-inputs.mjs --source=index` 全通过；
  - 未执行 / 环境受限：真实厂商线上联调；`packages/web/test/provider-oauth-plugins.test.mjs` 与 `provider-authorization-locale.test.mjs` 依赖 Playwright `chrome-headless-shell`，本机未安装对应浏览器二进制（如实记录，非本批回归）。

---

## 延续到下一轮（含历史暂缓项复审）

| 未吸收候选 | 原因/依赖 | 下次重审或落地条件 | 优先级变化 |
| --- | --- | --- | --- |
| **`E01`** `agy-tui`（Magpie 推荐的 Antigravity TUI 桥接，本轮 29 提交至 `0.1.86`） | 强依赖 `tui-helper`/`mcp-helper` 且上游明确 Windows 未实测；LCode 现有 `agy-cli` 可通过 `P01`/`R10` 快速修复 | 若 `agy-cli` ACP 路径遭封禁或停用时，立项评估在 LCode 复刻跨平台（含 Windows）TUI 驱动 | 观察跟踪（维持暂缓） |
| **`E02`** 官方 Vertex AI ADC 渠道（`gcp-ai` 推理链路）与可合规本地导入渠道（`gemini-acp-opencode`、`mistral-vibe`、`codearts`、`atomcode`、`deveco`、`sub2api-account`、`inferyard`） | LCode 已有通用本地 OAuth 插件导入（[oauth-local-plugins.md](oauth-local-plugins.md)）与 OpenAI 兼容配置；`gemini-acp-opencode` 为 1 个月预览且受 Google 无偿条款记录提示词 | Vertex AI 纯 ADC（不含 Chrome 刮 Console 赠金）在企业需求明确时评估原生接入；其余交由用户按需本地导入或 MCP | 探索/暂缓 |
| **`E03`** 云端双向同步（Google Drive / WebDAV + 轮转 OAuth「寄放/认领」+ `Edited` 三路合并） | LCode 已有不可变加密备份（OSS/MinIO/本地，见 [backup-management.md](backup-management.md)），Google Drive 需桌面 OAuth 审核维护 | 本轮先拆出独立代理 `X06`；仅在明确启动多桌面设备实时配置双向同步时重审 | 暂缓 |
| **`E04`** 历史暂缓供应商复审：`catpaw` (`0.2.9`)、`loomy` (`0.1.19`)、`orcaterm` (`0.1.12`) | 本轮核查 3 者仍属非官方桌面抓包/逆向网页会话，用户未调整范围 | 仅在厂商开放官方稳定授权接口或用户明确授权实验性接入时重审 | 保持暂缓 |
| **`E05`** 历史跨轮暂缓项：本地小模型 NER（`11-16` R10）、跨 Agent 会话导入（`memorysql`）、Session Title 模板与完整订阅账单（`12-11`）、Office 排版渲染与 CUA 协作规范（`12-13`） | 非本轮最高杠杆痛点，或已有更优原生路径 | 在对应产品专题立项时重审；本轮聚焦先落地 `P01–P08`（止血）与 `U01–U08`（独特 LCode 王牌） | 保持暂缓 |
