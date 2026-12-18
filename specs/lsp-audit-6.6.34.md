# LCode 6.6.34 语言服务器缺陷复测报告

**基线：** 2026-12-18，主仓 `651066e4`（6.6.34），最近的 LSP 修复为 `714534e9`。复测环境为 Windows x64、Node.js 24.14.1 和 CPython 3.11.9。本文记录复测结果，未实施修复。

## 结论

**建议先修 4 个会静默改变程序行为的重命名问题。** 在真实 TypeScript 和 Python 语言服务上，这四例均返回 `previewRename: ok`，生产语义 `ApplyPatch` 在隔离工程中成功写入；改前改后相关文件的 LSP 诊断均为空，但执行同一调用得到不同结果。

本轮共记录 **4 项 P1、4 项 P2、1 项 P3**。P1 是实际写入错误；P2 影响合法重构、文件更新或配置定位；P3 是不完整状态丢失，未发现错误写入。证据强度与优先级分开：06 验证到真实文件锁及生产监视组件，09 使用模拟协议响应，其余七项均使用随包语言服务。

| 顺序 | 修复范围                      | 问题      | 验收依据                                           |
| ---- | ----------------------------- | --------- | -------------------------------------------------- |
| 1    | 重命名的字段来源与实参绑定    | 01–04，P1 | 不再静默改值，明确标注类型及无冲突改名仍可用       |
| 2    | Python 方法归属与文件版本识别 | 05–06，P2 | 不误拒无关方法，不把读取失败当作同一版本           |
| 3    | Tailwind 多应用配置归属       | 07–08，P2 | 样式值、断点与当前文件来自同一适用配置             |
| 4    | 快速修复的结果状态            | 09，P3    | 服务返回 `null` 或 `[]` 不改变对诊断覆盖范围的判断 |

## 一、可写入且改变运行结果的重命名

### 01 · P1 · 可变 Map 传给只读形参后，改名会读到另一个字段

`model.ts` 定义 `export interface Row { qty: number }`。调用文件如下：

```ts
import type { Row } from "./model.ts";
const rows = new Map([["a", { qty: 7, total: 3 }]]);
function read(xs: ReadonlyMap<string, Row>) {
  return xs.get("a")!.qty;
}
console.log(read(rows));
```

**实测：** 将 `Row.qty` 改为 `total`。接口和读取点都已写入，原数据仍是 `{ qty: 7, total: 3 }`；Node 输出从 **7 变为 3**。只把形参类型改为 `Map<string, Row>`，相同的危险改名就被正确拒绝。保留只读形参、显式使用 `new Map<string, Row>([["a", { qty: 7 }]])` 的安全对照能同步改写数据键，输出仍为 7。

