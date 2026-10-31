# Lemon Browser Use

## 产品规则与范围

- 基于当前检出源码中的 Browser Use 实现维护 LCode 自己的浏览器操作插件；不从用户
  ZCode 安装目录、历史缓存或旧 CDN 取得发布资产。维护者为 Lemon，首版 `0.1.0`。
- canonical 身份为 `browser-use@lcode-plugins-official`，唯一兼容别名为
  `browser-use@zcode-plugins-official`。第三方同名插件不参与规范化或能力注入。
- package、plugin manifest、官方 definition、SEA 清单与商店信息保持同一版本/维护者。
  新设置、新引用和示例使用 canonical ID；旧引用、开关、options、suppression 继续可读，
  新键（包含 false）优先，User/Workspace 分别规范化后按现有优先级合并。
- 缓存物理命名空间统一为 `plugins/cache/lcode-plugins-official`；历史身份与插件 data 的
  兼容键保留，不迁移浏览器 profile、cookie、登录状态或 tab，不开启 ZCode 订阅。
  既有品牌迁移继续排除 ZCode 插件 inventory，发布物只从当前仓库重新 seed。
- 保持 Browser Use 默认启用；显式关闭或卸载优先，不因版本降到 `0.1.0` 恢复开关。
- 保留当前 IAB 与显式 CLI headless CDP 能力：发现 backend、打开/导航、DOM/locator、
  点击/输入、截图、录屏和页面验证。主会话、子代理及 workflow actor 继续复用同一链路。
- 维护者变化不抹去上游贡献、许可证或第三方声明。插件随包携带 NOTICE，明确基于
  现有 ZCode/LCode 代码维护；保留既有 package/manifest 的适用许可证和项目声明。

## 唯一所有者与接口

### Lemon 共用宿主（同轮扩展）

- `node-repl-host` 同步替代为 Lemon 的 `0.1.0`，canonical ID 为
  `node-repl-host@lcode-plugins-official`，精确兼容旧 `@zcode-plugins-official` 身份。
  package、manifest、definition、SEA 和 MCP server version 必须一致。
- 宿主仍不进入用户插件商店、不贡献 skill、不单独提供第二套浏览器或桌面运行时。
  Browser Use 与 Computer Use 任一启用时装配同一个 MCP server 与同一组执行器产物。
- 保留 fresh Worker、超时/内存预算、取消与关闭链、可信 request-context、generation，
  Browser 子代理/workflow scope 路由和 Computer Use 的主代理权限；不改已有 wire key。
- 构建保持原生依赖外部化（nut-js、Koffi），由现有 Agent 分发链提供；不能把各平台
  `.node` 文件内联进宿主 JS，也不从用户插件缓存补齐原生库。
- 只清理有匹配 seed/manifest 证据的旧 Z.ai 宿主发布缓存，保留显式安装记录和 Lemon 当前
  版本。宿主缺少任一 executor 文件时拒绝发布，不能找回 `0.6.x` 旧包替代。
- Browser Use 与共用宿主同时修复仓库根运行时的源码定位：使用本仓库中的明确 package
  候选，不能只在开发/生产 bundle 目录可用，更不能向用户缓存搜索实现。
- 验证包括实际构建的 MCP stdio 宿主驱动本地网页、fresh kernel/timeout/OOM 后恢复、
  CUA 凭据清洗与子代理拒绝；不触碰用户现有页面、登录态或正在运行的会话。

- CLI plugin adapter 拥有 inventory、启用解析、canonical ID 和清理边界；当前 bundled
  清单是版本权威，禁止根据 semver 最大值或文件搜索选回旧的 `0.5.x`。
- 插件只发布 SDK、docs 和 skills；`node-repl-host` 仍唯一提供 MCP 宿主。SDK 只从当前
  Host 注入的 runtime bridge 工作，skill 从 `LCODE_PLUGIN_ROOT` 加载当前 SDK。
  缺少 bridge、root 或 backend 时明确报错，不搜索旧 cache、外部浏览器或私有服务。
- BrowserSettings 的开关经现有 hook/service/store 写入 CLI；不新增 UI 状态所有者。
- ProtocolBrowserControlBroker 拥有 scope、请求与生命周期，BrowserService/Host 拥有
  backend/tab；保持 workspaceIdentity、remoteSessionId、owner/generation 与 stale run
  防护。Desktop continuous 与手机 replayable 仍按各自 attachment 语义路由。
- `0.5.x` 等由旧 Z.ai 发布、且具有匹配 seed marker 和 manifest 的 Browser Use 缓存
  是被替代的发布物，启动清理可移除；保留 Lemon 当前 seed、显式安装记录及第三方来源。
  新 Browser Use seed 不完整时不得回退旧包。

```mermaid
sequenceDiagram
  participant P as 当前仓库插件源码
  participant I as CLI plugin adapter
  participant M as node_repl host
  participant B as Browser broker / Host
  participant UI as 设置 / 会话
  P->>I: 发布并校验 Lemon 0.1.0 + NOTICE
  I->>I: 规范化身份/开关；在 lcode 命名空间校验新 seed 后清理有证据的旧缓存
  I->>M: 按启用态注入当前 SDK root 与 bridge
  I->>UI: 投影 Lemon 插件与技能
  UI->>M: 当前 skill 引导的浏览器调用
  M->>B: 既有 session/scope/generation 请求
  B-->>UI: 真实页面状态、截图或操作结果
```

## 验收

1. 干净目录 seed 出 Lemon `0.1.0`，NOTICE、SDK、全部 docs/skills 齐全；SEA 和 desktop
   staging 从同一源码发布；缺少必需资产时拒绝残缺发布，不借开发机 cache 补齐。
2. 新旧 ID 去重，false、options、scope 覆盖、卸载/恢复、默认启用与历史引用语义保持；
   第三方同名插件不会获得宿主浏览器能力。
3. UI 开关和建议提示使用新 ID；不修改布局、主题、Chrome 登录数据导入或平台边界。
4. 通过当前生成 SDK 的真实本地页面回归：导航、输入、点击、页面状态读取与截图；
   验证 Browser bridge 的子代理/workflow scope 路由和 Computer Use 权限不被扩大。
5. 清理仅覆盖可证明的旧 Browser seed，保留当前 Lemon 内容与显式安装；旧市场不联网，
   当前清单缺失时不自行选回旧 SDK。未替换已安装应用时明确报告新构建的生效边界。

验证执行根/CLI 的 typecheck、lint、架构检查及相关功能回归；已有失败分别记录。
