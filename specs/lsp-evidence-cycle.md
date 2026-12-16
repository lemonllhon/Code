# N15～N20 离线取证周期

延续 [判断规则](lsp-agent-judgment.md) 与 [离线服务](lsp-offline-config-web.md)。LspManager 保留原有授权、服务开关、根和会话隔离，按需查询，不执行项目配置或下载。旧协议沿用已有操作。

- N20 先用同一生成工程测文本匹配和原版 LSP，再复跑增强版。记录命中、误报、遗漏、用时、调用和输出字节。2001 和 10000 个组件，验证最后一个动态引用、编辑和删除。热查询目标分别 100 和 200 ms，单文件更新目标 100 ms。模型 Token 和任务成功率需要独立模型实验。
- N15～16 CLI 按模型可见窗口逐项输出证据等级、来源、范围和复核要求。A 仅限已核验范围的直接诊断，B 为服务语义或部分结果，C 为静态候选，D 为文本关联，U 为无法判断。单个 Vue 位置也可能是候选。区分服务错误和未提供能力。对同一定位的重复失败、相互冲突的报告提醒换证据。无额外后台调用。
- N17 样式进程按根懒建 Vue 反向索引，记录类名和导入关系。按变更失效，增删和目录迁移后重查，超预算仍为部分结果。进程结束即释放，禁止跨根复用。验证超过旧上限的消费者。
- N18 仅静态读取 Vue setup 绑定和根内受限相对导入，支持有限类型、响应式包装和常见类名组合，动态组件与自动导入只作候选。跳过未知调用。保留原始 UTF-16 坐标与 Volar 变量导航。
- N19 显式 workspaceSymbol 查询 link:类别:键，在授权根下有界搜索跨文件候选。按领域限定扩展名与语法，覆盖 Vue/React 导入、样式、Mapper、Spring、Go 配置、Cargo 和 HTTP 路由。文本候选不授予写入依据。验证错误键、同名干扰、根外链接和分页。

```mermaid
sequenceDiagram
 participant A as CLI
 participant M as LspManager
 participant S as 根内服务
 A->>M: 已授权查询
 M->>S: 当前文档与操作
 S->>S: 校验变更并按需更新索引
 S-->>M: 源码位置
 M-->>A: 校验代次与授权后交付
 A->>A: 裁剪后逐项分级
```

桌面连续传输和移动历史重放复用已生成的模型内容。索引仅在目标端持有，重放不触发建索引。

## 验收与可复现样本

Windows x64，Node 本机进程，使用 CLI 随包服务。每个工程只有末尾一个组件用动态拼接引用 shared.css，其他组件含同名局部样式。每个阶段一次 findReferences，冷查含进程启动，修改后耗时从写入完成后计起。表中为同机单次采样，单位 ms。

| 组件数 | 实现           | 冷查 | 热查 | 编辑 | 恢复 | 删除 | 冷查真实命中 / 误报 / 遗漏 | 返回字节 |
| ------ | -------------- | ---: | ---: | ---: | ---: | ---: | -------------------------- | -------: |
| 2001   | 逐文件文本匹配 |  173 |    — |    — |    — |    — | 0 / 2000 / 1               |    32001 |
| 2001   | 原 LSP         |  388 |  146 |  133 |  138 |  134 | 1 / 0 / 0                  |      415 |
| 2001   | 增量 LSP       |  334 |    4 |    3 |    4 |    2 | 1 / 0 / 0                  |      415 |
| 10000  | 逐文件文本匹配 |  552 |    — |    — |    — |    — | 0 / 9999 / 1               |   159985 |
| 10000  | 原 LSP         |  773 |  501 |  485 |  485 |  472 | 0 / 0 / 1                  |      309 |
| 10000  | 增量 LSP       |  868 |    3 |    3 |    4 |    2 | 1 / 0 / 0                  |      415 |

文本基线取原版测试中的一次并发读取，统计匹配路径数组的 JSON 字节。LSP 统计适配器单次返回的 JSON 字节，排除定义本身后计算命中。增强版另一次万组件样本冷查 1218 ms、热查 5 ms。扫描范围扩大产生冷查开销，命中密度、磁盘、并行构建和目录结构都会影响耗时。该样本衡量离线位置检索，尚未测量真实模型任务成功率。

在完成 CLI 资源制备后运行

```powershell
pnpm -C apps/lcode-cli exec node --import tsx --test packages/adapters/src/lsp/style-scale.integration.ts
pnpm -C apps/lcode-cli exec node --import tsx --test packages/adapters/src/lsp/vue-impact.integration.ts packages/adapters/src/lsp/links.test.ts packages/core/src/tool/handlers/lsp-judgment.test.ts packages/core/src/tool/handlers/lsp.test.ts
```

## 行为边界

- 模型输出中 evidence 顺序与主查询、附加查询一致。每项给出 level、source、coverage、requiresVerification。A 仅说明列出的文件在整次扫描结束经 `LspDeliveryLease` 与 `sourceHash` 统一复核未变化的可比快照中的诊断变化（中途任一已扫描文件或槽位代次变化均拒绝建立基线与 A 级证据，详见 [语义可靠性修复规范](lsp-correctness-remediation-2026-12-16.md)）。CLI 仅在同一会话、工作区、成员、远程连接与规范化去重后的查询参数内比较历史，最多 128 项，观察窗口 120 秒。旧响应不能覆盖新观察。
- 样式服务首次反查按类名及导入构建索引。每轮最多 8192 个目录、32768 个 Vue 文件、约 128 MiB 正文，累计最多 150000 个标记及依赖。类型文件按依赖关系更新，样式导入链在查询时复核。目录结构失效沿用槽位重启，关闭进程释放索引。超范围、查询受限和未穷举的运行时分支仍需结合文本与源码复核。
- Vue 读取相对路径直接导出的 TS 接口及对象类型别名。每组件最多尝试 16 次类型路径。ref、shallowRef、reactive、computed 只解释可静态分析的初始值。clsx、classnames 与 cva 根据导入来源解析。动态组件字面量、条件分支和隐式标签仅在 Volar 无定义时探查同目录及常用 components 目录，文件开头表示文件候选。
- workspaceSymbol 仍需已授权且服务可用的锚点。仅显式 link: 查询启动关联搜索。最多 2048 个目录、65536 个条目、8192 个目标文件、32 MiB、单行 4096 字符，每行首个命中，沿用位置查询分页。跳过隐藏条目、链接及常见构建目录。缺失、跨行、多级别名、拼接路由和动态注册都需另查。旧目标若仅有普通符号搜索，空响应不能推断没有关联。

| 查询示例                               | 可复核的线索                 |
| -------------------------------------- | ---------------------------- |
| `link:vue:Card`、`link:react:Button`   | 组件导入名或路径             |
| `link:style:card`                      | 选择器、模板类名、样式成员   |
| `link:mapper:findUser`                 | Mapper 方法和 XML 语句 ID    |
| `link:spring:app.port`、`link:go:PORT` | 配置读取、结构标签、配置项   |
| `link:cargo:serde-json`                | Cargo 声明及 Rust 下划线名称 |
| `link:http:/users`                     | 前端请求与服务端路由字面量   |
