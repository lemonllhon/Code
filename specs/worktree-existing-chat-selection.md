# 从已有工作树创建新会话

## 产品规则

- 新会话的执行位置只提供“源目录”和“独立工作树”。源目录下从分支列表选择当前来源下已就绪的工作树分支，沿既有 `existingBinding` 复用；不增加“已有工作树”选项，不显示共享文件提示，不增加说明行。
- 在未提交的新会话中，源目录分支选择器选择已被当前来源下受管工作树检出的分支时，读取 Host 的工作树列表核实分支、checkout 路径、原来源 identity 与 ready 状态；匹配后选择该工作树创建会话，不调用源目录 `git switch`。界面保持“源目录 + 所选分支”，分支列表仍可操作；当前分支勾选来自草稿执行意图，源 checkout 的 Git 事实不被覆盖。
- 普通未占用分支仍沿既有 Git 切换流程；非草稿会话、来源不匹配、未接入外部工作树和执行集成员不自动转为单树会话，继续遵循原占用保护。用户可从工作树管理接入合法外部树或从工作集入口新建协作会话。
- 未提交的工作树复用可通过分支列表改回源 checkout 分支，或选择新建独立工作树；成功切回源 checkout 或切换为新树后清除旧 `existingBinding` / 标签。源目录复用时保留原 binding，不能仅因界面标签为“源目录”而清除。请求冻结后禁止修改执行位置和分支。
- 界面列表由 hook 读取，只有 WorktreeService 拥有绑定事实；草稿只保存原 bindingId 和可选 bindingOwnerTaskId。独立创建的中性 owner 不伪造 taskId。首次提交仍由 CLI/Host 核验原绑定、登记新会话 alias 并解析真正执行路径。
- 按 `workspaceIdentity?.trim() || workspacePath` 隔离，保留 remoteSessionId 路由；scope 变化、组件卸载或输入已冻结后到达的旧查询不能修改新草稿。无新协议、无数据库迁移。

```mermaid
sequenceDiagram
  participant UI as 新会话执行位置/分支选择
  participant Hook as UI hook 与未提交草稿
  participant WT as 目标 Host WorktreeService
  participant CLI as 原 CommandInbox
  UI->>Hook: 源目录下选择已占用的工作树分支
  Hook->>WT: 读取当前来源的绑定（含 identity）
  WT-->>Hook: ready binding、分支、checkout
  Hook->>Hook: 保存 existingBinding 意图（不切换源目录分支）
  UI->>CLI: 首次输入，原 createSession(existingBinding)
  CLI->>WT: 核验绑定并登记当前会话 alias
  WT-->>CLI: 原工作树执行路径与 identity
```

## 验收

1. 源目录模式选择已有工作树分支后，草稿含正确 existingBinding；Git switch、工作树创建和安装均未执行，原源目录默认策略不变。
2. 模式菜单只有源目录与独立工作树，不含工作树列表；复用后仍显示源目录和真实分支，不显示共享提示或增加说明行。通过分支列表返回源 checkout、切换新树、冻结和侧栏复用均沿既有 admission。
3. 占用分支不属于当前 scope 的可执行单树时，不冒充可复用 binding。独立中性 owner 与普通 session owner 均可选择。
4. 桌面/390px、中英文、长分支、远程 identity、延迟读取切换 scope；服务/CLI 回归验证新会话别名、真实 cwd、冷恢复及 lease 保护。

## 两选项与无提示布局验证（2026-10-29，v3.22.4 基线）

- 从源目录分支列表复用工作树后仍显示“源目录 + 分支”，两种语言/1280px 与 390px 均保持一行；模式菜单只有两个选项，无“已有工作树”、共享说明或额外说明行。已查看实际桌面/手机宽度截图。
- 浏览器现有树专项与协作基线场景 5/5 通过，覆盖真实 branch 勾选、零创建/安装、失败切换保留 binding、成功回到来源分支清除 binding、独立中性 owner、请求冻结及跨 identity 迟到结果。原共享分支/基线搜索与键盘场景单项通过（套件其余 42 场景按过滤跳过，不计作全套通过）。
- 根 `pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed` 均通过，架构 violations / baseline / new 为 0；目标格式和 diff 检查通过。UI 生产源码净减少 36 行。日志和协作后端未改动；未运行已打包 macOS 应用或真实手机远控。
- 新交互断言在改动前复现模式菜单多出第三选项；初次重跑核对并修正英文现有文案 `Source folders`，没有改动产品超时或准备成功规则。

## 此前三选项版本的验证记录（2026-10-29）

以下为此前三选项版本的历史验证记录；本轮两选项展示与无提示布局的结果另行记录。

- 浏览器覆盖源目录分支选择转为 existingBinding、零 Git switch/创建/设置写入、直接选择已有树、切回源目录/新树清除引用、首次发送冻结、中性 owner 不伪造 taskId、未接入外部树不自动认领、跨 identity 延迟查询不修改草稿。与协作日志/基线场景合计 7/7 通过；1280px/390px、中英文已验证，并查看实际选中状态截图。
- WorktreeService 与 CLI admission / alias / 冷恢复回归共 24/24 通过，包含共享既有目录、独立中性 owner、多层子会话、真实执行路径及远端 attachment identity 传递。实际 Mac 打包应用和真实远端设备未在本环境运行。
- 根类型检查、Lint、架构检查及目标格式检查通过。结果来自当前源码；已安装版本需要包含本轮改动的构建才能使用新入口。
