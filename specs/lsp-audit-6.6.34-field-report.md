# LCode 6.6.34 语言服务器缺陷报告

**结论：优先修语义重命名。** 本轮在 8 个场景中，全量读取文件、生成 `previewRename: ok`、通过语义 `ApplyPatch` 写入之后，原程序的输出发生改变，或原本成功的调用开始抛错。其中 2 个 TypeScript 场景未列在同版本前两份报告里；另外 6 个是前报的全部 P1，本轮逐项复现。5 个 TypeScript 危险样例在改名前后都能通过严格类型检查，因此“没有编译错误”不能作为改名正确的验收条件。

**审查基线：** 2026-12-18，LCode 主仓 `2906c5973ccb`，Windows x64，Node.js 24.14.1，TypeScript 6.0.3，CPython 3.11.9。与[首报](lsp-audit-6.6.34.md)和[复报](lsp-audit-6.6.34-recheck.md)的基线相比，Git 差异只有文档。下文“新增”指这两份报告没有列出的场景，不表示由最近的提交引入。审查范围限于 LCode 主仓的 CLI、随包语言服务和设置组件。

| 证据范围                 | 本轮结果                                                                  |
| ------------------------ | ------------------------------------------------------------------------- |
| 新发现，真实语言服务     | 2 项 P1 重命名、2 项 P2 Tailwind 查询错误。                               |
| 新发现，组件或协议夹具   | 3 项 P2 设置页状态/操作错误；1 项 P3 文件事件类型错误，未观察到诊断过期。 |
| 前报复验，真实工具处理器 | 6 项 P1 重命名和 1 项 P2 UTF-8 BOM 写入误拒仍可复现。                     |
| 未按原输入复跑           | 前报其余 9 项不标记为“已修复”，也不计入本轮复现数。                       |

## 一、新增 P1：两种会改错程序的 TypeScript 字段重命名

两例使用不同的临时双文件工程。`model.ts` 声明 `export interface Row { qty: number }`；从该字段发起 `qty → total`。通过生产 `Read`、`LSP` 和 `ApplyPatch` 处理器，复查的是**同一份预览补丁**，没有手写改后程序。写前、写后分别用 Node 执行 `app.ts`，并用 `strict: true`、`tsc --noEmit` 检查工程。

### 1. 默认参数引用未标注类型的对象，会静默改读另一个字段

```ts
import type { Row } from "./model.ts";
const fallback = { qty: 7, total: 3 };
function read(r: Row = fallback) {
  return r.qty;
}
console.log(read());
```

**实测：** 两个文件都写入成功。读取点变成 `r.total`，但 `fallback` 保持原样；程序输出由 **7 变为 3**。只把同一个对象改为显式传参 `read(fallback)`，预览就会拒绝。保留默认参数，改为 `const fallback: Row = { qty: 7 }`，安全改名会同步改键，写后仍输出 **7**。

