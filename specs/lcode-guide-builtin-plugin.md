# Lemon LCode Guide 内置配置与排障指南

## 产品规则

- 新增当前仓库维护的 `@lcode/lcode-guide-plugin` 内容包，Lemon `0.1.0`，公开身份为
  `lcode-guide@lcode-plugins-official`，默认启用。只借鉴 ZCode Guide 的资源分类与诊断
  思路，依据当前 checkout 重写内容；旧缓存仅供调查参考，不作为新包发布输入。
- 覆盖 MCP、命令、技能、Hooks、插件的配置和故障排查，说明 User/Workspace、Host
  与手机/远端客户端的区别。示例以当前 schema、发现顺序、CLI 命令和真实 UI 为准。
- 提供 `/guide [问题]` 与六个可独立发现的技能：配置导航、MCP/命令/技能/Hooks/插件
  诊断。按任务仅加载所需 reference；不复制动态工作流技能，不接管 `/lemon` 或
  `/workflow`，不启动后台进程或新增 MCP 工具。
- 精确兼容历史 `lcode-guide@zcode-plugins-official` 与 `zcode-guide@zcode-plugins-official`
  配置及引用；显式新键（包括 false）优先，Workspace 的已有覆盖规则不变，第三方
  同名插件不纳入迁移。canonical/default/metadata 统一使用新身份。
- 当前物理根为 `plugins/cache/lcode-plugins-official/lcode-guide/0.1.0`。随包内容齐全
  才允许发布；缺文档或技能时明确失败，不回退旧 Guide，不恢复旧市场或复制旧 cache。
- 遵守既有内置生命周期：可启停、不可卸载；保留显式停用与历史 suppression。
  诊断区分已确认事实和假设，复用现有配置入口，修改后验证实际能力。不以清空 cache/
  data、改默认市场、绕过信任或扩大权限作为通用修复。
- 保留适用的上游许可/归属，Lemon 维护标识不能抹去参考来源。

## 所有者与接口

- CLI plugin adapter/config 是插件 inventory、开关、别名和路径的唯一所有者。
  指南只提供说明；现有 command/skill resolver 装配提示词，不增加配置写入路径。
- MCP manager、Hook trust 与执行 owner、当前 Host attachment 继续管理各自状态；
  指南不得声明项目 Hook 默认可信、把本机路径用作远端路径，或手工重建会话/Host。
- Filesystem、Desktop、SEA、Remote Agent 的分发合同均包含命令、六个技能、references、
  示例与归属文件；发布及缓存校验不能只检查空壳 manifest。

```mermaid
sequenceDiagram
  participant P as 当前源码内容包
  participant C as CLI inventory/config owner
  participant R as 原有 command/skill resolver
  participant H as 目标 Host 的配置与执行 owner
  P->>C: 校验并 seed Lemon 0.1.0
  C->>C: 规范化精确别名；合并 scope，保留显式 false
  C-->>R: 当前路径、启用态、命令与技能
  R->>R: /guide 或匹配技能，仅加载所需 references
  R->>H: 按用户任务读取配置和运行时证据
  H-->>R: 实际路径、诊断、信任/连接/能力状态
  R->>H: 用户授权范围内通过既有入口修复并验证
```

## 验收

1. 空配置发现 Lemon `0.1.0`，根路径与 manifest 一致，`/guide` 和六个技能可用；
   命令装配可解析指定技能，参数进入实际提示词。
2. 旧/新身份去重，false、options、Workspace 覆盖、历史引用有效；第三方同名隔离。
3. 示例经实际配置 schema 校验；隔离 User/Workspace 夹具验证 MCP 同名覆盖、命令/
   技能发现和项目 Hooks 的信任语义，防止沿用旧指南错误。
4. 内容链接均可解析，所有声明的必需资产均进入 filesystem/SEA/Desktop/Remote 合同；
   缺失 reference 时拒绝发布，旧 guide cache 不参与 fallback。
5. 根目录及 CLI typecheck/lint、架构检查与相关回归实际执行，分别报告失败或限制。
   当前安装版二进制未更新时不声称运行中应用已热更新。

## 实际构建补充

