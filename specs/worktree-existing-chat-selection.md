# 从已有工作树创建新会话

## 产品规则

- 新会话的执行位置明确区分源目录、新建独立工作树和当前来源下已就绪的已有工作树。已有工作树选项只改变当前未提交草稿，复用 `existingBinding`，不改变项目默认策略或来源 checkout。
- 在未提交的新会话中，源目录分支选择器选择已被当前来源下受管工作树检出的分支时，读取 Host 的工作树列表核实分支、checkout 路径、原来源 identity 与 ready 状态；匹配后选择该工作树创建会话，不调用源目录 `git switch`。界面随后显示已选工作树及共享文件说明。
- 普通未占用分支仍沿既有 Git 切换流程；非草稿会话、来源不匹配、未接入外部工作树和执行集成员不自动转为单树会话，继续遵循原占用保护。用户可从工作树管理接入合法外部树或从工作集入口新建协作会话。
- 未提交的已有工作树选择可改回源目录或新树；切换模式必须清除旧 `existingBinding` / 标签，避免表面选择源目录但提交仍沿旧树。请求冻结后不能切换。
- 界面列表由 hook 读取，只有 WorktreeService 拥有绑定事实；草稿只保存原 bindingId 和可选 bindingOwnerTaskId。独立创建的中性 owner 不伪造 taskId。首次提交仍由 CLI/Host 核验原绑定、登记新会话 alias 并解析真正执行路径。
- 按 `workspaceIdentity?.trim() || workspacePath` 隔离，保留 remoteSessionId 路由；scope 变化、组件卸载或输入已冻结后到达的旧查询不能修改新草稿。无新协议、无数据库迁移。

```mermaid
sequenceDiagram
  participant UI as 新会话执行位置/分支选择
  participant Hook as UI hook 与未提交草稿
  participant WT as 目标 Host WorktreeService
  participant CLI as 原 CommandInbox
  UI->>Hook: 选择已有树或其已占用分支
  Hook->>WT: 读取当前来源的绑定（含 identity）
  WT-->>Hook: ready binding、分支、checkout
  Hook->>Hook: 保存 existingBinding 意图（不切换源目录分支）
  UI->>CLI: 首次输入，原 createSession(existingBinding)
  CLI->>WT: 核验绑定并登记当前会话 alias
  WT-->>CLI: 原工作树执行路径与 identity
```

## 验收

1. 源目录模式选择已有工作树分支后，草稿含正确 existingBinding；Git switch、工作树创建和安装均未执行，原源目录默认策略不变。
2. 执行位置可直接选择已有树，再切回源目录或新工作树；旧 binding 清除。冻结后禁止修改，侧栏“在此新建会话”保留原含义。
3. 占用分支不属于当前 scope 的可执行单树时，不冒充可复用 binding。独立中性 owner 与普通 session owner 均可选择。
4. 桌面/390px、中英文、长分支、远程 identity、延迟读取切换 scope；服务/CLI 回归验证新会话别名、真实 cwd、冷恢复及 lease 保护。

## 验证记录（2026-10-29）

- 浏览器覆盖源目录分支选择转为 existingBinding、零 Git switch/创建/设置写入、直接选择已有树、切回源目录/新树清除引用、首次发送冻结、中性 owner 不伪造 taskId、未接入外部树不自动认领、跨 identity 延迟查询不修改草稿。与协作日志/基线场景合计 7/7 通过；1280px/390px、中英文已验证，并查看实际选中状态截图。
- WorktreeService 与 CLI admission / alias / 冷恢复回归共 24/24 通过，包含共享既有目录、独立中性 owner、多层子会话、真实执行路径及远端 attachment identity 传递。实际 Mac 打包应用和真实远端设备未在本环境运行。
- 根类型检查、Lint、架构检查及目标格式检查通过。结果来自当前源码；已安装版本需要包含本轮改动的构建才能使用新入口。
