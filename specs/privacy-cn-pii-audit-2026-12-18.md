# U03：中国大陆确定性 PII 规则集、隐私词表导入导出与脱敏命中审计回看

## 1. 目标与产品规则

在已完成 `U01`（本地 OCR 图片脱敏闭环）基础上，补齐中文工程与合规场景下的三项高价值隐私治理能力，保持**零外部网络依赖、零原始密文持久化、零误报优先（严格校验位）**：

1. **中国大陆确定性 PII 规则集（`privacy.cnPii?: boolean`，默认关闭）**：
   - 未显式开启时省略 `cnPii` 字段，确保既有默认策略作用域哈希与持久化加密会话 100% 兼容。
   - 开启后在 `findPrivacyMatches` 中运行 5 类零依赖确定性识别器：
     - **身份证号（`CNID`，GB 11643-1999 / ISO 7064 MOD 11-2）**：18 位（末位 `0-9/X/x`）、合法省级行政区前缀（GB/T 2260）、合法公历出生日期（含闰年校验）与精确 MOD 11-2 校验码。
     - **统一社会信用代码（`USCC`，GB 32100-2015）**：18 位不含 `I/O/Z/S/V`、合法登记部门码与行政区前缀、精确 MOD 31 校验位。
     - **中国大陆车牌号（`PLATE`）**：31 省级简称 + 发牌机关代号 + 普通 7 位（含至少 2 位数字，防普通中文误匹配）或新能源 8 位（`D/F` 规则）。
     - **中国大陆固定电话（`LANDLINE`）**：合法区号（`010`/`02X`/`0[3-9]XX`）配合显式分隔符（`-`/空格/括号）+ 7~8 位号码，避免裸数字误杀。
     - **中文前缀邮箱（`EMAIL`）**：含至少一个 CJK 字符的本地部分 + `@domain.tld`，与既有 ASCII 邮箱互补不重复。
2. **字段名命中必上报计数 + 脱敏命中分类审计（`ExecutionPolicyObservation.kindCounts`）**：
   - 仅按 JSON 字段名命中的敏感值（如工具参数 `{ api_key: "..." }`）必须被替换为占位符，且完整计入 `maskedValues`、`maskedPlaces` 与 `kindCounts.CREDENTIAL`（锁死 Magpie `#10128` 回归）。
   - `ExecutionPolicyObservation` 新增可选只读安全计数字典 `kindCounts?: Record<string, number>`（最多 20 项，仅大写类别码 + 正整数计数，绝不落盘或展示任何原始敏感值）；`ProviderPrivacyObservation` 以紧凑徽章展示各类命中数（如 `身份证 ×2`、`凭据字段 ×1`、`密钥 ×1`）。
3. **隐私词表（自定义脱敏词 / 允许原样发送）导入导出（未保存不落盘）**：
   - 导出：支持一键复制（每行一项）与导出纯文本 `.txt` 文件（`lcode-masked-words.txt` / `lcode-allow-words.txt`），桌面端与 Web 端行为一致。
   - 导入：支持从本地文本文件（上限 4 MB）合并读入草稿输入框，保留原有词条并自动去重、去除 UTF-8 BOM、受 200 词条策略上限约束；**导入仅修改编辑态草稿，用户点击「保存设置」前绝不落盘**。

## 2. 状态所有者与边界

| 状态 / 能力               | 唯一所有者                                                                                                                                                                                        | 边界约束                                         |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| 策略 Schema 与规则匹配    | `packages/shared/src/domains/providers/{provider-execution-policy.ts, privacy-cn-pii.ts, privacy-rules.ts}`                                                                                       | Browser 预览与 CLI Adapter 共用；无 IO、无副作用 |
| 请求脱敏与审计计数投影    | `apps/lcode-cli/packages/adapters/src/model/privacy-model.ts`                                                                                                                                     | 仅统计已签发占位符类别与次数，绝不输出原文       |
| 词表导入导出与策略编辑 UI | `packages/ui/src/features/settings/providers/section/{privacyWordListTransfer.ts, PrivacyWordListActions.tsx, ProviderPolicyEditor.tsx, ProviderPolicyPanel.tsx, ProviderPrivacyObservation.tsx}` | 导入只更新草稿态，保存走既有 `onSave` 路径       |

## 3. 验收场景

1. **确定性校验**：合法身份证/信用代码/普通与新能源车牌/带区号固话/中文邮箱全部命中；校验位错误、无效日期（如 `20250230`）、非法省码、无分隔符随机数字均零误报；`cnPii` 关闭时不触发。
2. **字段名命中与分类审计**：工具参数仅靠字段名命中 `CREDENTIAL` 时，发往上游正文已替换占位符，且 `observation.maskedValues >= 1`、`maskedPlaces >= 1`、`kindCounts.CREDENTIAL >= 1`；文本与图片占位符均归入对应 `kindCounts`。
3. **词表合并与未保存隔离**：合并导入保留旧词、去重、去 BOM、超过 4 MB 拒绝、超过 200 条返回 `truncated: true`；导出生成规范每行一项文本；未点击保存不触发持久化。