真实 CLI 验证暴露了现有打包器将 Shared 根别名当作文件前缀，从而错误解析其新增公开
子路径的问题。沿用现有显式 alias 合同，补齐 `provider-execution-policy` 与
`privacy-rules` 的公开入口映射，不新增实现导入路径或运行时 fallback；通过实际 CLI
build 与干净 profile 的 `/guide`/技能查询验证。

## MCP 逐工具审批指南

- MCP 配置参考说明设置入口、四种选择、用户与工作区权限、同名服务器覆盖，以及工具名单与审批的区别。
- MCP 诊断技能区分未发现工具、审批等待或拒绝、服务器调用失败。以目标 Host 的连接状态、有效配置和工具卡片作为证据。
- 沿用 MCP 配置和运行时权限服务。stdio 示例按当前 schema 验证，覆盖用户保留允许与工作区过滤允许。内容更新通过现有内置插件资源校验与缓存刷新交付。
- 同步说明服务器默认审批、HTTP 环境变量凭据、启动就绪和并发设置。明确配置作用域、缓存边界，以及必需服务器不可用时的处理方式。

## MCP 超时与版本协商指南

- 配置导航与 MCP 诊断技能能定位启动、版本探测和工具调用超时；详细规则集中在 MCP reference，入口只提供路由和诊断要点。
- 区分 `startupTimeoutMs`、`versionProbeTimeoutMs` 与 `timeoutMs`，说明毫秒单位、正整数校验、默认值、auto 为旧版回退保留一半启动预算，以及固定新版和 legacy/SSE 的差异。仅提高工具调用超时不能解除默认 5 秒探测上限。
- stdio/HTTP 示例提供自动协商探测 15000 毫秒、启动 40000 毫秒、工具调用 30000 毫秒的完整 `mcp.servers` 片段。表单留空或 JSON 删除探测字段恢复默认；保存后通过原入口重连，验证目标 Host 实际生效的配置与握手、工具枚举。
- 复用原内容摘要、内置缓存刷新和 filesystem/Desktop/SEA/Remote 分发合同。指南不增加配置 owner 或写入路径，不修改正在运行的安装版缓存。
- 验收使用当前 schema 和协商预算计算校验两份示例，执行现有指南 resolver、内容链接与分发资产回归，并校验修改后的技能 frontmatter。

## 2026-10-31 验证记录

- 已提供 `/guide`、六个技能、七份专题 reference 与四份 JSON 示例；21 项必需内容
  资产由 filesystem、Desktop 共享 staging、SEA 与 Remote Agent 合同共同校验。
- 72 项回归全部通过，无跳过：包括实际构建 CLI 在全新资料根查询 `/guide` 和六个
  技能、真实参数展开、旧身份与 Workspace 停用、命令同名优先、技能同名并存、
  MCP User 覆盖、项目 Hook 待信任、文档链接、缺失 reference 拒绝 staging，以及
  原有插件/宿主/工作流/原生资源与生成文件回归。
- 六个技能通过 skill-creator 校验器；四份示例经当前 LCode schema 解析。配置行为
  验证使用隔离夹具，不能据此声称用户自己的 MCP 已连接或业务 Hook 已执行。
- 根目录与 CLI 的 typecheck、lint 均退出 0；现有 Turbo 跨 workspace 锁文件提示及
  background-compact 集成测试的 optional-chaining 警告保留。实际 CLI build 成功，
  架构 violations/baseline/new 均为 0，格式检查与 git diff --check 通过。
- OAuth worker、许可证 inventory 已更新，库存输入哈希校验通过。新增内容包无外部
  运行时依赖，保留 MIT 许可及上游归属。
- 本机已从当前源码生成 `lcode-guide/0.1.0`，实际作者 Lemon、enabled=true、
  skillCount=6，位于 LCode 缓存命名空间。桌面安装版未替换或重启。
  检查发现旧安装版在本轮开始前重新生成过四个历史缓存，已通过既有来源校验和新根
  完整性校验清理；持续采用新规则仍需更新安装版，不能将缓存清理视作进程热更新。
- 涉及 Shared、CLI、Desktop 与 Server 的现有模块；唯一可变状态所有者仍为原有
  inventory/config/执行 owner。内容、测试及发布接入净增 1076 行（+1100/-24，
  不含本 spec 与生成的 worker/inventory），未引入第二条配置写入路径。
