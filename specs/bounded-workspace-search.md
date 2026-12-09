# 大仓库搜索的执行隔离与资源边界

2026-10-30：用户授权先修复已复现的公共搜索缺陷。保留其他本地修改；供应商配置、推理档位、记忆、自动历史召回和 Agent 生命周期不变，不调用真实 API。

## 已确认事实与范围

- eval Worker 在项目 cwd 执行 import("ripgrep")，普通用户项目没有该依赖时失败；原代码随即退回 Agent 主线程的 JavaScript 搜索。
- JavaScript 搜索不遵守 .gitignore/.ignore，且先枚举全部文件再整文件读取、同步正则匹配，能够放大依赖目录、生成文件和大文件的成本。
- Grep/Glob 的结果分页原来发生在全量扫描和缓存后。30 秒工具计时不能可靠中断 Agent 主线程中的同步计算。
- 用户日志同时包含正常 30 秒工具超时和搜索期间 Agent 重新启动、旧会话缺失。退出码和宿主终止来源仍缺证据；本次不把它们一概归因于 OOM，也不覆盖工作区内已有的协议探活修复。

## 单一所有者与执行路径

FileSystem adapter 仍拥有一次搜索。复用 Host/SEA 已提供的绝对 LCODE_RG_BINARY；该原生 rg 可用时以 shell=false、windowsHide=true 启动独立子进程。缺失或不可执行时使用随 Agent 编译的自包含 WASM Worker，不从项目 cwd 解析包、不借用 PATH。开发态从适配器模块位置解析 ripgrep 的绝对入口，Worker 不继承 --input-type/tsx 等父进程执行参数。

CLI build 将独立 Worker 静态打包成代码字符串并嵌入 Agent，Desktop/SEA 共用，不新增运行时下载、服务或用户配置。Worker 无源代码目录/node_modules 也能运行。源码包/未打包构建沿用模块绝对入口。

移除自动 JavaScript 降级。内部 textSearchEngine="javascript" 选项保留为兼容别名，改用同一隔离的 ripgrep 执行，避免保留能绕回主线程的危险出口；原产品协议一直承诺 ripgrep 正则语法，不增加 JavaScript 正则支持。

Glob 通过同一执行器的 rg --files --glob 获取遵守忽略规则的候选，模式也在独立执行单元处理；当输入含 ripgrep globset 不支持的嵌套花括号交替组（如 `{a,packages/{b,c}/**/x}`）时，适配器在有界上限（最多 64 项）内将其预展开为多组 `--glob` 参数，保留空格路径、VCS 排除、mtime 顺序与 offset/limit 合同。单个明确文件仍可搜索，目录搜索遵循 rg 的忽略规则。

忽略优先级遵循原生 rg：用户显式 glob 可包含被文件级规则忽略的文件，但不自动穿透已忽略目录；类型筛选通过 --type-add/--type 实现，不冒充正向 glob 覆盖忽略规则。VCS 排除始终生效。Grep `content` 模式使用 `rg --json`（原生 rg 在 `--json` 下不应用 `--max-columns`），因此解析器对超过 500 字符的单行（如内嵌打包/压缩代码字符串）围绕首个 `submatch` 字节偏移截取 500 字符安全 UTF-8 预览窗口并标注截断提示，避免单条超长匹配行撑爆工具内联预算遮蔽其余命中。

```mermaid
sequenceDiagram
  participant T as 原 ToolExecutor
  participant F as FileSystem 搜索 owner
  participant E as 原生 rg / 独立 Worker
  participant A as 同一 Agent 的其他任务
  T->>F: 搜索 + 该工具自己的取消信号
  F->>E: 固定资源入口、预算与独立执行单元
  par 搜索
    E-->>F: 有界输出与终态
  and 其他任务
    A->>A: 主事件循环继续服务
  end
  alt 用户取消
    T->>F: abort
    F->>E: 终止本次执行
    F-->>T: cancelled（原语义）
  else 达到搜索预算
    F->>E: 终止本次执行
    F-->>T: 不完整结果与明确原因，保留其他任务
  end
```

## 有界资源与结果语义