**定位与验收：** [泛型类型参数配对](../apps/lcode-cli/packages/adapters/src/lsp/rename-ts-structural.ts#L251-L266)要求两端类型符号同名；`Map` 和 `ReadonlyMap` 不满足，随后遍历也不检查标准库成员。应沿可赋值的可变/只读视图核对实际值类型。不能确认仍读取原字段时不交付可执行补丁，而不是一律拒绝只读集合。

### 02 · P1 · 展开的数组实参未参与结构类型检查

沿用 `Row` 声明，改为通过剩余形参读取数组：

```ts
const xs = [{ qty: 7, total: 3 }];
function read(...rows: Row[]) {
  return rows[0]!.qty;
}
console.log(read(...xs));
```

**实测：** 同样将 `qty` 改为 `total`，实参中的数据未变，输出也从 **7 变为 3**。仅把调用改成 `read(xs[0]!)`，便能正确拒绝；保留展开调用、改用 `const xs: Row[] = [{ qty: 7 }]`，则能同步改键并保持 7。01、02 在双文件工程均实际写入两个文件；对应单文件样例另经严格模式 `tsc --noEmit` 验证，危险补丁前后都能编译。

**定位与验收：** [调用实参遍历](../apps/lcode-cli/packages/adapters/src/lsp/rename-ts-structural.ts#L295-L303)对 `SpreadElement` 直接跳过。与 01 不同，这里不是配错类型，而是实参根本没有进入检查。应将数组元素或元组各位置对应到形参；直接调用与等价展开调用应作出相同决定。

### 03 · P1 · Python 字典展开使用旧参数名时，关键字退入了业务字典

以下 Python 样例共用 `billing.py`：

```python
def total(base: int = 5, **options: int) -> tuple[int, dict[str, int]]:
    return base, options
```

**实测：** 另一文件调用 `total(**{"base": 7})`。将 `base` 改为 `price` 后，预览只修改 `billing.py`，调用文本不变。原本绑定到形参的 7 进入了 `options`，输出从 **`(7, {})` 变为 `(5, {'base': 7})`**。对照调用 `total(base=7)` 会随声明改为 `total(price=7)`，两个文件都写入，输出保持 `(7, {})`。

**定位与验收：** [展开键冲突检查](../apps/lcode-cli/packages/adapters/src/lsp/rename-python-calls.ts#L362-L377)检查已有键是否会绑定到**新形参**，未检查已有键是否会失去对**旧形参**的绑定。应比较已知展开键改名前后的归属；如果不能安全同步修改，拒绝补丁。不要把同名的普通业务字典键一律改写。

### 04 · P1 · functools.partial 预先绑定的关键字会被新形参接走

```python
from billing import total
from functools import partial

charge = partial(total, tax=2)
print(charge())
```

**实测：** 将 `base` 改为 `tax`，只写入了函数定义所在文件。输出从 **`(5, {'tax': 2})` 变为 `(2, {})`**。直接调用 `total(tax=2)` 的旧复现已能拦截；保留 `partial` 而把形参改为 `price`，输出不变。这不是 03 的字典展开问题：关键字 `tax=2` 是显式写出的，漏掉的是它所绑定的函数。

**定位与验收：** [调用目标匹配](../apps/lcode-cli/packages/adapters/src/lsp/rename-python-calls.ts#L63-L125)和[逐调用校验](../apps/lcode-cli/packages/adapters/src/lsp/rename-python-calls.ts#L339-L376)按被调用的名字判断；此处直接调用的是 `partial`。对可静态确认的标准库 `partial`，应把预绑定实参与目标函数关联。危险改名必须被拒绝，安全名称仍可用，无需在产品校验中执行用户代码。

## 二、会误拒操作或误导查询的问题

### 05 · P2 · 不相关的 Python 类只因方法同名而阻止合法改名

`Invoice.read(self, base=1)` 返回 `base`；同文件中没有继承关系的 `Receipt.read(self, *, tax)` 返回 `tax`。调用 `Invoice().read(7)` 和 `Receipt().read(tax=3)`。只把 `Invoice.read` 的 `base` 改为 `tax`，预览却返回 `unsupported_operation`。在隔离副本手工只改目标形参和函数体，前后均无诊断，输出始终为 `7 3`。仅把无关的方法改名为 `Receipt.charge`，相同的目标重命名就能通过。

**定位与验收：** [同文件属性调用匹配](../apps/lcode-cli/packages/adapters/src/lsp/rename-python-calls.ts#L78-L90)检查“类方法且方法名相同”，没有区分接收者。应确认方法归属或有效继承关系；既要放行此例，又要保留真正调用同一方法时的关键字碰撞保护。

### 06 · P2 · 文件存在但暂不可读，两次读取失败被判成同一版本

在 Windows 临时文件上，通过持锁写入方与监视组件的握手控制顺序。两次快照之间发生的是同长度的真实写入：

```text
时点     写入方                                      监视组件
登记     持有排他写句柄，文件内容为 export const v=1;   第一次读取失败，记录为不存在
复核     同一句柄写入 export const v=2; 并刷新         第二次读取失败，判断为同版本，抑制通知
结束     释放句柄，确认磁盘内容为新值                  本次确认变更回调为 0
```

| 生产监视组件观测        | 可读对照      | 排他写锁期间    |
| ----------------------- | ------------- | --------------- |
| 两次版本快照的 `exists` | `true / true` | `false / false` |
| 事件核验                | `changed`     | `suppressed`    |
| 确认变更回调次数        | 1             | 0               |

锁内直接读取返回 `EBUSY`，释放锁后读回的是新内容。原因是[采集版本](../apps/lcode-cli/packages/adapters/src/lsp/workspace-watch-verify.ts#L43-L79)将读取异常统一转换为“不存在”，[回声判定](../apps/lcode-cli/packages/adapters/src/lsp/workspace-watch-verify.ts#L174-L186)又把两次一致的失败认作版本相同。**已证实的是组件抑制了一次真实变更；未证实解锁后的后续系统事件一定无法恢复，也未据此认定 TS 或 CSS 缓存必然过期。**

**验收：** 不可读应表示“版本未知”，只有确定为同一版本时才抑制通知。保留“同一次保存的重复事件不重启服务”的对照；以锁获取、内容刷新和回调完成为测试屏障，不以固定延时判定结果。

### 07 · P2 · Tailwind 把两个应用各自拥有的配置拼成一条样式

两个应用的 `content` 都包含共享组件。A 只定义 `screens.kiosk = "800px"`，B 只定义 `inset.float = "3rem"`，没有应用同时定义两者。查询共享组件的 `kiosk:top-float`，随包离线服务却返回 `@media (min-width: 800px) { top: 3rem; }`，定义仅指向 B。分别查询 `kiosk:block` 与 `top-float` 时，确实分别指向 A 和 B。将两个定义放回 A 后才是有依据的组合。

**定位与验收：** [样式组合](../scripts/offline-lsp/tailwind-rules.mjs#L148-L184)只在某一项有多个不同值时检查来源；即使值分别唯一，其配置来源也可能没有交集。应在组合前核对共同适用的配置（含其预设），无交集不应给出具体媒体规则。同一应用内的有效组合应保持不变。

### 08 · P2 · 同包配置排除目标组件，仍盖过真正覆盖它的兄弟应用

共享组件为 `common/src/orders/Panel.vue`。兄弟应用 `shop` 的 `content` 明确包含它，定义 `top-float = 9rem`。没有本包配置时，悬停和定义跳转都指向 `shop`。加入 `common/tailwind.config.ts`，定义 `3rem`，但用 `!./src/orders/**` 排除目标后，悬停改报 **3rem**，定义也改指 `common`。把本包包含模式缩小为另一个目录，结果相同。相同的排除规则放在兄弟包时能正确排除。

**定位与验收：** [本包向上寻找配置](../scripts/offline-lsp/tailwind.mjs#L251-L268)找到主题立即返回；[兄弟包分支](../scripts/offline-lsp/tailwind.mjs#L218-L231)才检查文件范围。最近的配置也须验证 `content`；本包不适用时应继续查询适用来源。本例应返回 `shop` 的 9rem。07、08 的状态均为 `partial`，问题是给出了错误的具体样式或唯一定位，不是错误授予完整证据。

## 三、协议响应边界

### 09 · P3 · 快速修复返回 null 时，丢失诊断上下文的截断标记

使用生产 `queryEditPreview`，模拟同一光标覆盖 51 条诊断。代码动作请求按上限只携带 50 条。两种均合法的“没有建议”响应，得到不同的覆盖结论：

| 光标处诊断数 | 服务返回 | 适配器状态                          |
| ------------ | -------- | ----------------------------------- |
| 51           | `[]`     | `partial`，原因 `location_limit`    |
| 51           | `null`   | `empty`，无原因，`truncated: false` |
| 1            | `null`   | `empty`，无原因，符合预期           |

**定位与验收：** [空值提前返回](../apps/lcode-cli/packages/adapters/src/lsp/edit-preview.ts#L215-L223)跳过了[诊断原因合并](../apps/lcode-cli/packages/adapters/src/lsp/edit-preview.ts#L252-L267)。空值和空列表都应保留上游的覆盖信息；完整上下文中没有建议时仍返回 `empty`。此项是协议夹具复现，并非随包服务自然产生 51 条同位置诊断；没有执行任何代码动作，也不是上版“第 51 条诊断找不到建议”的原问题。

## 验证记录：哪些已修，哪些尚不能下结论

[第七轮修复规格](lsp-correctness-remediation-2026-12-16.md)对应的上版 8 个原始场景都有通过记录，包括[未标注数组、关键字碰撞、仅限位置形参、Unicode 文件名和第 51 条诊断](../apps/lcode-cli/packages/adapters/src/lsp/rename-safety-round7.test.ts)、[可读取版本下的快速二次保存](../apps/lcode-cli/packages/adapters/src/lsp/workspace-watcher.test.ts#L1289)及[兄弟包排除和断点冲突](../apps/lcode-cli/packages/adapters/src/lsp/tailwind-offline-round7.test.ts#L9)。此前 Windows 大小写文件别名的失败断言本轮也通过。**这些是对原复现的验证，不覆盖本报告的新输入。**

| 本次在 `651066e4` 上执行的检查                          | 结果                                                                                                                                       |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| LSP 适配器、语义补丁、工作区诊断、路由、离线服务等专项  | **359/359 通过**，无跳过                                                                                                                   |
| 另外执行的工程根与依赖集成                              | **17/17 通过**，无跳过。包括 gopls 嵌套 `go.work` 与槽位切换、Go 嵌入资源、clangd 编译数据库、PHP Composer 依赖以及 JS/TS/Vue 共享类型依赖 |
| 上版问题针对性复跑（属于 359 项，不另计）               | 并行分组首次 **8/9**；失败用例单独 **1/1**，同组串行 **9/9**                                                                               |
| `NODE_OPTIONS=--max-old-space-size=8192 pnpm typecheck` | 通过，CLI 类型任务 24/24                                                                                                                   |
| `pnpm verify:pre-push`（含 `pnpm lint`）                | 通过，Lint 0 错误、0 警告，架构检查 0 违规；Turbo 另有工作区锁文件警告                                                                     |

**一次未定因的失败：** [真实 TS 快速修复对照](../apps/lcode-cli/packages/adapters/src/lsp/rename-safety-round7.test.ts#L452-L479)在并行分组中返回 `source_changed`，未得到该次动作列表。用例在同一热工程内依次新建文件并立即查询。单独和串行复跑均通过；尚未证明是产品监视器缺陷，也不能将它描述为第 51 条修复建议再次丢失。建议预先创建三份输入，再启动服务比较建议列表；文件创建与查询重叠应由独立的时序用例验证。

**边界：** 本报告未修改功能实现，未验证真实 SSH 跨设备、macOS、Linux 或完整桌面 GUI。修复验收时应保留安全对照：对明确冲突阻止写入，对无法确定的来源标明不完整，同时让原本安全的重命名和有唯一来源的查询继续工作。
