# 上游吸收轮次记录：2026-12-13 / DeepSeek Harness 代码研发增强波次

## 任务与基线

- 用户范围：实施已批准的代码研发向 9 个切片（方向一 `Slice 1.1 ~ 1.5`：P0 运行时修复、静态门禁棘轮与 8 项仓库级核心开发技能；方向二 `Slice 2.1 ~ 2.4`：子代理 `fork_context` 父前缀 KV-Cache 复用、多模态历史图片卸载与切小模型预压缩、`Present` 交付物工具与 Git 临时索引轮次变更统计、多文件原子补丁 `ApplyPatch`）。Office 排版/渲染引擎与 CUA 人机协作安全规范明确暂缓搁置；本轮不涉及付费线上账号调用或发布推送。
- zcode-full：分支 `L-GO`（相对 `origin/main` ahead 1 / behind 0），起始 HEAD `10b7d2ee`，`check-workspace-freshness` 通过，起始工作区干净；固定工具版本 Node `24.21.0`、pnpm `10.34.6`。

| 上游             | 上次审阅点   | 当前采用点               | 拉取前 HEAD  | 本轮目标 revision | fetch/快进结果       | 实际审阅区间               |
| ---------------- | ------------ | ------------------------ | ------------ | ----------------- | -------------------- | -------------------------- |
| deepseek-harness | `741a7ae1a5` | 设计语义适配，不直接引包 | `741a7ae1a5` | `741a7ae1a5`      | 复用本地已对齐快照   | 全仓能力对照至 `741a7ae1a5` |
| Magpie / plugins | 不在本轮范围 | 保持既有 pin 不变        | 不在本轮范围 | 不在本轮范围      | 不在本轮范围（跳过） | 不在本轮范围               |

## 完整审阅与候选处置

| 候选 | 来源文件 | 上游行为与本仓库差异 | 收益 | 优先级 | 采用方式/最终处置 | 实现或暂缓依据 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `TaskOutput` 增量字节游标与 Steer 提前唤醒 | `packages/jobs/jobs-local/src/ring.ts`、`packages/jobs/tool-jobs` | 上游按单调 UTF-8 字节游标增量消费并支持用户 Steer 提前结束等待；LCode 运行中 Bash 固定读 `0..30_000` 头部，超 30KB 后冻结 | 消除长构建/测试日志轮询盲区与重复传输 | P0 | 原生适配（`Slice 1.1`） | 归属 `RuntimeTaskRegistry` + `TaskOutput` |
| `lcode-execd` VFS Grep 行内命中窗口裁剪 + V8 大切片解绑 | `packages/fs/tool-fs-search/src/search-core.ts`、`docs/defensive-patterns/conversation-and-session.md` | LCode TS 层已做围绕命中点裁剪，但 Rust `vfs_ops.rs` 先跨 IPC 发送完整数 MB 行；大输出切片存在 V8 父串驻留风险 | 消除压缩代码跨 IPC/远端 RPC 序列化尖峰与长会话内存驻留 | P0 | 原生适配（`Slice 1.2`） | 前移至 `vfs_ops.rs` 并保持旧 daemon 兼容 |
| `repeat-tool-reminder` 死循环提醒器 | `packages/guard/repeat-tool-reminder/src/index.ts` | 上游统计连续同参调用（含失败/被拒），`[3, 5, 8]` 注入提醒且将 `todo_write` 设为透明；LCode 缺少通用同参循环检测 | 打破模型路径错误或权限拒绝后的同参死循环 | P0 | 原生适配（`Slice 1.3`） | 归属 `ToolExecutorImpl` 实例级状态 |
| `oxlint` 核心规则与 AST 指纹单调递减基线门禁 | `.oxlintrc.json`、`scripts/baseline-inventory.ts`、`scripts/verify-*.ts` | LCode `.oxlintrc.json` 仅开启 `max-lines: 400`；上游通过去注释 AST Token SHA-256 指纹单向收敛空 `catch`、UI 硬编码文案、高开销 CSS 选择器与 `as unknown` | 零新增依赖建立只减不增的静态防回归护栏 | P0 | 原生适配（`Slice 1.4`） | 接入 `pnpm verify:pre-push` |
| 8 项仓库级核心开发技能 | `.agents/skills/*` | 上游沉淀了防抖测试、跨边界错误处理、工具 Token 预算、性能 Measurement Card、代码审查、触屏响应式、会话投影与公开内容核查规范 | 提升后续多代理与人工研发质量 | P1 | 原生适配（`Slice 1.5`） | 落地 `.agents/skills/` |
| CUA 人机协作安全规范 | `packages/experimental/cua/assets/computer-use.md` | 上游在 CUA 技能中内置最小化暂停、剪贴板/撤销栈保护与屏幕文本防提示注入规范 | 桌面协作防冲突与安全边界 | 暂缓 | 暂缓搁置 | 用户明确暂不纳入本次执行方案，留待后续 CUA 专项推进 |
| 子代理 `fork_context` 父前缀 KV-Cache 复用 | `packages/subagent/subagent-fork-in-process/src/index.ts` | 上游精确继承父已完成轮次消息前缀与同序工具 Schema；LCode `SubagentContextBuilder` 每次重建独立提示词，父历史缓存命中为 0 | 长会话派生子代理首轮 ~100% 命中父 KV-Cache，执行层保持只读/`writable_paths` 硬隔离 | P1 | 原生适配（`Slice 2.1`） | 归属 `Agent` 工具与 `ChildRuntimeKernel` |
| 多模态历史图片滑窗卸载与切小模型预压缩 | `packages/compaction/compaction-image-offload`、`compaction-basic` | LCode `microcompact.ts` 跳过所有含媒体工具结果，长视觉会话易爆窗；切小窗口模型缺少用旧大模型预摘要保护 | 保持长 Browser/CUA/PDF 会话稳定运行，UI 历史缩略图零损 | P1 | 原生适配（`Slice 2.2`） | 归属 `core/src/compact/` |
| `Present` 交付物工具与 Git 临时索引轮次变更统计 | `packages/deliverables/tool-present`、`workspace-changes` | LCode 预览卡靠正文正则且 `.md/.html` 受 `changedFilePaths` 门控；`Bash` 脚本产物不在 `builtin_file_tool` 检查点内 | 确定性产出交付卡片，零污染 `.git/index` 捕获 `Bash` 轮次文件变更且不破坏文件回退边界 | P1 | 原生适配（`Slice 2.3`） | 归属 `Present` 工具与协议轮次摘要 |
| 多文件原子补丁工具 `ApplyPatch` | `packages/fs/fs-patch`、`packages/fs/tool-fs/src/patch` | LCode `handlers/index.ts` 中 `applyPatchToolEntry` 仍注释未启用；缺少单次跨文件新增/修改/移动/删除及回退检查点 | 单次原子完成跨文件重命名/删除修改并支持一键文件回滚 | P1 | 原生适配（`Slice 2.4`） | 归属 `ApplyPatch` 工具与 `PROJECT_NATIVE_TOOLS` |
| Office 排版技能与渲染/转换/公式重算引擎 | `packages/document/office-kit`、`tool-document`、`skill-office` | 上游捆绑 `@deepseek-ai/libreoffice-kit` 原生库供 AI 渲染自检 PPT/Word 与重算 Excel 公式 | 办公文档自动排版自检 | 暂缓 | 暂缓搁置 | 用户明确当前聚焦代码研发，暂不引入 PPT/Excel 渲染引擎 |

