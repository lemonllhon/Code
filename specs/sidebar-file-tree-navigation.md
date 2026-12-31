# 侧栏文件树不依赖当前会话恢复（2026-10-10）

## Windows 项目程序运行（#52）

- 仅 Windows 桌面本机项目或已绑定工作树的现有普通 `.exe` 文件在右键菜单的「打开」下显示「运行」，扩展名忽略大小写。Web、远程、WSL、临时外部目录、目录行、删除行和旧版平台都隐藏。单击、Enter、「打开」和「打开方式」沿用原行为。
- 文件树使用解析后的 workspacePath 和行的绝对路径，调用可选的 IPlatformService.runWorkspaceExecutable。IPC 只接受这两个路径，不接受命令、参数、远端身份或调用方提供的确认状态。Main 按发起窗口的 windowWorkspaceMap 核验本机项目。未直接登记的工作树由 worktree 模块只读核验持久化绑定及其已登记的本机原项目，不创建会话或第二份项目登记。
- Main 仅接受无歧义的本地盘符路径。拒绝 UNC、设备路径、数据流、目录穿越、伪装扩展名、非文件及真实路径越界。原生确认框显示完整真实路径、风险说明，默认取消。确认后重新核对窗口、授权目录、真实路径及文件身份；变更或失效则拒绝。每个窗口同一时间仅接受一次确认。
- 仅「运行」确认触发一次原生进程启动，以程序所在目录为工作目录，不传参数、不使用命令解释器。返回 started 仅表示已启动；取消静默，拒绝或失败提示用户检查项目及文件后手动重试。无自动重放、超时重试、持久化或远程转发。

```mermaid
sequenceDiagram
  participant U as 本机项目文件树
  participant M as Desktop Main
  participant W as 工作树绑定
  participant D as 系统确认框
  U->>M: 运行（目录、文件）
  M->>W: 非已登记目录时核验本机就绪绑定
  W-->>M: 原项目或拒绝
  M->>M: 校验窗口、授权、文件真实路径和身份
  M->>D: 显示完整路径，默认取消
  D-->>M: 取消或明确运行
  opt 确认运行
    M->>M: 重新核验，通过后直接启动一次
  end
  M-->>U: started / canceled / failed
```

验收使用独立 Chromium 夹具验证桌面和窄屏菜单、键盘、普通打开、取消及失败后手动重试，检查 Web、远端和临时目录隔离。Main 测试替换确认及启动器，覆盖非法参数、工作树归属、文件或授权变更与重复触发，不执行真实程序。

## 仓库内工作树映射幂等（2026-11-10）

- WorktreeService 的 binding 仍是唯一目录事实；文件目标转换是无 IO 的派生计算，不创建或迁移 checkout。
- checkout 可以位于 repositoryRoot 内部。转换前先识别 checkout 边界，已映射的根目录、子目录和 revealPath 保持原值；重复转换结果相同，不得再次拼接 `.lcode/worktrees/checkouts`。
- 原仓库目标继续按相对路径映射。Windows 忽略盘符路径大小写并兼容两种分隔符；POSIX 区分大小写。路径判断使用完整目录边界，拒绝显式 `.` / `..`，保持不同远端 identity 隔离。
- 验收：Linux/macOS/Windows 的内嵌 checkout 根、子目录及 reveal 重复转换；不同 authority 和外部目录不变；浏览器从原目录及已映射目录打开、刷新文件树均只访问同一个 checkout。
- 验证：新增回归先复现重复拼接，修复后 5 项单测通过；文件树浏览器回归 6 项通过，覆盖 1280px / 390px、目录打开及刷新。根 typecheck、lint、changed architecture、格式及差异检查通过。

## 产品规则与状态所有者

