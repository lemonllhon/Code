# 首次引导步骤契约

引导是新用户进入工作区前的四步向导。本文件记录**入口、步骤结构、跳过语义与保存边界**这一层契约；各页涉及的业务规则由对应功能 spec 持有（主题见 [ui-theme-modes.md](./ui-theme-modes.md)，执行与审核见 [git-commit-review-settings.md](./git-commit-review-settings.md)）。

## 欢迎入口

- 首次使用完全保留原流程：`useOnboardingTrigger` 按本地记录判定后直接进入四步引导，依次为工作方向、UI 模式、助手偏好、执行与审核。偏好页勾选迁移且正常完成最后一步时，才自动打开迁移向导；不在首次四步之前新增欢迎页。
- 已完成引导的用户正常启动沿用原工作区恢复；从设置侧栏或常规设置的「引导」手动重开欢迎页时，提供三个选项：「开始使用 LCode」（关闭欢迎页，返回原界面）、「数据迁移向导」（直接进入会话步骤）、「重新进行引导」（打开原四步引导，按原规则预填）。迁移向导返回欢迎页时也可选择重新引导。
- 欢迎页与四步引导复用现有主题、文案、按钮、视觉组件和桌面窗控；390px 下主操作完整可见，装饰区可隐藏。欢迎页点击不写偏好、不追加引导记录，也不因欢迎页显示而上报四步引导退出事件。
- `useOnboardingTrigger` 继续唯一拥有是否需首次引导的判定，`OccupationOnboarding` 保留原四步状态与保存路径。Zustand 原 `requestOnboardingDialog` 承担手动欢迎/迁移意图，`setNewUserOnboardingOpen` 承担显式重做四步引导。`OnboardingDialog` 继续拥有欢迎、迁移步骤与执行状态，不复制迁移弹窗、已接受队列或持久化状态。
- 未完成四步引导不得伪造已完成记录。手动欢迎入口不新增首次判定或存储字段；四步引导原 Escape、跳过、保存和预填语义保持不变。
- `useSettingsSync` 唯一拥有自动迁移提示与手动重开的 discovery 请求序号：重开、关闭、切换工作区和卸载都会使旧请求失效。首次提示状态检查、来源检测以及提示标记完成后，仅当前序号可更新弹窗；迟到的自动空检测不得关闭刚由四步引导或设置显式打开的欢迎/迁移向导。正常首次自动空检测仍按原规则标记提示已处理，不弹空欢迎页。

```mermaid
sequenceDiagram
  participant T as useOnboardingTrigger（首次判定）
  participant O as OccupationOnboarding（四步）
  participant S as Zustand（手动入口意图）
  participant D as OnboardingDialog（手动欢迎 / 迁移）
  participant C as useSettingsSync（检测 revision owner）
  T->>O: 当前用户需要引导
  O-->>O: 原四步顺序与保存
  O->>S: 勾选迁移并完成引导
  S->>D: migration → 会话步骤
  D->>C: reopen，递增 revision 并按手动意图检测
  C-->>D: 当前结果；旧首启结果不再更新弹窗
  Note over S,D: 存量用户从设置「引导」进入
  S->>D: 默认欢迎入口（三个选项）
  D->>D: 开始使用：关闭；数据迁移：会话步骤
  D->>C: 关闭时递增 revision，丢弃迟到结果
  D->>S: 重新进行引导（先关闭迁移弹窗）
  S->>O: 显式打开原四步引导
```

所有切换均由用户事件驱动，不使用延时协调；不改变 Host owner/lease、workspace identity、Desktop continuous 或手机 replayable 语义。迁移仍使用原 service/hook，不增加手机本机扫描能力。

迁移第 5 步的指令文件跟随会话来源（Claude/Codex）；路径、缺失提示、覆盖确认和实际复制共用同一 provider。迁移完成前需先保存/复用项目并刷新项目设置与目标会话列表，详见 [外部历史会话迁移](./external-session-migration.md)。这不改变首次四步的顺序和自动打开迁移的条件。

## 步骤结构

四步按顺序推进，序号类型与总步数唯一定义在 `packages/ui/src/onboarding/onboardingSteps.ts`，组件、进度指示器与遥测都从这里取，不再各写 `0 | 1 | 2 | 3` 字面量。

