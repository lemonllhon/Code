# 技能使用模式

## 产品规则

技能设置使用四选一控件，按“自动使用、按需使用、仅手动、停用”排列。未设置路径覆盖时，优先采用技能声明的默认模式。

### 第三方技能的默认调用方式

- 在用户、项目和已启用插件的技能发现阶段读取 `SKILL.md` 顶层 `disable-model-invocation: true`，默认仅手动。采用布尔标量，兼容行尾注释与 CRLF。未显式声明仅手动时，顶层 `lcode-usage-mode: on-demand` 可声明按需。布尔字段缺省、false、引号包裹的字符串、嵌套字段、注释和正文示例都不关闭自动目录。手动不参加检索，显式引用和命令依赖沿原有权限执行。
- 导入后首次发现、设置列表、CLI 列表、会话手动目录和下一轮提示词共用声明解析规则。发现只读，不改第三方文件，不自动生成配置。没有覆盖时同路径升级跟随最新声明，路径变化按新技能处理，不按名称跨插件继承。
- 已保存的路径模式优先于声明，合法 `mode` 优先于旧 `enable`，旧 true 和 false 分别表示显式自动、停用。无模式字段的空对象不等于用户选择自动。继续遵守工作区覆盖与插件、工作流的停用边界。用户明确选择自动后即使文件声明仅手动，重启和原路径升级仍为自动。
- 旧版选择自动时已删除的覆盖与从未配置的路径无法区分，统一按当前声明处理。仅用户显式设置才写入对应路径，移除通用技能后沿原清理路径删除覆盖。

| 模式                 | 默认提示词技能目录           | AI 关键词检索      | 用户明确引用 |
| -------------------- | ---------------------------- | ------------------ | ------------ |
| 自动使用 `auto`      | 名称与简短说明，低预算仅名称 | 不重复列出         | 可用         |
| 按需使用 `on-demand` | 不包含                       | 可检索、可按名加载 | 可用         |
| 仅手动 `manual`      | 不包含                       | 不检索、不建议     | 可用         |
| 停用 `disabled`      | 不包含                       | 不检索，拒绝加载   | 隐藏         |

目录先过滤后格式化，低预算不得泄露按需、仅手动项。模型在例行操作前先看已有目录，需要专门能力且目录不匹配时通过 Skill 的 query 查找，再以返回的准确名称加载合适的技能。搜索不加载技能正文，也不产生技能使用记录。当前真实用户明确引用、用户主动运行的命令所声明的前置技能仍可以加载。普通模型调用不以偶然出现的文字、模型自述或历史引用授权仅手动技能。用户已有模式不升级、不重置。详见 [搜索与内置分配](skill-on-demand.md)、[配置](skill-on-demand-storage.md)、[界面](skill-on-demand-ui.md)。

插件技能遵守同样的单技能模式；插件整体停用仍优先阻断其根目录，单技能模式不能重新启用插件。工作流的额外 disabledPaths、owner/lease、远程 attachment 路由和 stale run 边界保持原有约束。

## 所有者、接口与兼容

- 目标 Host 的 SkillsService 是设置写入唯一所有者，沿现有串行写队列更新 CLI config 的 `skills[SKILL.md 规范路径]`；Renderer 只展示服务结果，不创建第二份已接受状态。
- 共享契约提供严格校验的 `SkillUsageMode`（`auto | on-demand | manual | disabled`）与旧配置解析规则。新接口 `ISkillsService.setMode` 复用原写入路径；旧 `setEnabled(true/false)` 分别映射 auto/disabled。
- 新模式覆盖只存 `mode`，包括显式 `auto`。修改模式不覆盖其它技能及全局 skills 配置。
- 管理列表返回 mode，并从 mode 派生旧 enabled 字段（按需使用和仅手动均为 true）。对话只读 catalog 继续包含 auto/on-demand/manual，附加可选 mode 字段兼容旧 payload；disabled 不出现。
- CLI config adapter 将单数 `skill` 和现有复数 `skills` 路径覆盖统一成同一运行态配置。NodeSkillAdapter 只排除 disabled，并通过现有 `policy.allowImplicitInvocation` 与 `policy.onDemand` 区分 manual 和 on-demand。默认提示词 builder 仅消费允许隐式调用的投影，手动加载消费完整可用目录。
- 支持技能与模式热更新（详见 `specs/skills-hot-reload.md`）：驻留 Session 与预热草稿在查询手动目录（`getSkillCatalog`）及下一轮准备阶段（`prepareTurnExecutionModel`）动态重读磁盘技能根与 CLI config 模式覆盖；无变更时前缀字节保持一致以保留 KV-Cache，变更后在当前会话下一轮及新对话立即生效，不回溯撤回已写入历史的工具正文。手机与 Desktop 都通过目标 Host 的同一服务与会话目录读取模式。
- 非法模式在服务与配置/协议边界拒绝，不静默映射到 auto。写入失败保持原模式并展示错误，不发布成功失效通知。

