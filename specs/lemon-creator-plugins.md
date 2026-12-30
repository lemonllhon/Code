# Lemon 插件创建器与技能创建器

## 产品规则

- 新增本仓库维护的 `plugin-creator` 与 `skill-creator` 两个内置内容插件，作者 Lemon、
  版本分别为 `0.1.0` 和 `0.2.1`，canonical 身份使用 `@lcode-plugins-official`。默认启用，精确兼容旧
  `@zcode-plugins-official` 身份；保留显式关闭、options、scope 和第三方同名隔离。
- 原创建器只作功能与许可参考，不从旧用户缓存发布。新插件使用 LCode 的真实
  `.lcode-plugin/plugin.json`、`${LCODE_PLUGIN_ROOT}`、配置/发现/安装规则，保留 MIT
  许可及适用上游归属。物理根使用当前 `cache/lcode-plugins-official`。
- 提供 `/create-plugin` 与 `/create-skill`，分别加载自己的 qualified skill。创建、
  改进、测试和排障沿用用户目标与已给授权，不因旧指南的手工交接惯例阻止已授权操作。
  仅生成源码/目录不代表已安装或已验证业务能力；未授权时不擅自安装、启用或发布。
- 插件创建器保留原有选组件脚手架、完整性预检、本地 dev 市场、安装/更新/试用流程。
  生成器只创建新目录，不提供覆盖已有源码的 force 路径；修改已有插件应保留 manifest
  身份和无关字段。MCP 握手骨架不被描述为已经实现工具，Hook 骨架默认停用。
  生成的命令使用 `<name>-help`，避开当前 LCode 的内置 `/help` 保留名。
- 本地市场 ID 按实际目录稳定生成，catalog 更新幂等，保留其他条目、顺序与展示元数据；
  同名不同来源拒绝覆盖，路径及符号链接越界拒绝。只有这一个 catalog owner 写文件，
  用独占锁和临时文件原子替换，不编辑全局 known/installed inventory 或内置缓存。
- 技能创建器覆盖意图提取、当前 LCode 格式与路径、创建/编辑、触发描述、渐进加载、
  实际提示词试用和反馈迭代。默认项目 `.lcode/skills/`，用户明确路径优先，支持
  `.agents/skills/`；不错误宣称项目技能总优先或同名只发现一个。
- 技能创建器与设置页共享新技能的三种启用模式。`init-skill.mjs --mode auto|on-demand|manual` 省略时沿用自动，按需与仅手动使用 [技能声明](skill-usage-modes.md)。非法值在创建目录前拒绝。设置页“默认”恢复这个声明。编辑已有技能应保留原模式，除非用户指定修改。
- 提供仅依赖 Node 的技能初始化、可携带预检和评估用例格式校验；不引入 Python/
  私有服务依赖。评估工具只验证用例，模型行为评估必须实际运行并记录结果，不能伪造
  触发率/准确率。普通 Desktop 没有命令运行时的场景可用现有文件工具和 UI 完成。
- 预检与 LCode 真实校验分层：便携脚本不冒充宿主 manifest schema，CLI 可用时通过
  已有 `lcode plugins validate` 等命令检验。所有脚本读写使用异步 IO、参数数组，
  不执行生成内容、Shell 拼接、安装第三方包或修改权限作为预检的一部分。
- 既有内置生命周期保持：两个创建器可停用、不可卸载。用户创建的个人来源插件仍可
  安装/更新/卸载；更新必须沿现有 CLI owner 保留停用状态、options 与 data。

## 所有者、接口与时序

- 创建器脚本只拥有用户选定的源码目录、技能目录与开发 catalog；不存在第二份插件
  安装状态。创建失败保留可检查的已生成文件，不自动递归删除或覆盖重试。
- 本地写入独占、显式报忙，不通过重试延迟掩盖同时写入。scope、workspace identity、
  remote Host 与权限由原有服务负责；手机/远端操作发生在目标 Host。
- Filesystem、Desktop 共享 staging、SEA 和 Remote Agent 分发同时包含命令、技能、
  脚本、参考与许可。缺任何必需内容时拒绝发布，不回退旧作者的缓存。
