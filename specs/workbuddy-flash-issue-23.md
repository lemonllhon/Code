# WorkBuddy Flash 自定义网关的工具参数兼容（#23）

## 证据与范围

反馈中的自定义供应商使用 `workbuddy/deepseek-v4.1-flash`，返回 HTTP 400、11133 和上游 400002。反馈没有指明被拒字段，也未提供完整请求。内置 OAuth 的 #15 兼容处理只在 WorkBuddy Worker 的 Chat 路径执行。离线截获 CLI 生成的 Messages、Chat 和 Responses 请求，三个自定义网关路径仍发送 `LSP.new_name` 的 JS Unicode 属性正则。对本地 52 份输入契约导出的 9 条正则进行 Python 标准库交叉检查，只有这条无法编译。这个差异可以复现，无法由此断定服务端使用的验证器或本次错误的唯一原因。

## 规则与调用顺序

`@lcode/provider` 的 `objectToolSchema` 统一持有参数投影规则。其可选目标包含工具名和模型名。缺少目标时保持原语义。Worker 通过既有 `prepareToolSchemas` 提供渠道信息，仅两个内置 WorkBuddy 渠道的 Chat 请求允许不带前缀的裸模型名。移除原先在厂商源码中注入的同一规则。后续厂商的工具投影和回执处理保持原顺序。

```mermaid
flowchart LR
    A[CLI 持有的原始契约] --> B[工具转换传入模型名和工具名]
    B --> C[provider 投影单份工具定义]
    C --> D[自定义 Messages、Chat 或 Responses 的一次发送]
    E[内置 WorkBuddy Chat 请求] --> F[Worker 按渠道标记裸模型名]
    F --> C
    C --> G[现有厂商 Chat 变换及单次发送]
    D --> H[CLI 按原始契约校验工具调用]
    G --> H
```

- 精确匹配 `workbuddy/` 或 `workbuddy-ai/` 下的 `deepseek-v4.1-flash` 及付费别名 `deepseek-v4.1-flash-sg`。内置 Chat 使用这两个裸名。保留其他供应商、模型、原生 OAuth Messages 和其他工具的约束。
- 仅匹配 `LSP` 工具中类型为字符串且正则为 `^[\p{ID_Start}_$][\p{ID_Continue}$]*$` 的 `new_name`。将此条约束写成文字追加到参数描述。保留长度限制、其他字段和原始运行时校验。仅复制发生变化的路径，重复投影幂等。
- 不改变账号、模型 ID、权限、输出预算及已准入的物理请求数。不根据 11133 或 400002 猜测上限、重试或切换账号。无需持久化、协议或桌面与手机端事件迁移。

## 验收

1. 检查三种自定义协议的实际出站请求，覆盖普通与付费模型、两区域前缀，确认只有匹配的字段发生变化。未指明参数的 400 只产生一次物理推理请求。
2. 对同名不同正则、其他命名空间、相似模型名、非 WorkBuddy 裸模型名和其他工具做反例，重复投影不变。运行时继续接受合法 Unicode 名称并拒绝非法名称。
3. 使用重新生成的内置 Worker 验证两个区域的原有 Chat 行为、Messages 隔离、错误分类和请求预算映射。