## 实施边界与行为 spec

| 实施项 | 领域 spec | 原 owner / 接口 | 状态/事件/身份隔离 | 兼容与回退边界 |
| :--- | :--- | :--- | :--- | :--- |
| `Slice 1.1` `TaskOutput` 增量游标 | [background-bash-lifecycle.md](background-bash-lifecycle.md) | `RuntimeTaskRegistry` + `TaskOutput` | 按 `(sessionId, taskId, lifecycleId)` 隔离模型消费游标；UI 非消费读取不变 | `retrieval_status` 保持原三值枚举兼容协议；显式 `cursor: 0` 可重读头部 |
| `Slice 1.2` VFS Grep 裁剪与大切片解绑 | [native-execution-daemon.md](native-execution-daemon.md) | `execd-builtins/vfs_ops.rs` + `vfs-native-search.ts` | `line_truncated` 标记防二次偏移；`workspaceIdentity` 路由不变 | 旧远端 daemon 缺省 `line_truncated=false` 自动走 TS 裁剪 |
| `Slice 1.3` 重复调用提醒器 | [tool-failure-recovery.md](tool-failure-recovery.md) | `ToolExecutorImpl` | 实例级隔离（主会话/子代理独立），新用户轮次重置 | 仅附加模型侧 `<system-reminder>`，不阻断工具、不改 UI 卡片 |
| `Slice 1.4` 静态规则与 AST 棘轮门禁 | 本记录第 4 节 | `.oxlintrc.json` + `scripts/verify/*` | 剥离注释空白的 SHA-256 指纹基线，只许 `--prune` 缩小 | 零新增运行时/开发包依赖，不影响构建产物 |
| `Slice 1.5` 8 项核心工程开发技能 | `.agents/skills/*` | 仓库级技能目录与 `agents/openai.yaml` | 按 `openai.yaml` 与 frontmatter 规范加载 | 纯研发指导技能增强，不改动 `lcode-cua-plugin` 或工具协议 |
| `Slice 2.1` 子代理 `fork_context` | [concurrent-subagent-architecture.md](concurrent-subagent-architecture.md) | `Agent` 工具 + `ChildRuntimeKernel` | 锁定父闭合轮次前缀与同序工具 Schema；`ToolExecutor` 层强制只读/`writable_paths` | 首轮无历史时自动退回 `SubagentContextBuilder` |
| `Slice 2.2` 历史图片卸载与切模型预压缩 | [adaptive-session-working-context.md](adaptive-session-working-context.md) | `core/src/compact/` | 仅替换模型请求投影副本，保留 `SessionStore` 原记录供双端缩略图展示 | 旧模型不可用时回退本地裁剪 + 目标模型摘要 |
| `Slice 2.3` `Present` 与 Git 临时索引轮次统计 | [turn-deliverables-and-git-changes.md](turn-deliverables-and-git-changes.md) | `Present` 工具 + `assistantPreviewCards.ts` | 私有 `GIT_INDEX_FILE` + `GIT_OBJECT_DIRECTORY`；标记 `git_turn_diff` | 严格隔离 `builtin_file_tool`，不污染文件回滚账本；保留正文正则卡片兼容 |
| `Slice 2.4` 多文件 `ApplyPatch` | [edit-recovery-system.md](edit-recovery-system.md) | `ApplyPatch` 工具 + `PROJECT_NATIVE_TOOLS` | 全补丁内存预演通过才落盘；写入 `builtin_file_tool` 检查点并穿透失效 VFS/LSP | 任一文件未 `Read` 或 Hunk 失配时整批零写入 |

