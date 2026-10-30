# 协作工作集准备失败的日志与重试

后续设计：[工作树创建、环境准备决策与 AI 修复闭环](worktree-preparation-decisions-and-ai-recovery.md)。逐库创建、环境决策及 AI 修复闭环尚未实现；本文记录的日志与显式重试能力不等价于新方案已经交付。

## 问题与范围

协作工作集聊天卡只显示仓库和汇总错误，未读取 `projectExecutionSet.bindings` 中已有的准备日志；旧记录即使保存了 npm 输出，用户也无法从该卡展开查看。工作集 `retry` 未把显式重试意图传给 `prepareOwnedBinding`，导致依赖步骤失败后持续收到“需要显式重试”，不能继续原工作集。

修复限于日志查询与显式重试传递。不依据 React 项目类型猜测安装命令，不更换 `npm ci`、绕过锁文件校验或把安装失败标记为 ready。具体项目的 npm 失败原因仍以它的命令输出为准。

## 产品规则与所有者

- 聊天中的协作准备卡提供“准备日志”展开入口，按仓库显示实际 checkout 路径、有界准备输出和截断提示。尚无 binding 的计划项明确显示尚未创建；读取失败明确展示并可刷新，不冒充空日志或已就绪。
- 展开时经 UI hook 调用既有 `IProjectExecutionSetService.bindings`；工作集 revision 更新或用户点击刷新时重新查询。折叠时不读取；刷新只读，不重试安装。旧版失败记录无需重跑即可查看已有日志。
- WorktreeService 是 binding、命令结果和准备日志的唯一所有者；ProjectExecutionSetService 仅校验工作集 scope 并投影所属 binding。UI 只保留当前查询结果和展开状态，不复制为持久状态，也不按路径跨 Host 查找。
- 查询按 `workspaceIdentity?.trim() || workspacePath`、工作集 id、revision、当前 service 和查询轮次隔离。切换 scope、折叠或卸载后到达的旧响应不得显示；桌面 continuous 和手机 replayable 重连均重新读取同一 Host 事实。
- 用户“继续准备工作集”沿原 commandId / operationId 的 `retry` 通路传递 `retrySetup: true`。只继续原绑定的未完成步骤，已成功仓库不重装、不改变基线或创建新 checkout。普通 `prepare` 重放不隐式授权重跑失败命令。
- 所有必需仓库 ready 后才能附加会话并执行 firstInput；失败、取消、owner/lease 与 identity 边界保持原约束。无协议或数据迁移。

```mermaid
sequenceDiagram
  participant UI as 桌面/手机准备卡
  participant Set as Host ProjectExecutionSetService
  participant WT as Host WorktreeService
  UI->>Set: bindings(origin identity, executionSetId)，只读
  Set->>WT: getOwnedBinding(executionSetId, repositoryId)
  WT-->>UI: 经 Set 返回原 binding 与准备日志
  UI->>Set: 原 admission 或侧栏 retry(original operationId)
  Set->>WT: prepareOwnedBinding(retrySetup=true)，复用原 owner/base
  WT->>WT: 既有绑定锁和 checkout lease 内继续失败步骤
  WT-->>Set: 每仓库 ready 或 failed
  Set-->>UI: 持久工作集 revision；全部 ready 后允许会话附加
```

## 验收

1. 两个真实 Git 仓库，第一个准备成功、第二个命令失败：返回和日志保留错误，不能附加会话；重启后显式重试只执行失败仓库命令，绑定 id 和基线不变。
2. 普通 prepare 重放不重跑失败命令；错误 operationId / workspaceIdentity 不触发命令执行。
3. 浏览器中复现旧版汇总错误：展开可看到实际 npm 输出与 checkout；刷新只读；未创建仓库状态明确；读取异常后可恢复。
4. 1280px 深色中文与 390px 浅色英文可操作，长路径/输出不撑宽页面；键盘可展开，远程请求保留 identity；旧 scope 或已折叠的延迟响应不污染新查询。

## 验证记录（2026-10-29，Windows / Node 24.21.0）

- 两个真实 Git 仓库的安装失败回归在修复前复现：显式工作集重试仍得到 `Worktree setup needs explicit retry`。修复后，与工作集创建、归档、恢复和共享执行回归共 8/8 通过。
- 与已有工作树会话选择合并执行的浏览器回归 7/7 通过，含旧协作基线和预检错误场景；日志专项再次检查浅色主题的真实 DOM 状态和截图。测试使用真实组件/hook 与确定性 Host 替身，不代表真实手机或远端机器端到端安装成功。
- 首次浏览器加载受 Vite 编译耗时影响触发导航等待上限；测试将导航等待独立设置为 45 秒，并串行运行浏览器文件。没有修改产品超时或准备状态逻辑。新会话用例初次使用了错误英文选项名，核对实际 i18n 后修正。
- 根 `pnpm typecheck`、`pnpm lint` 及 `pnpm architecture:check --changed` 通过（violations / baseline / new 均为 0）；目标源码格式检查、diff 空白检查及相关功能图源路径/符号检查通过。工作集与 UI 模块含新增服务回归和契约净增 422 行，不含浏览器夹具及 spec。
- 远端基线 fetch 连接失败；本地 `--no-fetch` 检查通过。用户 Mac 上 React 项目的原始 npm 退出输出仍未提供，此修复不声称已经解决该项目的依赖冲突、网络或工具版本问题。
