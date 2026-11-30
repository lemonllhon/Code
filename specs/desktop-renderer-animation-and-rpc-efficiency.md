# 桌面端 Renderer 动画合成与高频 RPC 收敛优化

日期：2026-11-30。

## 1. 背景与已确认根因

对 `D:\LCode\LCode.exe` 连续两次运行实例（含壁纸与启动动画均关闭状态）及隔离 CDP A/B 实测，确认以下资源异常的直接原因：

1. **主线程 360 Hz 样式重算与 16 MB/s Renderer→GPU 跨进程传输（最大 CPU/GPU 瓶颈）**：
   - 在完全空闲、无视频/无壁纸、仅 638 个 DOM 节点的页面上，4 秒内 `RecalcStyleCount` 达 **1,467 次**（约 360 Hz，与高刷显示器同步），Renderer 占 **82.1%** 单核、GPU 进程占 **65.4%** 单核、Renderer→GPU Mojo IPC 持续 **16.1 MB/s**；
   - A/B 实测拆分：
     - 仅停用 `.composer-model-spark` 后，Renderer CPU 由 82.1% 降至 37.4%，Mojo IPC 由 16.1 MB/s 降至 4.8 MB/s；根因是 `@keyframes composer-spark-rise` 在 `transform` 内引用 CSS 变量 `var(--composer-spark-drift)`，导致 Chromium 无法将 24 颗火花动画提升到合成器线程，每帧退化为主线程样式重算与重绘，且 `.composer-model-sparks` 在空闲态仍常驻 `filter: brightness(...)`；
     - 进一步停用 `.lcode-brand-avatar-halo::before` 后，`RecalcStyleCount` 由 1,440 归零至 **0**，Renderer CPU 降至 **0.0%**、GPU CPU 降至 **0.0%**、Mojo IPC 降至 **40 KB/s**；根因是 `.lcode-brand-avatar-halo` 在 32×32 容器上叠加 `mask-composite: exclude` 与未声明合成层的 `::before` 旋转，同样在每帧触发 360 Hz 主线程重算与重绘；
     - 此外，设置页打开时 [RootWorkspaceContent.tsx](../packages/ui/src/root/RootWorkspaceContent.tsx) 以 `opacity-0` 隐藏工作区，不暂停后台 CSS 动画，导致设置页期间仍持续消耗主线程与 GPU。
2. **侧栏项目执行集与工作树 RPC/订阅风暴**：
   - 50 分钟运行日志记录 `projectExecutionSet.capabilities` **654 次**（2 ms 内突发 9 次相同调用）、`projectExecutionSet.list` **330 次**、`worktree.list` **213 次**，同一 Local Host 上按项目重复建立多条 `projectExecutionSet.onDidChange` 订阅；
   - 根因在 [useSidebarExecutionSets.ts](../packages/ui/src/hooks/useSidebarExecutionSets.ts)（`refresh` 与订阅 `useEffect` 按项目逐个重复调用 `service.capabilities()` 并按项目重复注册 `onDidChange`，缺少按 `service` 实例共享与稳定作用域签名）和 [useSidebarWorktrees.ts](../packages/ui/src/hooks/useSidebarWorktrees.ts)（依赖未按作用域值稳定化，父组件 `tabs` 数组引用变动即整组重拉 `worktree.list`）。
3. **TTFT 时钟校准逐帧重试风暴**：
   - 9 分钟运行日志记录 `lcode-agent.queryConversationCommandsV4` **537 次**；
   - 根因在 [agentConversationTransport.ts](../packages/ui/src/v4/agentConversationTransport.ts)：每收到一条对话内容帧都调用 `calibrate()`，当 CLI 未就绪或返回无有效 `clock`（或 RTT 超过校准阈值）时，`LocalTtftObserver.calibrate()` 不写入样本，`needsCalibration()` 持续为 `true`，导致后续每一帧重复发起 RPC，缺少失败/空结果的退避冷却。