| 步骤 | 标题 key          | 内容                                                 | 保存去向                                                          |
| ---- | ----------------- | ---------------------------------------------------- | ----------------------------------------------------------------- |
| 0    | `stepRole`        | 工作方向                                             | `AppSettings.onboardingOccupation`                                |
| 1    | `stepMode`        | UI 模式                                              | store `interfaceMode`                                             |
| 2    | `stepPreferences` | 助手偏好（主题 + 记忆 + 自动历史召回 + 推荐 + 迁移） | 主题进 store `theme`；其余进 `AppSettings`                        |
| 3    | `stepExecution`   | 新会话的执行与审核                                   | `AppSettings.defaultSessionExecutionMode` / `gitCommitReviewMode` |

- 进度条按 `ONBOARDING_STEP_COUNT` 渲染，无障碍名称数组长度必须与之一致（不一致时模块加载即抛错，避免漏改一处后进度条静默少一段）。
- 每页标题与说明由该页的 key 决定；`preferences` / `execution` 两个布尔派生自 `step`，不额外存状态。
- 第 0 步的「下一步」在未选职业时禁用；其余步骤无必填项。

## 跳过语义

「跳过」按钮**只作废当前页并前进**，不是取消整份引导。各页处理不同：

| 步骤 | 点击跳过                                                                                                  |
| ---- | --------------------------------------------------------------------------------------------------------- |
| 0    | `occupation` 置 `null`（记录里记 `null`）                                                                 |
| 1    | `mode` 置 `null`（记录里记 `null`）                                                                       |
| 2    | `preferencesSkippedRef` 置真；记忆与推荐落保守默认 `false`，记录里记 `null`；自动历史召回保持原值（不写） |
| 3    | 直接完成引导，且**不写**执行与审核两项                                                                    |

- 步骤 2 与 3 的区别来自字段性质：记忆/推荐是引导专属偏好，跳过即落保守默认；执行方式、提交审核与自动历史召回是**既有配置**，跳过时必须保持原值（见下）。
- 自动历史召回在偏好页紧邻「开启工作区记忆」，但两者**互不联动**：勾选状态与记忆开关无关（spec: session-history-auto-recall.md 的独立性约束），也不随步骤 1 的 UI 模式变化。
- 「跳过」在任一页都不修改 `onboarding-record.json` 之外的历史配置，也不触发迁移对话框。

## 保存边界

引导结束时一次性提交（`useOnboardingSave`），顺序为：写设置 → 上报退出埋点 → 追加本地记录。

```text
点「开始使用」或最后一步「跳过」
  → update(AppSettings 补丁)
  → captureEnd(start | skip)            退出埋点
  → appendRecord(onboarding-record.json) 本地记录，5s 超时保护
  → 关闭引导、标记已完成
```

- **只有用户真正改过的既有配置才写入。** `executionEditedRef` 为假时补丁不含 `defaultSessionExecutionMode` / `gitCommitReviewMode`；自动历史召回同理，作答为 `null`（未改动，或偏好页被跳过）时补丁不含 `sessionRecallEnabled`。三者都不是引导专属偏好：若在跳过或未改动时写入默认值，会把用户在设置里配好的工作树模式、审核模式或已开启的历史召回静默重置。该边界由 `buildOnboardingSettingsPatch` 承担并有单测锁定。
- 偏好页的自动历史召回初值取当前生效的 `AppSettings.sessionRecallEnabled`（不是写死的默认 `false`），用户不修改时不产生写入；用户改动后保存，设置 → 记忆回读为相同值。
- 步骤 1 的 UI 模式是**运行时 store**（`setInterfaceMode`），不走 `AppSettings`；`mode` 为 `null`（被跳过）时不改 store。
- 步骤 2 的主题同样是 store（`setTheme`），选择即生效并写入 `localStorage`，**不进入**引导的 settings 提交：跳过偏好页不回退用户已选主题。
- 记录写入失败只记 warn，不回滚已保存的设置，也不让保存按钮继续转圈；下次启动按记录会再次触发引导。
- 引导重新打开时按该用户在记录里的最近作答预填，异步到达不得覆盖用户已做的选择（`userEditedRef` 守卫）。