- 内部搜索 25 秒，早于既有工具 30 秒 deadline，为清理/解析保留时间；不得修改或触发父 turn 的取消信号。
- 单次 stdout 最多 4 MiB，stderr 最多 64 KiB，排序/返回候选最多 20,000 个；Worker old-space 默认 192 MiB、低内存 96 MiB，通过[独立有界进程](adaptive-runtime-memory.md)消除父 Agent flag 覆盖（不代表 Agent/WASM 的 RSS 硬上限）。每个 Agent 最多同时执行两个搜索，超过时只返回当前调用的可恢复资源错误，不新增业务队列。
- 原生 rg 最多使用两个扫描线程，正则编译上限 2 MiB、DFA 缓存 8 MiB，避免按整机核心数放大并发内存。
- 内容搜索默认只读取不超过 8 MiB 的文件；结果携带 maxFileSizeBytes，说明计数限定在该范围。明确指定的超限文件返回可恢复错误并指导使用范围 Read；不静默冒充完整全文搜索。
- 输出预算或内部时间到达时，保留已取得的完整记录，丢弃不完整末行，返回 truncated=true 与 incompleteReason。无法完整计数时 Grep 不发布精确 numMatches；空的部分结果不能解释为“没有匹配”。
- 不完整结果指导缩小 path/glob，不提供会重复全仓扫描的 offset 建议。普通完整搜索保持原分页合同；head_limit=0 仍受安全资源预算约束。
- 文件 mtime 查询采用有界并发，避免 Promise.all 对海量路径同时 stat。读取/解析均有检查，结果上限不是全仓扫描上限。
- 单个搜索的语法错误、运行失败、Worker 退出、资源超限均为当前工具结果；不回收整个 Agent、不取消其他并行工具。显式用户停止继续按既有 turn cancel 语义处理。
- Desktop continuous 与 mobile replayable 消费同一 owner 的结果；不新增业务事件或持久化状态，只扩展可选搜索结果元数据。

## 验收

1. 普通项目没有 node_modules、cwd 含中文/空格/方括号：独立打包 Worker 能完成 Grep，绝不从项目导入依赖。
2. 原生入口不存在/不可执行自动使用同一随包后备；参数通过 argv，Windows 路径不经 Shell 解释。
3. .gitignore/.ignore、嵌套忽略/否定规则、显式文件、隐藏文件、VCS 排除、Glob 分页与 mtime、Grep 三模式及 multiline/onlyMatching/context 回归。
4. 高输出、长单行、大文件、预算到期、Worker 错误/退出、并发超过上限、父取消：主线程心跳仍响应，执行单元收口且释放名额，仅用户取消标 cancelled。
5. 通过真实 ToolExecutor 验证一次 Grep 超时/失败不取消并行或后续工具；不完整结果不会给出“无匹配”或虚假全量计数。
6. CLI 打包/资源和构建指纹验证包含搜索 Worker；Windows 本地实际夹具，macOS/Linux 仅执行过的模拟部分如实报告，原生验收独立保留。

先实现代码，最后集中执行目标测试、根/CLI typecheck 和 lint、格式与架构检查。真实 API 不参与此验证。

## 本次验证记录

- 离线入口：`node scripts/test-workspace-search.mjs`，36 项通过；涵盖适配器、结果合同、真实 ToolExecutor 的两种交付语义、独立 CJS 打包和构建指纹。另执行桌面构建同步、网络别名和模型流补丁共 12 项回归，全部通过。
- Windows x64 已运行原生 rg 和独立 WASM Worker；中文/空格/方括号项目路径、无 node_modules、原生资源缺失/不可执行、忽略规则、长单行、高输出、大文件、候选上限、内部 deadline、取消、错误消息与工具隔离均用本地夹具验证，不调用真实供应商。
- 根 `pnpm typecheck`、`pnpm lint`、`pnpm fmt:check` 通过；CLI `typecheck`、`lint` 通过。CLI Lint 保留其他模块已有的 2 条 warning。本次 Core 测试额外以 NodeNext/ES2024 严格类型检查。
- CLI 全量 `format:check` 报告其他模块的 9 个格式问题；本次搜索修改文件单独检查。未格式化或覆盖这些其他改动。
- `pnpm architecture:check --changed`：baseline=0、new=0、violations=0。涉及既有 lcode-cli 模块（contracts/core/adapters/cli）及构建工具；搜索 owner、工具/turn 取消边界不迁移。
- 本次代码与测试统计（不含文档/功能图、其他本地修改）：新增 1,146 行、删除 231 行，净增 915 行。
- `node apps/lcode-cli/packages/cli/scripts/build.mjs --desktop-agent` 当时构建成功，并保留开发态模块定位分支的一条 esbuild CJS import.meta warning；生产执行使用内嵌 Worker。2026-10-30 的[构建边界修复](desktop-build-pipeline-hardening.md)进一步在该模块的 CJS 编译边界处理此警告，开发态 ESM 定位保持原语义。未构建完整安装包。
- 开工基线 freshness 检查因远端 SSH 连接关闭未完成；未修改远端设置。macOS/Linux 原生进程、安装包和大仓库用户现场尚未实机验收，不能据本机夹具证明用户的 Agent 重启根因已被穷尽。