4. **任务列表活动时间戳高频失效**：
   - 9 分钟运行日志记录 `window-controller.listTaskList` **667 次**（含 230 ms 内突发 14 次及活跃期每秒 1 次）；
   - 根因在 [windowControllerTaskListRegistry.ts](../packages/ui/src/v4/windowControllerTaskListRegistry.ts)：任意 `task.upserted` 增量（包括仅推进 `activity.lastActivityAt` / `meta.updatedAt` 的心跳帧）都会立刻删除对应 `queryCache` 并触发 `useGlobalTaskList` 重新发起完整 RPC。

## 2. 产品规则与保留契约

1. **视觉与交互零降级**：
   - 严格保留 [composer-model-emphasis.md](composer-model-emphasis.md) 和 [desktop-idle-resource-optimization.md](desktop-idle-resource-optimization.md) 约定的 24 颗火花持续播放、独立左右漂移、档位速度/尺寸/底光单调增强、7 主题（含 5 种浅色对比度与色度约束）、`beforeinput`/`paste` 750ms 瞬态激发、`prefers-reduced-motion` 及 `forced-colors` 行为；保持 `animationName === "composer-spark-rise"`。
   - 严格保留侧栏底部未登录品牌徽标的透明容器与 1.5px 顺时针流动光环（`data-lcode-brand-avatar-halo="true"`、`lcode-brand-avatar-halo`、`prefers-reduced-motion` 静态光环）。
   - 打开设置页暂停被遮挡工作区（`data-root-workspace-surface="inert"`）内的 CSS 动画，不卸载工作区 DOM、不丢失草稿与滚动位置。
2. **数据一致性与远端/手机语义不变**：
   - 不新增业务状态 owner、不新增第二条写入路径、不改变协议 schema 与 `workspaceIdentity?.trim() || workspacePath` 隔离键。
   - `desktop-continuous` 实时流与 `web-remote-replayable` 恢复/补放/快照替换语义保持不变。
   - `useSidebarExecutionSets` 能力协商失败不缓存失败结果（允许 Host 重连后恢复）；不同 `projectExecutionSetService` 实例（本地与各远端 Host）严格隔离能力缓存与事件订阅。
   - `windowControllerTaskListRegistry` 仅对**纯 `activity.lastActivityAt` 心跳增量**（`membership`、`sourceAvailability`、`liveStatus`、`meta`（含 `updatedAt`/`status`/`title`）、除 `lastActivityAt` 外的 `activity` 字段及 `searchSnippets` 均无变化）仅更新内存 `taskRows` 而不驱逐 `queryCache` 或触发通知；任何 `updatedAt`/状态/阶段/成员/标题/待确认交互/工作流活动变更或新增/删除任务仍立即零延迟失效并通知。
   - `agentConversationTransport` 时钟校准在失败或未返回有效时钟样本时进入有界冷却（默认 `10_000 ms`），不阻断首次校准，也不改变成功校准后的 `LOCAL_TTFT_CLOCK_TTL_MS` 规则。
3. **非目标范围**：
   - 不取消本地 workspace 预热或修改 `auxiliary-agent-idle-lifecycle.md` 中的 lane 隔离与空闲回收规则。

## 3. 所有者、边界与事件顺序

所有改动均位于现有 `ui` 模块，不跨越模块边界、不新增协议命令或持久化字段：

