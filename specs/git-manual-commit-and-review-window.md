# 普通手动提交与任务完成审核窗口

## 规则与边界

- 普通手动提交按当前所选整文件提交，不强制冻结内容审核，不设文件数量上限。冻结审核不能覆盖二进制/超大文本或已过期时，用户可明确选择“改普通手动提交”；保留消息和所选范围，重新读取 Git 状态后解除冻结审核限制。已成功提交、发布计划/结果及正在执行的操作不能被此切换重试或覆盖。
- 2026-10-26 复现：仓库 10,789 条索引输出 1,195,053 bytes，超过普通命令 524,288 bytes；实际 commit 前的全索引比较被错误标为 `git commit output exceeded limit`。索引校验改为流式摘要，仍比较路径、stage、OID 和索引标志，不删除 Hook/并发写入检测。命令失败应标注真实子命令。
- 普通 commit 的日志仅有界保留并继续排空，不因日志量终止 Git。提交 OID 和唯一 reflog action 仍为成功依据；非零退出、超时、截断日志等须区分已提交警告与未提交失败，不能重复提交。
- “任务完成后的提交审核”选择“生成并打开审核”：Desktop 宽屏直接打开现有 Git 工具独立窗口，选中提交审核；不自动展开右侧栏。相同会话复用窗口，保留当前输入、文件选择和冻结审核。独立窗口不能复制审核控制器或重新创建会话。
- 输入框旁“生成提交草稿并打开审核”按钮（`composer` 来源）在 Desktop 宽屏也直接打开同一独立窗口；“仅生成草稿”和“生成并打开审核”两种设置下，用户主动点击均遵循此规则。窗口先显示生成中状态，再由原控制器填入结果；一次点击只生成一次，不能先展开主侧栏。此前仅匹配 `automatic` 来源，遗漏了这个按钮入口。
- Web、手机或平台不提供工具窗口时，复用现有侧栏/抽屉。仅生成草稿模式的自动行为、关闭模式及普通 Git 工具栏手动打开保持既有行为。关闭、回停靠及跨项目/会话身份隔离沿用已有工具窗口协议。
- Git 操作和审核均不拥有 CLI 会话 phase。会话转圈需单独核实，不从未提交、审核 pending 或 Git 脏状态推导会话运行态。

## 所有者与事件顺序

```text
CLI 完成事实 -> SessionPane 生成一次草稿
或用户点击输入框旁按钮 -> SessionPane 冻结一次 composer 请求
            -> GitActionMenu 接受当前 scope 草稿（消息、提交操作唯一 owner）
            -> commitReviewNavigationStore：按 workspace identity + session 的窗口呈现意图
            -> useAppPanels 建立/激活原 Git tab，不展开侧栏
            -> SidePaneTabSurface 注册 DOM
            -> useSidePaneToolWindows 消费一次意图，将原 DOM 移入平台工具窗口
            -> 用户确认 -> IGitService -> Repo 临时 index -> Git commit
                                      -> OID/reflog 成功事实 -> 校验 index -> 同步所选路径
```

导航 intent 是窗口内 UI 状态，不进入 Host snapshot/replay。Desktop continuous 与手机 replayable 的任务事实及 owner/lease 均不变；晚到请求不得跨 scope 打开窗口。窗口创建失败保留原控制器并展示可用的原审核界面。

## 验收

1. 大仓库索引超过 512 KB，所选手动提交成功；其它已暂存文件不被带入或清除。
2. Hook 输出超过日志限额仍执行完；成功 OID 不丢失，Hook 修改 index 仍提示重新确认。
3. 冻结审核因内容限制失败及范围过期时，明确切为普通手动提交可以提交；不伪造冻结审核成功。
4. Desktop 自动审核打开独立窗口且主侧栏保持折叠；重复草稿不重复开窗，不覆盖人工输入。关闭和回停靠复用既有行为。
5. Web/手机自动审核保持原侧栏/抽屉，draft/off 不弹窗；远程身份、会话及旧 token 隔离。
6. Desktop 实际点击输入框旁按钮，在 draft、draft-and-review 两种模式下均打开独立窗口；生成中的按钮禁用、单次生成，结果留在该窗口且主侧栏持续折叠。Web/手机仍使用原侧栏/抽屉。

## 验证记录

- `node --import tsx --test packages/services/src/git/providers/gitCommandProvider.test.ts packages/services/src/git/gitPublishState.integration.test.ts packages/ui/src/store/commitReviewPane.test.ts`：26/26 通过，包括 6,000 条长路径索引、其它文件暂存内容保护、超量 Hook 日志和既有 Hook 并发校验。
- `node --import tsx --test packages/services/src/git/gitCommitMessageScale.integration.test.ts packages/services/src/git/gitPublishSafety.integration.test.ts packages/services/src/git/providers/gitCommandProvider.test.ts packages/ui/src/store/commitReviewPane.test.ts packages/ui/src/store/commitReviewNavigationStore.test.ts`：30/30 通过，包括 107 个文件、二进制与 1.65 MB 文本的普通提交，以及无 summary 的已提交事实恢复。
- `node --test packages/web/test/git-review-editing.test.mjs`：15/15 通过；使用真实浏览器独立窗口和注入的平台契约，覆盖自动开窗与实际点击输入框按钮（draft、draft-and-review 两种设置），验证主侧栏折叠、生成期间禁用与单次请求、消息编辑、重复草稿、窗口内确认提交和原有手机编辑行为。
- `LCODE_GIT_REVIEW_TEST_CASES=core node --test packages/web/test/git-commit-dialog.test.mjs`：27/27 通过；验证 Web/手机按钮、生成中关闭/切会话的迟到结果隔离、只生成一次、失败重试和自动审核模式。
- `LCODE_GIT_REVIEW_TEST_CASES=pane node --test packages/web/test/git-commit-dialog.test.mjs`：34/34 通过，包括审核不可用转普通手动提交、Web/手机导航、草稿模式及过期范围保护。
- `node --test packages/desktop/scripts/tool-windows.e2e.test.mjs`：1/1 通过；实际 Electron 工具窗口迁移、拖回停靠、关闭与 React/PTY 状态保留。
- `pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed`（baseline 0 / new 0）、定向格式检查及 `git diff --check` 均通过。累计修改涉及 services、ui、web，生产源码 8 个文件净增 90 行；本轮补齐按钮仅修改 UI 原开窗判断，净增 3 行，状态所有者和窗口迁移顺序不变。
- 未替换已安装程序或执行提交/推送；Windows 验证完成，未在 macOS/Linux 真机及重建后的安装包中重复验收。