## 提交与验证收口记录

| 切片 | Commit | 核心验证与门禁证据 |
| :--- | :--- | :--- |
| `Slice 1.1` | `ecdcdd6e` | `task-output*.test.ts` + `execd-result-delivery.test.ts`（12/12 通过），UTF-8 跨块安全与 Steer 提前唤醒通过 |
| `Slice 1.2` | `a37c2ef8` | `crates/lcode-execd` `cargo test`（16/16 通过）+ `unpin-string` `--expose_gc` `WeakRef` 回收与 `search-bounds`（13/13 通过） |
| `Slice 1.3` | `e7084401` | `core/src/tool/executor/*.test.ts`（132/132 通过），`[3, 5, 8]` 提醒升级与 `TodoWrite` 透明防绕过通过 |
| `Slice 1.4` | `5115b847` | `.oxlintrc.json` 14 项正确性规则 + 4 项 AST/CSS SHA-256 指纹单调递减门禁（`static-gates.test.mjs` 通过并接入 `verify:pre-push`） |
| `Slice 1.5` | `67897547` | 8 项 `.agents/skills/*`（`SKILL.md` + `agents/openai.yaml`）目录与元数据门禁通过 |
| `Slice 2.1` | `f6b8e343` | `fork-context-kv-cache.test.ts` 等 6 套子代理回归（22/22 通过），并发子代理 `[tools + system + Turn 1..N]` 字节级一致且写范围硬阻断 |
| `Slice 2.2` | `52062c41` | `media-offload-and-model-switch-compact.test.ts` + `wallet-media-recovery.test.ts` + 压缩全套件（40/40 通过） |
| `Slice 2.3` | `49ce2826` | `present.test.ts` + `git-turn-shadow-diff.test.ts` + `present-and-git-turn-diff.test.ts` + UI 预览卡片测试（28/28 通过），真实 `.git/index` 零字节改动 |
| `Slice 2.4` | 本轮末次提交 | `apply-patch.test.ts` + `project-routing.test.ts` + 编辑/子代理/文件回退全套件（81/81 通过），全补丁原子预演与一键多文件回滚通过 |

## 延续到下一轮

| 未吸收候选 | 原因/依赖 | 下次重审或落地条件 | 优先级变化 |
| :--- | :--- | :--- | :--- |
| Office 排版技能与渲染/转换/公式重算工具组（`office-kit` / `tool-document` / `skill-office`） | 当前产品方向聚焦代码研发，前端已有纯 JS Office 预览，不急需 AI 排版自检引擎 | 出现高频 PPT/Word/Excel 自动生成交付需求时，按可选扩展包重审 | 保持暂缓 |
| CUA 人机协作安全规范（`packages/experimental/cua/assets/computer-use.md`） | 用户明确暂不纳入本次代码研发向执行方案 | 后续推进 CUA 专项（如防冲突/虚拟指针/`app-cast`）时一并评估落地 | 保持暂缓 |