**原因与验收：** [结构类型检查](../apps/lcode-cli/packages/adapters/src/lsp/rename-ts-structural.ts#L295-L322)处理了调用实参、带类型的变量初始化和赋值，却没有把形参默认值与其声明类型配对。默认传入和显式传入同一对象，不应得出相反的安全结论；同时应保留显式标注类型的安全对照。

### 2. 同一对象从六层嵌套变为七层，危险改名由拒绝变为放行

将 `{ qty: 7, total: 3 }` 连续包在 `{ child: … }` 中，记为 `value`，不标注类型。函数形参使用同层数的 `{ child: … }`，最内层声明为 `Row`。函数沿 `child` 读取 `qty`；两组都直接调用 `read(value)`。

| 嵌套深度 | 预览及写入                           | 程序结果                                  |
| -------- | ------------------------------------ | ----------------------------------------- |
| 6 层     | 返回 `unsupported_operation`，无补丁 | 改名前输出 7。                            |
| 7 层     | 返回 `ok`，两个文件写入成功          | **7 变为 3**；写前、写后 `tsc` 均退出 0。 |

**原因与验收：** [类型配对](../apps/lcode-cli/packages/adapters/src/lsp/rename-ts-structural.ts#L120-L138)在 `depth > 6` 时直接返回；[逐字段递归](../apps/lcode-cli/packages/adapters/src/lsp/rename-ts-structural.ts#L263-L275)没有把这次未完成的检查传回预览。预算可以保留，但用尽预算不能等价于已经验证安全。验收不应仅把上限从 6 调大：边界内外都不得交付会改读其他值的补丁；对无法核实的情况，可以明确拒绝或返回不带可应用补丁的部分结果。

## 二、新增 P2：Tailwind 悬停与实际编译不一致

在静态 HTML 类名上调用随包服务的 `hover`、`goToDefinition`，以[本仓离线服务锁定的 Tailwind 4.3.5](../scripts/offline-lsp/package.json#L5-L10)对同一主题运行 `candidatesToCss` 作对照。悬停均标为 `partial`。问题不是把查询误标为完整，而是返回了与编译器矛盾的**具体 CSS 或定义位置**；不是构建器生成了错误 CSS。

| 场景                                                                                                                                         | LSP 返回                                                                | 编译器及正对照                                                                                    |
| -------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| 3. `size-card` 的尺寸来源错误。在 `@theme inline` 中同时定义 `--width-card: 18rem`、`--spacing-card: 3rem`。                                 | 宽高均为 **18rem**，定义跳到宽度。再加 `--size-card: 4rem` 仍报 18rem。 | 宽高均应为 **3rem**；增加专用尺寸后均为 **4rem**。独立查询 `w-card`，两端均给出 18rem。           |
| 4. 主题清空调色板后，已移除的颜色仍可查到。先声明 `--color-retired: #123456`，再写 `--color-*: initial`，最后声明 `--color-brand: #456789`。 | `bg-retired` 仍显示旧颜色并跳到旧定义；`bg-red-500` 仍显示默认规则。    | 编译器对两者均返回 `null`。去掉重置，两者均有效；保留重置，之后声明的 `bg-brand` 在两端仍然有效。 |

**修复验收：** [尺寸选择](../scripts/offline-lsp/tailwind-rules.mjs#L78-L95)应区分 `size-*` 与 `w-*` 的来源；悬停和定义都应指向最终采用的刻度。[主题提取](../scripts/offline-lsp/tailwind-theme.mjs#L243-L252)目前不识别带 `*` 的重置键，[默认主题回退](../scripts/offline-lsp/tailwind.mjs#L312-L322)也没有相应的禁用信息。应按声明顺序处理重置，既不要复活旧色，也不要误删后来定义的新色。

## 三、新增 P2：设置页把“不知道”当成确定状态

使用当前设置组件、中文词典和批量授权回调做浅层组件对照：固定已加载快照、动态状态表与展开状态，记录产生的文案和提交给模拟 Host 的命令。**这是组件证据，不是真实 Host 断线或修改用户授权的实测。** 另行运行的隔离浏览器回归见下文。

| 场景                                                      | 实际行为                                                                                                                          | 验收标准                                                                                                                  |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| 5. 主目录快照仍为已启用、已授权，但本次运行状态读取失败。 | 项目总览显示 **“已授权 · 待命”**，与明确收到 `running: false` 完全相同。明确为 `true` 才显示“已启动”。                            | 保留已知的授权事实，运行栏分别显示“未知 / 待命 / 已启动”，不把读取失败解释为服务器已停。                                  |
| 6. 当前目录未授权，其他登记目录的授权状态读不到。         | 错误阶段的空状态表会触发 **“当前尚无已授权的本机项目目录”**，和确知全部未授权相同。对照中只要另一根明确已授权，该提示消失。       | 只有覆盖全部登记根且确知都未授权时才给出全机结论。读取不完整时说明无法确认，不把某一目录的“未授权”推广至整台机器。        |
| 7. 一个组合有两个本机目录：A 已开启且已授权，B 不可解析。 | 总览显示部分开启；**“全部开启”可点击，但发出 0 条命令**。B 明确未授权时，同一按钮会授权 B；两者都已授权时，“全部关闭”会撤销两条。 | 保留全体成员的计数，但动作应针对可切换成员。有可撤销的 A 时提供有效操作；若无可执行动作，应禁用并解释，不能假装已处理 B。 |

**定位：** [动态读取失败会清空状态表](../packages/ui/src/shared/hooks/useLspWorkspaceStatuses.ts#L113-L133)。第 5 项见[总览的布尔转换](../packages/ui/src/features/settings/general/LspProjectsOverview.tsx#L42-L53)和[文案选择](../packages/ui/src/features/settings/general/LspProjectsOverview.tsx#L188-L201)；[侧栏已有区分未知与待命的逻辑](../packages/ui/src/features/sidebar/tree/SidebarLspHoverCard.tsx#L113-L118)。第 6 项见[全机授权统计](../packages/ui/src/features/settings/general/LanguageServersSection.tsx#L90-L95)和[提示条件](../packages/ui/src/features/settings/general/LanguageServersSection.tsx#L161-L170)。第 7 项中，[Host 对未知目录只返回路径](../packages/services/src/domains/settings/app-settings/lspSettings.ts#L153-L161)，[总览按所有成员决定按钮方向](../packages/ui/src/features/settings/general/LspProjectsOverview.tsx#L97-L114)，而[回调只提交需要变化的已知成员](../packages/ui/src/shared/hooks/useLspSettings.ts#L299-L325)。这些发现不意味着“授权即会显示为已启动”；正常侧栏仍依据实际连接显示运行状态。

## 四、新增 P3：TS / Vue 新文件被通知为“修改”，但本例没有漏诊断

在已有 `src` 目录依次新建、原地修改、删除 `dep.ts`。对真实文件调用生产变更跟踪器，单独捕获显式通知路径发送的 `workspace/didChangeWatchedFiles`。TS 和 Vue 的三个事件均为 **`[2, 2, 3]`**；按 LSP 语义，新建、修改、删除分别应为 **`[1, 2, 3]`**。[跟踪器按服务决定是否保存初始文件集合](../apps/lcode-cli/packages/adapters/src/lsp/workspace-watcher.ts#L146-L179)，[刷新时没有旧集合就不会判断为新建](../apps/lcode-cli/packages/adapters/src/lsp/workspace-watch-flush.ts#L53-L75)。

**实际影响边界：** 另用真实 TS 和 Vue 服务查询引用该文件的源码。新建前都返回找不到模块（2307）；新建后第一次热查询及独立冷查询都正确变为类型不匹配（2322）。已证实的是**事件类别不准确**，不是这个程序持续使用旧诊断。验收既要检查发出的三个事件，也要保留热、冷查询结果相同的正对照。

## 五、前报复验：6 项 P1 和 1 项 P2 仍存在

以下不是新发现。所有危险改名均使用随包服务、生产工具处理器及隔离磁盘文件复验；TypeScript 用 Node 执行，Python 用 CPython 执行。

| 前报场景                                         | 本轮从预览到运行的结果                                                                                                                                                                        | 安全对照                                              |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| P1 · TS 的 `Map` 传给 `ReadonlyMap<string, Row>` | 改 `qty → total` 后两文件写入，读取结果 **7 → 3**。                                                                                                                                           | 显式 `Map<string, Row>` 的数据键同步改变，仍为 7。    |
| P1 · TS 的 `read(...xs)` 展开数组                | 两文件写入，未标注数组元素的键不变，**7 → 3**。                                                                                                                                               | 将数组标注为 `Row[]` 后仍为 7。                       |
| P1 · TS 的 `rows.map(read)` 回调入参             | 两文件写入，读取点改名、元素键未改，**7 → 3**。                                                                                                                                               | 使用显式 `Row[]`，输出保持 7。                        |
| P1 · Python 字典用旧形参名展开                   | `total(**{"base": 7})` 中将形参改为 `price`，只改了定义文件；**`(7, {})` 变成 `(5, {'base': 7})`**。                                                                                          | 显式 `total(base=7)` 会同步改调用处，仍为 `(7, {})`。 |
| P1 · Python 的 `functools.partial` 预绑定        | `partial(total, tax=2)` 中将形参 `base → tax`，只改了定义文件；**`(5, {'tax': 2})` 变成 `(2, {})`**。                                                                                         | 改为无冲突名 `price`，结果不变。                      |
| P1 · Python 跨文件构造调用                       | `Invoice(tax=2)` 同样由 **`(5, {'tax': 2})` 变成 `(2, {})`**。对 `Invoice(5, tax=2)`，改前成功，改后 CPython 退出 1：`TypeError: Invoice.__init__() got multiple values for argument 'tax'`。 | 将形参改为 `price`，相同双实参调用仍成功，输出不变。  |
| P2 · UTF-8 BOM 导致安全改名误报过期              | 合法单文件改名预览为 `ok`，实际提交报 `Semantic preview unavailable or stale`，磁盘零改动。                                                                                                   | 同一 LF 文本只去掉 BOM 即可正常写入，输出不变。       |

TS 旧问题分别位于[容器配对、回调签名与展开实参处理](../apps/lcode-cli/packages/adapters/src/lsp/rename-ts-structural.ts#L251-L303)。Python 见[调用归属匹配](../apps/lcode-cli/packages/adapters/src/lsp/rename-python-calls.ts#L63-L125)和[展开键检查](../apps/lcode-cli/packages/adapters/src/lsp/rename-python-calls.ts#L346-L377)。BOM 问题见[LSP 解码](../apps/lcode-cli/packages/adapters/src/lsp/documents.ts#L85-L98)与[提交前内容比对](../apps/lcode-cli/packages/core/src/tool/handlers/apply-patch.ts#L264-L289)；不要用取消内容比对来修复。

未按原输入复跑的 9 项为：Python 无关类的同名方法、Windows 排他文件锁、Tailwind 跨应用拼接规则、最近配置忽视排除、分组 glob、字号与行高元组、快速修复返回 `null` 的覆盖标记、仅 CR 换行、原生工作区诊断续页。历史依据分别见[首报](lsp-audit-6.6.34.md)和[复报](lsp-audit-6.6.34-recheck.md)。

## 六、验证记录及修复次序

| 本轮在此提交实际执行的检查                                                           | 结果                                                                                                                                                    |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 重命名、Tailwind、诊断、分页 4 个测试文件                                            | 首轮 **21/22**；快速修复用例返回 `source_changed`。该用例独立复跑 **1/1**，原四文件单独串行复跑 **22/22**，无跳过。不将首轮记为通过，也不重复累计重跑。 |
| Go 工程根与嵌入资源、clangd 编译配置、PHP Composer、TS/Vue 类型依赖 3 个集成测试文件 | **20/20**，无跳过。                                                                                                                                     |
| 仓库自带的设置页与侧栏浏览器回归                                                     | 独立无头 Chrome、测试夹具 Host，**3/3**，无跳过。它们验证正常路径，不代替本文对缺失状态的组件对照。                                                     |
| 全仓 `NODE_OPTIONS=--max-old-space-size=8192 pnpm typecheck`、`pnpm lint`            | 均退出 0。Turbo 提示 `packages/dynamic-workflow-runtime` 未出现在锁文件中；这不是 LSP 用例失败。                                                        |

仓库提交前检查 `pnpm verify:pre-push` 也已通过。以上检查验证的是当前工程和已有用例；它们通过，并不抵消隔离样例中实际发生的错误写入。

**两项未误列为产品缺陷的结果：**

- 快速修复失败用例在[已经热启动的工程中新建文件后立即查询](../apps/lcode-cli/packages/adapters/src/lsp/rename-safety-round7.test.ts#L452-L479)。本轮将三份输入在启动前一次写齐，第 1、50、51 条诊断都返回 `ok`，且两条修复建议完全相同。已观察到测试时序不稳定，未证明“第 51 条没有修复”。建议将建议列表等价性测试与新建文件期间的查询测试拆开。
- clangd 的监视代码[按后缀过滤](../apps/lcode-cli/packages/adapters/src/lsp/workspace-watcher.ts#L231-L253)，但在本轮 C++ 样例中，只把被包含的 `flags.inc` 里的宏从 1 改为 0，不动 `main.cpp`，热、冷连接都将定义从第 3 行改到第 5 行，并报出相同的返回类型错误。`.hpp` 对照也相同。不能仅凭后缀表就报告“.inc 修改后一定漏诊断”。

**重跑入口：** 从主仓运行 `node --import tsx --test --test-concurrency=1`，分别传入以下文件。设置页/侧栏用仓库的独立浏览器测试入口，使用测试专用配置，不连接日常桌面会话。

- `apps/lcode-cli/packages/adapters/src/lsp/` 下：`rename-safety-round7.test.ts`、`tailwind-offline-round7.test.ts`、`lsp-pagination-and-isolation.test.ts`、`diagnostics.test.ts`。
- 同目录：`go-embed.integration.ts`、`go-handoff.integration.ts`、`non-source-dependencies.integration.ts`。
- `packages/web/test/` 下：`settings-entry.test.mjs`、`sidebar-lsp.test.mjs`，名称过滤 `语言服务器设置|sidebar batches local LSP`。新增探针使用本文的隔离输入，不包含在上述测试数量内。

**修复顺序：** 先让 8 个危险改名都不再交付会改变行为的补丁，并保留安全改名对照；其次修 BOM 和两处与实际编译矛盾的样式查询；再修设置页对未知状态的处理和批量按钮，最后校正文件事件类别。现阶段遇到这些改名形态，应核对补丁是否同时更新了原始数据键或调用方，并执行能断言原值的测试，不要仅凭类型检查批准写入。

本次只生成报告，未修改产品实现。没有验证真实 SSH 跨设备、macOS、Linux 或已安装 Electron 客户端；本机夹具通过不代表这些环境均通过。