## 遥测

退出埋点只在保存成功后上报，字段与答案在点击时冻结，不读被 skip 改写的 settings。

- `work_direction`：职业映射值，未选为 `"null"`。
- `ui_mode`：仅当访问过步骤 1 且 `mode` 非空时上报，否则 `"null"`。
- `workspace_memory_enabled` / `session_recall_enabled` / `proactive_task_recommendations_enabled` / `claude_code_history_migration_selected`：仅当访问过步骤 2 时上报真实值，否则 `"null"`。
- `exit_action`：`start`（完成）或 `skip`（最后一步跳过）。
- `exit_step`：`step + 1`，取值 1–4。

## 验收场景

- 首次启动直接显示工作方向，再按原顺序推进 UI 模式、助手偏好、执行与审核。未勾选迁移正常完成不弹迁移；勾选迁移正常完成才弹迁移；最后一步跳过仍不弹迁移。保存只发生在原提交边界。
- 首次迁移提示标记为未处理时，完成四步且勾选迁移仍能稳定打开会话步骤；显式关闭手动欢迎页后，迟到的检测不得重新打开。
- 存量用户从设置侧栏与常规页打开欢迎页均显示三个选项；开始使用返回原设置，迁移直达会话步骤，重新引导进入四步。关闭后可反复重开，且每次只有一个欢迎/迁移弹窗。
- 欢迎入口覆盖桌面中文浅色、390px 英文暗色；按钮可通过键盘操作，无横向溢出；Web 仍不扫描设备本机历史。
- 四步顺序推进，进度条为 4 段；中英文下标题、说明与选项文本完整，桌面与 390px 窄屏均无横向溢出。
- 每页「跳过」只前进该页；步骤 0/1 的答案在记录里为 `null`，步骤 2 的记忆/推荐在记录里为 `null` 且设置为 `false`。
- 偏好页显示自动历史召回勾选框，初值等于设置 → 记忆里的当前值；未改动就保存时不产生 `sessionRecallEnabled` 写入，已开启的召回不会被静默关闭。
- 在偏好页勾选自动历史召回并保存后，设置 → 记忆的开关回读为开启；关掉工作区记忆不影响该勾选（两者独立）。
- 最后一步「跳过」完成引导但不写执行与审核两项，也不弹出迁移对话框。
- 未修改第 3 步时保存不产生这两项写入；修改后保存，设置 → 常规回读为相同值。
- 引导期间 Escape 直接退出：不保存、不改记录，本次会话不再显示，下次启动按记录重新触发。
- 切换 UI 模式快捷键在引导内可用，并按新模式的默认值同步记忆/推荐勾选（用户未手动改过推荐时）。
- 关闭引导后 `document` 不残留引导层；保存中重复点击「开始使用」或「跳过」只提交一次。

## 欢迎入口实现与验证（2026-10-31）

- 生产改动仅涉及 ui 模块，新增 60 行、删除 43 行，净增 17 行；另附浏览器夹具、回归测试、spec 和测试文件忽略规则。首次触发器、四步组件、持久化 owner、服务接口与远程协议保持原边界，检测请求序号仅由原 `useSettingsSync` 持有。
- 确认原有竞态：首次迁移提示未处理时，旧自动空检测会关闭完成四步后显式打开的迁移向导。回归在修复前失败；按 revision 拒绝旧结果后通过。关闭期间的挂起检测也不会重开欢迎页，随后仍可正常重开。
- 新入口综合浏览器回归、原三来源迁移浏览器回归、原引导保存补丁 8 项单测均通过。覆盖 1280px 中文浅色、390px 英文暗色、两个设置入口与三个选项、首次三种完成方式、迁移返回欢迎、无工作区、Web 禁止本机扫描、键盘操作及重复打开；已核对最终入场完成后的截图。
- Node 24.21.0 / pnpm 10.34.6：根 `pnpm typecheck`、`pnpm lint`、changed 架构检查通过，violations / baseline / new 均为 0；目标文件格式与 diff 检查通过。测试使用隔离的合成服务与数据，未操作真实历史或账号，未进行 macOS/Linux 原生窗口实机验证。