- 创建器的静态 definition 单独维护，原有定义类型提取为纯契约并保留原导出路径，
  避免继续堆大文件或引入循环依赖。插件创建器沿用现有客户端自带图标，新旧身份
  通过同一 canonical 解析匹配，不访问旧 CDN。

```mermaid
sequenceDiagram
  participant U as 用户/当前 LCode Agent
  participant A as Lemon 创建器脚本/文件工具
  participant M as 本地源码与 dev catalog
  participant C as 原有 CLI inventory/config owner
  U->>A: 目标、目录、组件与已授权操作
  A->>M: 独占创建源码；内容预检
  A->>M: 锁内校验同源、更新 catalog、原子提交
  M-->>U: 实际路径、完整 ID、版本与预检结果
  U->>C: 授权范围内添加来源、安装/更新、配置
  C-->>U: 当前 root、开关、组件与诊断
  U->>C: 最小实际能力验证；记录结果与未验证项
```

## 验收

1. 当前源码 seed 出两个 Lemon `0.1.0`，命令/技能可发现；旧键停用与 Workspace 覆盖
   生效，默认启用名单与 CLI 一致，第三方同名不被改写。
2. 初始化插件可生成真实 LCode manifest、命令、技能及所选组件；重复创建拒绝覆盖，
   已有文件不变。越界/链接、重复条目、异源冲突、并发锁与 catalog 幂等有隔离测试。
3. 初始化技能后由实际 LCode adapter 发现并加载；描述、多行 frontmatter、引用缺失、
   不完整内容与评估格式能被诊断。预检不调用模型、不声称模型行为通过。
4. 干净资料根的真实构建 CLI 能使用两个创建器的脚本生成、校验、添加个人来源、安装、
   发现能力并更新；更新保留 disabled/options/data。包壳或 MCP 握手不冒充业务完成。
5. 全部分发路径包含必需资产，缺脚本拒绝 staging。执行相关回归、根/CLI typecheck、
   lint 与架构检查，分别记录已有警告或环境限制；安装版未更新不声称已热更新。

## 验证记录（2026-10-31）

- 根目录与 CLI workspace 的 typecheck、lint 均 exit 0；CLI lint 仍报告既有
  `background-compact-durable.integration.test.ts:212` optional chaining 和
  `core/src/tool/registry.ts:169` spread 警告；Turbo 仍有 workspace lockfile 警告。
- 实际构建当前 `lcode.cjs`，使用带空格的隔离资料根完成创建器发现、生成源码、宿主
  校验、注册个人 dev 来源、安装、命令/技能加载、stdio MCP 握手与空工具列表检查。
  更新到 `0.1.1` 后 disabled/options/data 均保留；新技能由真实 CLI 发现。
- 用 `node --import tsx --test --test-concurrency=4` 执行 20 个相关测试文件：
  104 passed、0 failed、0 skipped，包含两创建器的 8 项回归及 1 项端到端验证，
  Desktop/手机插件管理 UI、旧身份/来源隔离、SEA、共享 staging、Browser/Host 回归。
  技能结构校验通过；未执行独立模型行为评估，不声称触发效果已获模型评测证明。
- 架构检查 0 violations / 0 baseline / 0 new。涉及既有 lcode-cli、shared、desktop、
  server、ui 模块；安装状态仍由原 CLI owner 管理，作者脚本只拥有源码和 dev catalog。
  写入顺序与锁边界见上图。源文件、测试与文档净增 2305 行（不计生成产物）。
- 重建 OAuth worker 与第三方 inventory/notices，`readVerifiedNotices` 通过；新增复制
  组件保留原 MIT 声明与可核对的源字节摘要，没有伪造上游 Git revision 或 LICENSE。
- 本机 `C:/Users/Lemon/.lcode/cli/plugins/cache/lcode-plugins-official/` 下两个创建器
  均为 Lemon `0.1.0`、enabled true，旧创建器可清理目标为 0。未更新或重启已安装
  Desktop 二进制；当前运行的旧安装版需升级后才具备本次分发定义。
