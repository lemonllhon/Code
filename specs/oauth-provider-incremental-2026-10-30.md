# OAuth 增量升级、稳定身份与额度恢复

## 范围与来源

在上一轮 OAuth 升级基础上吸收 plugins `f6412abc6f6cb4808fc380ef6a3a3f5e870790b1`（WorkBuddy 0.2.1、ZCode 0.1.36）与 Magpie `1534474c8ee1f7e1d45e2574c463a8cb11bd466e` 的相关改进。其他插件 pin 保持上一轮已验证版本。Claude Desktop 密钥解密、Windows 自动安装、GoAnyAPI 不纳入；CatPaw、Loomy、OrcaTerm 继续排除。

## P0：WorkBuddy 稳定身份

ProviderAccounts 原账号存储 mutation 是唯一准入和迁移入口。WorkBuddy CN / AI OAuth 的稳定身份来自渠道、uid、enterpriseId；企业名称、昵称、手机号和上游 accountId 仅是展示元数据，不能成为新身份。API key 和缺少可证明身份的历史记录继续按原凭据证据处理，不按同名猜测。显式不同用户或企业不得合并。

新登录与旧 grant 同一稳定身份时更新原 connectionId、generation/routingEpoch，保留启停、别名、签到设置和统计归属。旧 grant 可从原 uid / enterpriseId 推导身份，无需扫描本机文件；信息不足只允许同凭据升级。不能把已误合并丢失的凭据凭空恢复，也不能把含糊企业状态默认当作个人号。

非个人浏览器登录无法解析企业 ID 时失败，不能回退个人身份。桌面导入携带原企业 ID；后续本机应用切换用户或企业时拒绝沿用该连接，缓存也以用户与企业共同隔离。用户重新授权后才更新原凭据事实。

## P0：Codex 402 额度恢复

仅 Codex 原生账号端点的 402 进入专用额度拒绝通道。保持原 HTTP 状态与正文；有界读取允许的数字 reset 字段，不从任意文本推断，不将其他供应商、ChatGPT API 或裸 401/403 当作同一种额度事实。

期限依次采用明确的供应商 reset、相关且完整的耗尽窗口重置时间、明确 Retry-After；均无证据时使用 Codex 专用 5 小时默认值。期限有上限；不创建余额、不清除未覆盖借记，不把所有供应商统一冻结。

ProviderAccountQuotas 继续唯一持有额度读数。RoutingRecovery 唯一持有账号冷却、版本和恢复凭证；凭证只记录该次失败的安全额度基线，不增加第二份计时器或额度缓存。读取到更晚且完整的新修订，并证明耗尽窗口已恢复、周期已切换或明确 credits 增加时，可提前解除对应故障。旧修订、partial/stale、相同读数、无关窗口、晚到失败和不同授权代次均不能解除。通用故障覆盖后不能被旧额度凭证清除。

Runner 继续拥有重试和等待预算；单次许可只对应一个模型 POST。402 的安全归因和恢复时间贯穿现有 Host/Agent 反馈，其他账号可在下一许可继续，不能让一个 turn 在插件里等待数小时或内部重放。

私有 relay 的严格 DTO 只允许明确的恢复标记、作用域和整毫秒时间。上游非法或未知提示在源头逐字段舍弃，不能让无效辅助 header 把成功响应变为 502。请求头不接受这些服务端事实。

SDK 的 APICallError 与现有 ProviderBusinessError 包装均遵循这一规则：后者可能只保留 responseStatus，专用 Codex 事实必须在通用 insufficient_quota 终止分类前处理。没有专用事实的 API 余额错误仍维持原终止语义；取消与已提交输出的保护优先。

## P1：计费身份、回退与参数

- ZCode 0.1.36 将赠额名称改为模型在前。额度资源身份独立于显示名，从固定插件的 plan/user-plan/bucket/model 事实派生；同名不同赠额不能合并，改名和重排不能清掉原借记。未知身份保持原保守 probe 语义，不能伪造稳定 ID。签到 effects、截止和原账号锁保持上一轮规则。
- 内置 Worker 的 pin 通过编译产物发布，在进程重启时生效，不热替换运行中的账号 owner；不在升级期间给旧内存借记创建另一套别名映射。
- 原账号池补齐“中转暂时失败、最后候选额度耗尽、前者恢复”场景；耗尽候选同样进入冷却，允许预算内重新评估先前路线，不增加跨供应商路由组或第二条重试队列。
- 公共调度器返回独立候选中最早的有效恢复时间；硬会话绑定仍只考虑绑定账号。账号内部多资源冷却继续取最晚截止，不能把两种关系混为一谈。
- 现有请求 options 在账号回退和重试中保持 reasoning effort / speed。目标模型能力映射只在原配置入口进行，显式设置优先，未知能力不猜测。历史及传给 SDK 的请求副本不能被兼容转换反向改写。

## 其他有益机制的系统处理

按当前源码核验技能扫描、插件原子安装/持久数据分离、usage 查询归属与请求转换稳定性，补实际缺口与代表回归。扫描和读取合并只在原调用 owner 的一次读取内共享，使用显式 generation / identity fencing；不增加跨 workspace 全局缓存。生成依赖目录不应成为技能，也不跨版本/平台搬运旧环境覆盖新包；用户源码和锁文件仍按真实修改处理。统计按原 request/session/parent 关系归属，不另建账本。

现有共享扫描策略已过滤 node_modules、构建产物、隐藏虚拟环境；补齐 venv / site-packages，由 Host 递归扫描与 Agent 同步/异步扫描共同消费。插件安装已使用版本目录原子激活、状态提交失败回滚及独立 data 目录，继续验证既有边界。usage 沿原 Agent DB 聚合、UUID/模型隔离及别名归一规则，不新增外部日志抓取。

