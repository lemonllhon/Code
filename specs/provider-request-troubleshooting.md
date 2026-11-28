# 供应商请求排查与参数兼容

- 重试提示使用现有 Runner 原因，经 V4 投影的 `ApiRetryState.reasonCode` 展示。首次计划重试即可区分连接恢复等待、路由暂不可用和供应商限流。只有已知原因使用专门文案，超时等通用重试沿用原展示门槛。显示最近一次重试原因，不推断请求派发状态或等待时长。
- OpenAI-compatible 请求收到参数校验 HTTP 400，且安全摘要明确为 `thinking must be boolean` 时，错误横幅提供当前模型的配置指引。沿用现有错误详情、模型设置入口及真实错误归因。其它参数错误按原规则展示。
- 已保存协议为 OpenAI Chat Completions 的 API Key 供应商，在添加或编辑模型的高级推理参数映射中提供「填入布尔 thinking 映射」。显式点击只填写该供应商、该模型的现有映射草稿。预设将 `disabled`、`off`、`none` 映射为 `thinking: false`，其它档位为 `thinking: true` 并传递原档位的 `reasoning_effort`。用户可修改草稿或取消。保存通过现有模型配置命令、重订规则与 revision 校验提交精确个人规则。
- 供应商或会话失败时不自动改配置、换模型或重发请求。默认推荐和已保存映射继续原样解析。预设不增加配置格式、迁移、全局域名规则或跨供应商覆盖。

```mermaid
sequenceDiagram
  participant R as Runner 与原重试预算
  participant V as V4 会话投影
  participant U as 桌面及手机 Web
  participant P as Provider Settings Facade 与配置仓库
  R->>V: 当前会话和轮次的计划重试原因
  V-->>U: 桌面连续事件或手机快照及续传
  U->>U: 显式填入当前模型映射草稿
  U->>P: 用户保存精确模型规则
  P-->>R: 后续模型解析读取已保存规则
```

验收覆盖桌面宽度和手机窄屏的立即重试提示、正常重试门槛、会话隔离、HTTP 400 指引与其它错误兼容。API 模型草稿取消不生成持久写入，保存后重开仍能编辑映射，同供应商的其它模型和 OAuth 模型不受影响。

验证：新增的重试提示、参数错误指引和模型预设在修改前均无法出现。修改后，相关浏览器用例 17 项通过，包含桌面与手机宽度。V4 会话投影及协议测试 12 项通过，映射编译器验证 6 个档位。根 `pnpm typecheck`、`pnpm lint` 和提交前检查通过。