```mermaid
sequenceDiagram
    participant UI as Desktop / 手机设置 UI
    participant S as 目标 Host SkillsService（设置所有者）
    participant C as CLI config
    participant R as Session Runtime（目录快照所有者）
    UI->>S: setMode(workspaceIdentity, skillId, mode)
    S->>S: 串行 admission，校验模式与技能路径
    S->>C: 更新唯一 skills 路径覆盖
    S-->>UI: 写入完成
    UI->>UI: 使对应 workspace 预热草稿失效并刷新列表
    R->>C: 初始化、查询目录和准备下一轮时读取覆盖
    R->>R: 读取当前声明，合并显式覆盖及停用限制，冻结本轮目录
    R-->>UI: 手动召回 catalog（auto + on-demand + manual）
    Note over R: 默认提示词只投影 auto；显式加载可访问 auto/on-demand/manual
```

不新增流、snapshot 或 queue 协议；desktop-continuous 与 web-remote-replayable 共用既有 Host 服务和 Session authority，模式设置不由 relay/Main 保存。

## 验收与测试

1. 同时安装 auto/on-demand/manual/disabled 技能：默认提示词（含预算降级）仅含 auto；全 on-demand 或全 manual 时不生成空技能段。
2. manual 出现在 workspace 与 session 的手动目录，用户明确引用后 Skill 工具能加载完整正文；disabled 从目录消失且显式加载失败。
3. auto → on-demand → manual → disabled → auto 持久化往返正确，重新读取配置仍一致；旧 enable 覆盖、单数/复数覆盖、符号链接规范路径均兼容。
4. 配置非法模式失败；服务拒绝非法 mode；并发设置经原写队列保留不同路径覆盖。
5. 使用真实设置组件和手动目录映射进行浏览器 E2E，验证桌面与窄屏上的模式选择、重载保留、手动选择和默认目录过滤；自动使用、仅手动、停用的中英文可访问标签齐备。
6. 保留现有 Session 快照与工作流子运行时继承测试，验证 manual policy 不丢失；运行根目录及 CLI 的 typecheck、lint，以及架构检查。
7. 混合导入声明仅手动和普通技能，检查完整和低预算目录、显式插件名加载、Host 设置与 CLI 模式一致。验证声明变化、显式自动、旧 enable、停用、移除及同路径重装，覆盖驻留会话从无覆盖切换到显式自动及撤销覆盖。

## 实施与验证记录（2026-10-31）

已完成共享模式契约、Host 串行设置写入、CLI 配置解析和技能发现、默认目录过滤、手动目录协议投影、原三模式设置控件及中英文说明。改动模块为 shared、services、ui、lcode-cli，Web 仅增加永久回归测试。设置仍由目标 Host SkillsService 唯一写入，Session Runtime 仍拥有冻结目录；事件顺序见上图。

- 根目录 `pnpm typecheck`、`pnpm lint` 通过；CLI `pnpm --dir apps/lcode-cli typecheck`、`pnpm --dir apps/lcode-cli lint` 通过。CLI lint 仍报告原有的 `core/src/tool/registry.ts` 和 `bootstrap/integration-tests/background-compact-durable.integration.test.ts` 两条 warning，无新增 lint 错误。
- 使用 Node 24.21.0 执行共享模式、配置文件、技能发现/加载、工作流子运行时继承及 `scripts/skill-usage-modes.test.mjs`，共 9 项通过。覆盖预算降级、仅手动全量目录为空、符号链接、旧配置、单复数覆盖优先级、CLI list/inspect、Session catalog 的严格协议校验、真实 Skill handler 加载和并发写入。
- `node --import tsx --test packages/web/test/skill-usage-modes.test.mjs` 通过。使用真实 SkillsSection、模式选择器和手动引用 hook，在 1280px 中文及 390px 英文下验证模式往返、刷新持久化、显式引用、默认提示词和失败回退，并核对截图。浏览器夹具使用受控服务；未进行真实模型、手机真机或远端 Host 联调。
- 本轮改动文件的根目录/CLI 格式检查通过；`pnpm architecture:check --changed` 为 violations 0、baseline 0、new 0。未刷新架构 baseline。
- 本轮文件（不含本文）的净变化为 +625 行（新增 705、删除 80，包含测试和夹具）；统计排除同时存在的其它工作改动。