LCode 当前未提供 Magpie 的外部会话日志聚合器、发送前 PII 掩码产品或外部应用登录切换管理器；本轮吸收其中的稳定请求、明确归属、互斥策略和缓存边界，验证当前机制，不新建这些产品。

## 所有者与事件顺序

```mermaid
sequenceDiagram
  participant R as 原 Runner
  participant H as 原 Host 账号 owner
  participant Q as 原 Quotas / Scheduler / Recovery
  participant D as 原 driver / 独立账号 Worker
  R->>H: workspaceIdentity / remoteSessionId / turn / attempt
  H->>Q: 原读取 flight、一次预留
  H->>D: 一份许可的一次模型 POST
  D-->>H: 原 402 + 安全恢复事实
  H->>Q: 当前代次的账号冷却与证据
  H-->>R: 原失败 / retryAt / dispatch 事实
  R->>H: 预算允许时申请下一次 attempt
  H->>Q: 新额度修订证明恢复，CAS 解除对应故障
  Note over R,Q: Desktop continuous 与手机 replayable 共用原 owner/lease；不新增 Host、队列或凭据写入路径
```

## 验收

先补红色回归，再实现。覆盖同名个人/企业、多企业、CN/AI、重登改名及历史迁移；402 reset/窗口/缺省时间、单账号与多账号、取消和反馈幂等、旧修订/部分读数/通用故障不能误解冻；赠额改名/重排/多套餐和借记保留；回退 effort/speed、单 POST、历史副本；技能依赖目录、原子安装和统计归属边界。

执行相关实际 Worker、公共路由、原 Host/远端 provider 和 CLI 回归；根 typecheck、lint、changed 架构和定向格式检查；生成 Worker 与许可证材料并校验重现。已有其他会话的未提交改动保留。freshness 远端 SSH 当前失败，如实报告；不进行真实供应商调用、运行中账号迁移、提交或发布，不将夹具结果宣称为真实账号验证。

## 实施与验证记录（2026-10-30）

- WorkBuddy 0.2.1、ZCode 0.1.36 的 Git 原始字节和哈希已固定；仅在校验后的构建副本应用 LCode 边界补丁。原始 vendor 文件不手工修改。
- 已先执行失败回归再修复：同名账号覆盖/改名重复、缺失企业身份、桌面账号漂移、402 包装与通用额度错误冲突、转发遗漏/非法辅助头、候选最早恢复时间和 Python 依赖目录误扫描。
- `pnpm test:provider-routing`：最终 **1427/1427**，零失败。此前与许可证扫描并行时曾触发 10 万 Key 性能门槛；隔离复测 p95 **15.5ms**，随后原命令全套通过，没有修改性能断言或阈值。
- 最终冻结 Worker 的全部插件测试：**434/434**，包括 WorkBuddy 两个区域的企业登录、桌面身份边界及 ZCode 赠额身份/改名重排。
- 原生驱动、技能扫描/加载、ZIP 边界、usage 查询等组合回归：**166/166**；最终 Host/远端额度专题 **29/29**。另有原子升级、完整业务错误 fetch 包装、生成/流式恢复专项验证。
- 根 `pnpm typecheck`、`pnpm --filter @lcode/adapters typecheck`、`pnpm lint`、`pnpm fmt:check` 均通过；格式检查覆盖 5284 个文件。
- `pnpm architecture:check --changed`：baseline **0**、new **0**。涉及 provider、provider-node、services、shared、lcode-cli 和根装配脚本，无新增跨模块实现导入；原 Quotas、Recovery、Runner、账号存储分别保留唯一状态所有者。事件顺序及桌面/手机边界见上图。
- 核心账号/路由实现 16 个文件合计 `+385/-69`，净 **+316** 行；此口径包含两个新只读策略/投影文件，排除测试、spec、vendor、生成物、许可证与已有 OAuth 同文件兼容补丁。
- 内置 Worker **2378313 bytes**，生成文件 SHA-256 `0483fdbbca1c0eda50a78e02d67c1d3a11e4c0d7c7ee0d9072381f0b75ba4b37`。共享协议并行变更后已重新生成；发行同步测试 **7/7**。
- 许可证已重新生成并通过 `readReleaseVerifiedNotices()`：1203 个包版本、31 个复制组件、18 个原生归档；保留原材料审查基线，未修改门槛。
- Z.AI / BigModel 的个人、团队和 Start Plan 路径通过真实 Worker + 本地供应商夹具验证 GLM-5.3-Flash；**没有执行真实账号的线上 OAuth/推理联调**。工作区 freshness 的远端 SSH fetch 未成功，其余验证基于当前检出源码；本轮未执行提交或发布。

## 提交快照校验

用户授权提交后，仅选择本轮 OAuth、原生授权错误处理、插件升级、公共路由、相关测试和 spec。其他任务的暂存源码保持独立。隔离快照以 `93e4c33e` 为父基线，按该快照重新生成 Worker，避免包含尚未提交的 Worktree 协议。

隔离 Worker 为 **2374860 bytes**，SHA-256 `aa3bab082e7976939b04343aa214bb6e1bff6a8330e598a0ec4ec46126342790`；许可证先由完整生成器生成，基线推进后仅 Worker 输入变化，已刷新其 14 处哈希引用并通过原 `readReleaseVerifiedNotices()` 校验。关键回归与发行同步合计 **17/17**。测试响应工厂补充显式全局 `Response` 类型，避免声明生成泄漏本机依赖目录。线上 OAuth 验证边界不变。