- 「查看文件」是显式目录浏览意图。只要侧栏已有文件目标，就挂载现有 WorkspaceFileTree；当前聊天会话执行目录 pending、读取失败或没有活动 runtime，不能阻止文件面板、加载/错误提示和「返回任务」入口出现。
- WorkspaceSidebar 继续唯一持有文件树打开态和目标；WorkspaceFileTree 通过 useWorkspaceServices 读取该目标的 fileService、fileWatcherService 和 gitService。文件读取失败沿用现有错误与刷新流程，不创建会话、不调用恢复会话、不修改任务选择。
- 保留 resolveWorktreeFileTarget 的已有映射：已解析的真实 WorktreeService binding 可以把同仓库目标映射到 checkout；外部目录、不同远端身份不被改写。显式文件目标使用自己的 workspacePath、workspaceIdentity 和 workspaceRemoteSessionId，不能因当前另一个项目的会话失败而被隐藏。
- 不改变 useActiveExecutionWorkspace 对 Git/终端的就绪约束，不增加目录状态副本、重试计时器、Agent 或 Host。桌面 desktop-continuous 与手机 web-remote-replayable 的会话链路保持既有 owner；文件浏览不参与消息恢复。
- 无协议、持久化或偏好迁移。任务列表和文件树的滑动切换、主题、语言及窄屏布局沿用现有组件。

```mermaid
sequenceDiagram
    participant U as 用户
    participant S as WorkspaceSidebar 本端浏览状态
    participant W as 已解析 WorktreeService binding
    participant F as 目标 scope 文件服务
    U->>S: 查看文件（显式目标）
    S->>W: 沿用已有目录映射（如有）
    S->>F: 挂载文件树并读取目标目录
    F-->>S: 文件 / 加载 / 读取失败提示
    U->>S: 返回任务
    S-->>U: 恢复原任务列表和选择
```

## 验收与证据

1. 当前会话 readSession 返回 Session is not active：从项目行打开文件树仍显示目录、返回按钮，不要求新建任务；当前任务选择不变。
2. 返回后切换分组 / 项目 / 工作树并再次打开文件目标：每次都可浏览、返回，侧栏不残留空白层。
3. 已有真实工作树绑定但当前会话目录为空：仍读取 checkout；外部目录不映射到 checkout。
4. 同路径不同远端 identity：使用显式目标 attachment；远端断连显示既有文件读取失败，不读取本机同名目录；失败后可刷新或返回。
5. 1280px 桌面、390px 手机 Web、中英文以及明暗主题下完成以上交互；文件失败状态也保留返回入口。

使用 packages/web/test/sidebar-file-tree.test.mjs 的真实 WorkspaceSidebar / WorkspaceFileTree 浏览器回归以及 packages/ui/src/worktreeFileTarget.test.ts 的路径映射测试验证。根 typecheck、lint 和 changed 架构检查必须执行，实际结果另行记录。

## 验证记录

- 修复前，在会话读取失败的真实侧栏夹具中，1280px / 390px 的项目「查看文件」入口均无法显示返回按钮，已知工作树绑定场景也无法显示文件，确认是挂载门禁导致空白。
- 修复后，Node 24.21.0 / pnpm 10.34.6 下 `node --test packages/web/test/sidebar-file-tree.test.mjs` 6/6 通过（5 个子场景及父测试）：桌面中文暗色、手机英文亮色、视图切换、错误刷新、工作树绑定映射、pending 会话读取和同路径远端 attachment / 断连隔离。
- `node --import tsx --test packages/ui/src/worktreeFileTarget.test.ts` 3/3 通过；`pnpm typecheck`、`pnpm lint` 通过；`pnpm architecture:check --changed` 为 violations 0 / baseline 0 / new 0；本次文件格式检查通过。
- 生产源码改动只在 ui 模块的 WorkspaceSidebar，新增 5 行、删除 2 行（净增 3 行）；测试夹具属于 web 模块。可变状态所有者和事件顺序沿用上文，不引入跨模块接口。
- 浏览器回归使用真实 React 组件与隔离的文件/会话服务桩，没有重启或替换正在运行的已安装桌面包。
