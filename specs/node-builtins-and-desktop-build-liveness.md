# Node 内置模块与桌面构建存活边界

## 已确认事实与未确认项

2026-10-30 安装版 3.22.5（buildCommitId 955edf0d）主进程报告找不到 `sea`。只读提取 app.asar 确认 Main chunk 含 `import { isSea } from "sea"`。新增 boundedWorker 的源码静态导入 `node:sea`，tsup 的默认 `removeNodeProtocol=true` 把它改成了裸模块名；Node 24 的 `isBuiltin('sea')` 为 false，`isBuiltin('node:sea')` 为 true。

两轮旧桌面构建同时保留 tsup/Vite 子进程，短时采样没有 CPU 增长；现有证据尚不足以定位其阻塞点，不把它归因为 SEA 导入错误，也不推断进程已死。修复不结束这些进程，不启动应用或完整打包。

## 规则与所有者

1. shared 的 boundedWorker 继续拥有工具执行进程。模块加载时不探测或导入 SEA；创建执行单元时，Electron 走普通 Node 参数，其他运行时仅通过 `process.getBuiltinModule` 按能力读取 `node:sea`。缺失能力视为普通 Node，真实 SEA 仍走既有 `--lcode-bounded-worker` 早期入口。预算、IPC、取消、退出证明及 Agent 生命周期不改变。
2. Desktop（Main/Host/preload/scheduler）、HTTP Server、Server CLI 三份 tsup 配置显式保留 `node:` 前缀。根构建工具的单一内置模块检查插件检查 esbuild 输出依赖：某裸名称不是内置模块，但加 `node:` 是内置模块时，构建失败并指出输出文件和模块。不得为 `sea` 安装同名 npm 包或关闭模块解析错误。
3. 该插件在编译结束、产物交付前检查，不把完整依赖图额外写入安装包。测试通过真实配置构建最小 shared Node 入口并在隔离 Node 中加载，不启动 Main/Host 业务或 Server 监听。preload 仍遵守沙箱外部依赖仅 Electron 的原有合同，另外编译真实 preload 入口检查依赖图，不运行 Electron。远程 CJS 的 esbuild 本来保留协议前缀，继续保持原内联策略。
4. 桌面生产构建直接以当前 `process.execPath` 运行目标包声明的 tsup/Vite CLI，包位置相对 desktop 根解析，保留 argv 编码、cwd、环境、并行与退出语义。避免 pnpm.exe/Volta/包管理器自动切换产生多层转发。解析失败发生在清理 out 之前。
5. 每个真实构建步骤记录启动、PID、完成/失败与耗时，30 秒仍运行时提供阶段心跳；不添加自动重试、固定结束 deadline、进程回收或“没输出即失败”的猜测。心跳在结束或启动失败时清理，不打印完整环境。
6. 独立检查 tsup/Vite 配置类型，补齐构建元数据、网络外置清单和内置模块检查脚本的声明；ready hook 的 target 联合类型包含已经存在的 scheduler。Istanbul 的 map 按实际 Source Map V3 结构声明，保留插桩逻辑与映射内容，不用宽泛 object 或类型断言掩盖插件返回类型错误。

```mermaid
sequenceDiagram
    participant B as 生产构建 owner
    participant T as tsup/Vite CLI
    participant G as 内置模块边界检查
    participant W as boundedWorker
    B->>B: 解析真实工具入口（成功后才清理 out）
    B->>T: 当前 Node + 真实 CLI argv
    T->>G: 编译输出依赖
    G-->>T: 前缀合法或构建失败
    T-->>B: 退出事实与阶段日志
    Note over W: shared 模块加载不读取 SEA
    W->>W: 调用时区分 Electron / 普通 Node / SEA
```

## 验收

- 导入共享 Node 模块不要求 SEA 能力；模拟 Electron 无 SEA 模块时工具执行仍成功；普通 Node 和真实 SEA 参数选择可分别离线验证。
- 真实 tsup 配置构建的最小 Main/Host/Server/Server CLI 入口能加载，协议前缀保留；故意去掉前缀的编译被检查插件拒绝。
- 实际生产构建计划使用当前 Node 和实际 CLI，含空格路径参数可达、缺工具不清理旧输出；已有失败/退出语义与两种 skip 组合保持原合同。
- 根/CLI 类型与 Lint、格式和架构检查据实记录。安装版 GUI、完整打包和 macOS/Linux 实机不由隔离 Node 加载测试替代；旧构建停滞仍需进一步现场证据。

## 2026-10-30 验证记录

- Windows x64 / Node 24.21.0：共享 Worker、预算/遥测、credential helper、六类真实 tsup 配置、真实 preload 依赖图、构建调度、Vite 配置加载、mise 资产及命令参数回归共 65/65 通过。核心 29 项额外在 `NODE_ENV=production` 下通过，包含压缩配置和真实 preload 编译；两轮场景有重叠，不累计为不同用例。
- Electron 通过运行时能力模拟，验证跳过不可用 SEA 模块后受限 Worker 的真实子进程执行仍返回正确结果；没有启动 Electron 应用。故意丢失前缀的构建被插件拒绝，隔离加载产物成功，真实 preload 除 Electron 外无外部依赖。
- 根 `pnpm typecheck` 与 CLI 27 项类型任务通过；根 `pnpm lint` 与 CLI 14 项 Lint 任务通过。CLI 仍有既有的 2 条 warning 和 Turbo workspace/lockfile 提示，没有将其计为零警告。
- 根 `pnpm fmt:check` 全部匹配文件通过，`git diff --check` 通过。四份构建配置（Desktop tsup/Vite、HTTP Server tsup、Server CLI tsup）额外用 `tsc --noEmit --strict --types node --module nodenext --moduleResolution nodenext --target es2024 --skipLibCheck --allowImportingTsExtensions` 检查通过；先前缺声明、scheduler target 及 sourcemap 类型错误已修复。
- 架构检查 baseline=0、new=0、violations=0。变更在既有 shared Worker 与 desktop/server/server-cli 构建工具边界内，Worker 仍由 shared 创建与回收，生产构建调度者仍唯一消费子进程退出事实，不改变业务状态、owner/lease 或远控顺序。代码、声明与测试新增 374 行、删除 45 行，净增 329 行；不含 spec。
- 开工时 freshness 的远端 fetch 因 SSH 连接关闭失败，无法确认远端基线。未完整打包或启动应用，未结束两轮已有构建进程，未验证 macOS/Linux 实机。现有安装包需要之后重新构建安装才会包含修复；旧构建停滞根因仍未证实，不能把新增心跳当作阻塞已修复的证据。
