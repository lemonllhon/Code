# 上游吸收轮次记录 · N12 离线配置校验

## 任务与基线

L-GO 起点 9624fc75，工作区干净，freshness 通过。工具版本见 mise.toml。此次引入 SchemaStore 公共数据，范围为 [N12](lsp-offline-config-web.md) 的五个入口及其引用，首次采用 [SchemaStore 固定源码](https://github.com/SchemaStore/schemastore/tree/0d3b61fad2fcd92dd5f4815f620bd5aad2fcfc2e/src/schemas/json)，Apache-2.0。原始字节、路径和 SHA-256 由 scripts/offline-lsp/schemas 清单追踪。

## 候选处置与实施边界

| 来源                        | 旧实现         | 本轮处置                          | 验收                              |
| --------------------------- | -------------- | --------------------------------- | --------------------------------- |
| package、tsconfig、jsconfig | 少量字段       | P1 使用完整文件和静态引用         | 嵌套字段类型、键候选、悬停、JSONC |
| cargo、pyproject            | 手写规则或语法 | P1 解析 TOML 后校验并映射到原始键 | profile、依赖、有效配置           |
| 引用闭包                    | 无             | 内置受控目录，拒绝运行时下载      | 构建摘要、根外与未知引用          |

继续由原有服务持有文档，独立开关回退。原包版本保留，使用内置 JSON 语言库验证 TOML 数据。回归入口为 vue-impact.integration.ts、offline-services.integration.ts 和 language-server-assets.test.mjs。

## 生成物与验证

- 入口 5 份，传递引用 43 份。原始 UTF-8 文本封装在 catalog.gz。manifest.json 记录固定 revision、每项原始摘要和 Apache-2.0 许可摘要。运行 node scripts/offline-lsp/update-schemas.mjs 可从固定来源重新制备。运行时按 URI 查随包数据，无网络回退。
- 初始测试中 engines.node 的非法数字没有诊断。完整 schema 校验覆盖该反例、package 的 Prettier 引用、tsconfig 路径、jsconfig 布尔值、Cargo 缺失名称与 profile 类型、pyproject 依赖。修正旧 Cargo 正例中缺少的必填名称并单独测试该错误。
- 本轮只引入公开数据文件。服务开关、目标端身份和撤销由既有 LSP 管理器负责。后续更新需重新审阅新增入口和闭包，复核散列并重跑集成及打包测试。