| 优化项               | 唯一所有者                                             | 变化边界                                                                                 |
| -------------------- | ------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| 火花合成器加速       | `ComposerModelSparks` + `composerModelEmphasis.css`    | 静态 keyframe + `rotate` 倾斜轨迹 + 激发态 `data-boosting` 控制 `filter`                 |
| 品牌光环合成器加速   | `styles.css` (`.lcode-brand-avatar-halo`)              | 单层径向 `mask-image` + `contain: strict` + `::before` `will-change: transform`          |
| 后台工作区动画暂停   | `styles.css` (`[data-root-workspace-surface="inert"]`) | 仅控制 `animation-play-state: paused`                                                    |
| 执行集能力与订阅去重 | `useSidebarExecutionSets`                              | 按 `service` 实例单飞缓存 `capabilities()` 并共享单条 `onDidChange` 订阅；稳定作用域签名 |
| 工作树列表防抖重查   | `useSidebarWorktrees`                                  | 按作用域值 + `worktreeService` 引用稳定化自动刷新依赖                                    |
| TTFT 校准冷却        | `createAgentConversationTransport`                     | 局部 `calibrationCooldownUntil` 限制空/失败校准重试频次                                  |
| 任务列表纯心跳节流   | `getWindowControllerTaskListRegistry`                  | 区分实质变更与纯时间戳心跳，保持 snapshot/gap recovery 与 LRU 预算不变                   |

```mermaid
sequenceDiagram
  participant S as Host / Controller Stream
  participant R as TaskListRegistry / Transport
  participant U as UI Hooks & CSS Compositor

  S-->>R: tasks-index delta (纯 lastActivityAt 心跳)
  R->>R: 比较前后 TaskRow 实质字段
  alt 存在状态/成员/阶段/标题变更
    R->>U: 立即失效受影响 queryCache + notifyOnce
  else 仅时间戳推进
    R->>R: sortBy!=updated 跳过；sortBy=updated 合并至 2.5s 尾沿
  end

  S-->>R: conversation content frame
  R->>R: needsCalibration && now >= cooldownUntil?
  alt 校准成功
    R->>R: observer.calibrate (60s TTL)
  else 无时钟 / 失败
    R->>R: 设置 10s 本地冷却，避免逐帧重发 RPC
  end

  U->>U: Sparks & BrandHalo 走 GPU 合成器线程 (0 RecalcStyle)
  U->>U: Settings 打开时 [data-root-workspace-surface="inert"] 暂停动画
```

## 4. 验收场景

1. **动画与合成器回归**：
   - `ComposerModelSparks` 与 `lcode-brand-avatar-halo` CSS 规则单测验证：无 `var()` 混入 `@keyframes composer-spark-rise`、开启合成层提示与 `contain: strict`、`.lcode-brand-avatar-halo` 不再使用 `mask-composite: exclude`、隐藏工作区具备 `animation-play-state: paused`。
   - 保留 `WorkspaceSidebarFooter.test.tsx` 与 `composer-model-emphasis.test.mjs` 全部断言。
2. **RPC 收敛单测**：
   - `useSidebarExecutionSets`：5 个同 Host 项目挂载时仅调用 1 次 `capabilities()`、建立 1 条 `onDidChange` 订阅；父组件传入新数组引用但内容不变时不重复触发 `list` / `capabilities` / 重订阅；`capabilities()` 失败后下次刷新可恢复重试；不同 Host `service` 保持隔离。
   - `useSidebarWorktrees`：相同项目集合传入新数组引用时不重复触发 `worktree.list`；作用域变更、service 变化或 `revisions` 递增时正常刷新。
   - `agentConversationTransport`：连续内容帧到达且 `queryConversationCommandsV4({ clock: true })` 返回空时钟或失败时，冷却窗口内只发 1 次 RPC；冷却结束后可重试；成功校准后按原 TTL 生效。
   - `windowControllerTaskListRegistry`：纯 `lastActivityAt`/`updatedAt` 变更不失效 `sortBy: "created"` 查询，`sortBy: "updated"` 查询在节流窗口内合并为一次失效；状态/阶段/标题/成员变更仍立即失效；snapshot 与 gap recovery 回归继续通过。
3. **全局质量门禁**：
   - `pnpm typecheck`、`pnpm lint`、`pnpm fmt:check`、`pnpm architecture:check --changed`、`pnpm verify:pre-push` 全部通过，报告真实结果。
